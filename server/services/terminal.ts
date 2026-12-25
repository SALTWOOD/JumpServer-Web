import { zstdDecompressSync } from 'node:zlib'
import type { WebSocket } from 'ws'
import type { FastifyRequest } from 'fastify'
import { Client as SshClient } from 'ssh2'
import { resolveSession } from '../lib/auth.js'
import { DEMO_MODE } from '../config.js'
import { audit, safeError } from '../lib/audit.js'
import { getEffectiveAccess, getResourceRow, parseResourceConfig } from '../lib/resources.js'
import { requireVaultSecret } from './vault.js'
import { endSession, startSession } from './sessions.js'
import { DemoShell } from './demo-shell.js'
import { RustDeskBridgeError, normalizeServerConfig, resolveRustDeskEndpoint, resolveRustDeskPassword, rustDeskDebugLogger } from './rustdesk/config.js'
import { connectRustDesk, type RustDeskSession } from './rustdesk/session.js'
import type { ServerConfig } from '../../shared/types.js'

function send(socket: WebSocket, payload: Record<string, unknown>): void {
  if (socket.readyState === 1) socket.send(JSON.stringify(payload))
}

function friendlyNetworkError(err: unknown): string {
  const msg = safeError(err)
  if (/All configured authentication methods failed/i.test(msg)) return '认证失败：请管理员检查该会话在保险库中的凭据'
  if (/ETIMEDOUT|timed out/i.test(msg)) return '连接超时：目标主机当前不可达'
  if (/ECONNREFUSED/i.test(msg)) return '连接被拒绝：目标端口未开放或服务未启动'
  if (/ENOTFOUND|EAI_AGAIN/i.test(msg)) return '无法解析目标主机地址'
  if (/ECONNRESET/i.test(msg)) return '连接被远端重置'
  return `连接失败：${msg}`
}

function bridgeFailure(err: unknown): { code: string; message: string } {
  if (err instanceof RustDeskBridgeError) return { code: err.code, message: err.message }
  const anyErr = err as any
  if (anyErr?.code && typeof anyErr.message === 'string') return { code: String(anyErr.code), message: anyErr.message }
  return { code: 'bridge_error', message: 'RustDesk 终端连接失败，请稍后重试或联系管理员' }
}

export async function handleTerminalSocket(socket: WebSocket, req: FastifyRequest, resourceId: string): Promise<void> {
  const user = req.user || resolveSession(req)
  if (!user) {
    send(socket, { type: 'error', code: 'unauthorized', message: '登录状态已失效，请重新使用 Passkey 登录' })
    socket.close(4401, 'unauthorized')
    return
  }
  let row: ReturnType<typeof getResourceRow>
  try {
    row = getResourceRow(resourceId)
  } catch {
    send(socket, { type: 'error', code: 'not_found', message: '资源不存在' })
    socket.close(4404, 'not_found')
    return
  }
  if (row.type !== 'server') {
    send(socket, { type: 'error', code: 'bad_resource', message: '该资源不提供命令行会话' })
    socket.close(4400, 'bad_resource')
    return
  }
  if (!getEffectiveAccess(user, row).channels.includes('shell')) {
    audit(req, {
      action: 'access.denied',
      category: 'access',
      targetType: 'resource',
      targetId: row.id,
      targetName: row.name,
      detail: '尝试打开未授权的命令行会话，已拦截',
      status: 'denied',
    })
    send(socket, { type: 'error', code: 'forbidden', message: '你没有被授权使用该服务器的命令行会话' })
    socket.close(4403, 'forbidden')
    return
  }

  const cfg = normalizeServerConfig(parseResourceConfig(row) as ServerConfig)
  const shell = cfg.shell
  if (!shell) {
    send(socket, { type: 'error', code: 'channel_missing', message: '该服务器未配置命令行会话' })
    socket.close(4400, 'channel_missing')
    return
  }
  const isDemo = !!row.is_demo && DEMO_MODE
  const sessionId = startSession({
    userId: user.id,
    userName: user.name,
    resourceId: row.id,
    channel: 'shell',
    protocol: shell.protocol,
    req,
    demo: isDemo,
    metadata: { note: shell.protocol === 'ssh' ? 'SSH 命令行会话' : 'RustDesk 终端会话 · Jump 协议桥接' },
  })
  audit(req, {
    action: 'session.shell.start',
    category: 'session',
    targetType: 'resource',
    targetId: row.id,
    targetName: row.name,
    detail: `打开${shell.protocol === 'ssh' ? ' SSH ' : ' RustDesk 终端 '}命令行会话${isDemo ? '（演示沙箱）' : ''}`,
  })

  let finished = false
  const finish = (note?: string) => {
    if (finished) return
    finished = true
    clearInterval(pingTimer)
    endSession(sessionId, null, note)
  }
  const pingTimer = setInterval(() => {
    try {
      socket.ping()
    } catch {
      /* ignore */
    }
  }, 25000)

  const fail = (message: string, code = 'connect_failed') => {
    send(socket, { type: 'error', code, message })
    finish(`连接失败：${message}`)
    socket.close(1011, code)
  }

  socket.on('close', () => finish())
  socket.on('error', () => finish())

  // ---------------- Demo sandbox shell ----------------
  if (isDemo) {
    send(socket, {
      type: 'ready',
      sessionId,
      protocol: shell.protocol,
      demo: true,
      hostLabel: row.name,
      host: shell.host,
      port: shell.port,
      username: shell.username,
    })
    const shellProc = new DemoShell({
      resourceId: row.id,
      hostname: row.name,
      os: cfg.os || 'Linux',
      username: shell.username || 'ops',
      rootPath: cfg.files?.rootPath || '/',
      write: (data) => send(socket, { type: 'data', data: Buffer.from(data, 'utf8').toString('base64') }),
      exit: () => {
        finish('用户结束了演示会话')
        socket.close(1000, 'exit')
      },
    })
    shellProc.start()
    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString())
        if (msg.type === 'input' && typeof msg.data === 'string') {
          shellProc.input(Buffer.from(msg.data, 'base64').toString('utf8'))
        } else if (msg.type === 'resize') {
          // demo shell has no real pty
        }
      } catch {
        /* ignore malformed frames */
      }
    })
    return
  }

  // ---------------- RustDesk terminal ----------------
  if (shell.protocol === 'rustdesk') {
    const log = rustDeskDebugLogger(row.id, 'rustdesk-terminal')
    let rd: RustDeskSession
    log(`[/ws/terminal] 浏览器 ${user.name} 请求 RustDesk 终端，会话 ${sessionId}`)
    try {
      const endpoint = resolveRustDeskEndpoint(cfg, 'shell')
      const password = resolveRustDeskPassword(row.id, cfg, 'shell')
      rd = await connectRustDesk({
        endpoint,
        password,
        channel: 'shell',
        log,
      })
    } catch (err) {
      log(`[/ws/terminal] 连接失败：${safeError(err)}${err instanceof Error && err.stack ? `\n${err.stack}` : ''}`)
      const info = bridgeFailure(err)
      if (finished) return
      fail(info.message, info.code)
      return
    }
    if (finished || socket.readyState !== 1) {
      rd.close('浏览器已断开')
      return
    }

    const terminalId = 1
    let cols = 120
    let rows = 32
    let readySent = false
    const sendReady = () => {
      if (readySent) return
      readySent = true
      send(socket, {
        type: 'ready',
        sessionId,
        protocol: 'rustdesk',
        demo: false,
        hostLabel: row.name,
        host: rd.peerInfo.hostname || row.name,
        port: 0,
        username: rd.peerInfo.username || '',
      })
    }
    rd.onClose((reason) => {
      if (finished) return
      send(socket, { type: 'exit', message: `RustDesk 终端已断开：${reason}` })
      finish(`RustDesk 终端断开：${reason}`)
      try {
        socket.close(1000, 'closed')
      } catch {
        /* ignore */
      }
    })
    rd.onMessage((msg) => {
      if (msg.terminal_response) {
        const tr = msg.terminal_response
        if (tr.opened) {
          if (tr.opened.success === false) {
            fail(String(tr.opened.message || '目标主机拒绝打开终端'), 'terminal_open_failed')
            rd.close('终端打开失败')
          } else {
            sendReady()
          }
        } else if (tr.data) {
          sendReady()
          let data: Buffer = Buffer.from(tr.data.data || [])
          if (tr.data.compressed) {
            try {
              data = zstdDecompressSync(data)
            } catch {
              /* forward raw bytes if the peer used an unknown compression scheme */
            }
          }
          if (data.length) send(socket, { type: 'data', data: data.toString('base64') })
        } else if (tr.closed) {
          const code = Number(tr.closed.exit_code || 0)
          send(socket, { type: 'exit', message: `终端会话已结束（退出码 ${code}）` })
          finish(`RustDesk 终端退出，退出码 ${code}`)
          try {
            socket.close(1000, 'closed')
          } catch {
            /* ignore */
          }
        } else if (tr.error) {
          send(socket, { type: 'error', code: 'terminal_error', message: String(tr.error.message || 'RustDesk 终端发生错误') })
          finish(`RustDesk 终端错误：${tr.error.message || ''}`)
          try {
            socket.close(1011, 'terminal_error')
          } catch {
            /* ignore */
          }
        }
      } else if (msg.misc?.close_reason) {
        send(socket, { type: 'exit', message: '远端主机已结束终端会话' })
      }
    })
    rd.send({
      terminal_action: {
        open: { terminal_id: terminalId, rows, cols },
      },
    })
    const openTimer = setTimeout(() => {
      if (!readySent && !finished) sendReady()
    }, 2500)

    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString())
        if (msg.type === 'input' && typeof msg.data === 'string') {
          rd.send({ terminal_action: { data: { terminal_id: terminalId, data: Buffer.from(msg.data, 'base64') } } })
        } else if (msg.type === 'resize') {
          const c = Math.max(20, Math.min(400, Number(msg.cols) || cols))
          const r = Math.max(5, Math.min(200, Number(msg.rows) || rows))
          if (c !== cols || r !== rows) {
            cols = c
            rows = r
            rd.send({ terminal_action: { resize: { terminal_id: terminalId, rows, cols } } })
          }
        }
      } catch {
        /* ignore malformed frames */
      }
    })
    socket.on('close', () => {
      clearTimeout(openTimer)
      try {
        rd.send({ terminal_action: { close: { terminal_id: terminalId } } })
      } catch {
        /* ignore */
      }
      rd.close('浏览器已断开')
      finish('终端会话已关闭')
    })
    return
  }

  // ---------------- Real SSH ----------------
  if (shell.protocol === 'ssh') {
    if (!shell.host || !shell.port) {
      fail('SSH 连接信息不完整，请联系管理员补全资源配置', 'config')
      return
    }
    let secret: ReturnType<typeof requireVaultSecret>
    try {
      secret = requireVaultSecret(row.id, 'shell')
    } catch (err) {
      fail(err instanceof Error ? err.message : '凭据缺失', 'secret_missing')
      return
    }
    const conn = new SshClient()
    let stream: any = null
    let connected = false
    const connectTimer = setTimeout(() => {
      if (!connected) {
        conn.destroy()
        fail('连接超时（15 秒）：目标主机不可达', 'timeout')
      }
    }, 16000)

    conn.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finishKb) => {
      finishKb(prompts.map(() => secret.payload.password || ''))
    })
    conn.on('ready', () => {
      connected = true
      clearTimeout(connectTimer)
      conn.shell({ term: shell.term || 'xterm-256color', cols: 120, rows: 32 }, (err, s) => {
        if (err) {
          conn.end()
          fail(friendlyNetworkError(err), 'shell_failed')
          return
        }
        stream = s
        send(socket, {
          type: 'ready',
          sessionId,
          protocol: 'ssh',
          demo: false,
          hostLabel: row.name,
          host: shell.host,
          port: shell.port,
          username: shell.username,
        })
        s.on('data', (chunk: Buffer) => send(socket, { type: 'data', data: Buffer.from(chunk).toString('base64') }))
        s.stderr?.on('data', (chunk: Buffer) => send(socket, { type: 'data', data: Buffer.from(chunk).toString('base64') }))
        s.on('close', () => {
          conn.end()
          send(socket, { type: 'exit', message: '远程 Shell 已退出' })
          finish('远程 Shell 正常退出')
          socket.close(1000, 'remote_exit')
        })
      })
    })
    conn.on('error', (err) => {
      clearTimeout(connectTimer)
      if (!connected) fail(friendlyNetworkError(err), 'ssh_error')
      else {
        send(socket, { type: 'error', code: 'ssh_error', message: friendlyNetworkError(err) })
        finish(`SSH 连接出错：${safeError(err)}`)
        socket.close(1011, 'ssh_error')
      }
    })
    conn.on('close', () => {
      clearTimeout(connectTimer)
      if (!finished) {
        send(socket, { type: 'exit', message: 'SSH 连接已关闭' })
        finish('SSH 连接关闭')
        socket.close(1000, 'closed')
      }
    })
    conn.on('banner', (message) => send(socket, { type: 'data', data: Buffer.from(message).toString('base64') }))

    const connectConfig: any = {
      host: shell.host,
      port: shell.port,
      username: shell.username || '',
      readyTimeout: 15000,
      keepaliveInterval: 15000,
      keepaliveCountMax: 3,
      tryKeyboard: true,
    }
    if (secret.kind === 'key' && secret.payload.privateKey) {
      connectConfig.privateKey = secret.payload.privateKey
      if (secret.payload.passphrase) connectConfig.passphrase = secret.payload.passphrase
    } else {
      connectConfig.password = secret.payload.password || ''
    }
    try {
      conn.connect(connectConfig)
    } catch (err) {
      clearTimeout(connectTimer)
      fail(friendlyNetworkError(err), 'ssh_error')
      return
    }

    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString())
        if (msg.type === 'input' && typeof msg.data === 'string' && stream) {
          stream.write(Buffer.from(msg.data, 'base64'))
        } else if (msg.type === 'resize' && stream) {
          const cols = Math.max(20, Math.min(400, Number(msg.cols) || 120))
          const rows = Math.max(5, Math.min(200, Number(msg.rows) || 32))
          try {
            stream.setWindow(rows, cols, 0, 0)
          } catch {
            /* ignore */
          }
        }
      } catch {
        /* ignore */
      }
    })
    socket.on('close', () => {
      clearTimeout(connectTimer)
      try {
        stream?.end()
      } catch {
        /* ignore */
      }
      try {
        conn.end()
      } catch {
        /* ignore */
      }
    })
    return
  }

  fail('不支持的终端协议，请联系管理员检查资源配置', 'unsupported_protocol')
}
