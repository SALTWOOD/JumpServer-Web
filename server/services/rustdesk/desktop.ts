import type { FastifyRequest } from 'fastify'
import type { WebSocket } from 'ws'
import { resolveSession } from '../../lib/auth.js'
import { DEMO_MODE } from '../../config.js'
import { audit, safeError } from '../../lib/audit.js'
import { getEffectiveAccess, getResourceRow, parseResourceConfig } from '../../lib/resources.js'
import { bindConnection, endSession, startSession } from '../sessions.js'
import { ApiError } from '../../lib/http.js'
import { RustDeskBridgeError, normalizeServerConfig, resolveRustDeskEndpoint, resolveRustDeskPassword, rustDeskDebugLogger } from './config.js'
import { connectRustDesk, type RdMessage, type RustDeskSession } from './session.js'
import type { RustDeskPeerInfo } from '../../../shared/types.js'

function sendJson(socket: WebSocket, payload: Record<string, unknown>): void {
  if (socket.readyState === 1) socket.send(JSON.stringify(payload))
}

function sendBinaryFrame(socket: WebSocket, codec: string, key: boolean, pts: number, display: number, data: Buffer): void {
  if (socket.readyState !== 1) return
  // [u32 header length][JSON header][raw encoded frame]
  const header = Buffer.from(JSON.stringify({ c: codec, k: key, p: pts, d: display }), 'utf8')
  const prefix = Buffer.alloc(4)
  prefix.writeUInt32LE(header.length, 0)
  socket.send(Buffer.concat([prefix, header, data]))
}

function sanitizePeer(peer: RustDeskPeerInfo): Record<string, unknown> {
  return {
    platform: peer.platform || '',
    version: peer.version || '',
    currentDisplay: peer.currentDisplay ?? 0,
    displays: peer.displays.map((d) => ({ x: d.x, y: d.y, width: d.width, height: d.height, name: d.name || '', scale: d.scale || 1, online: d.online !== false })),
  }
}

function bridgeErrorMessage(err: unknown): { code: string; message: string } {
  if (err instanceof RustDeskBridgeError || err instanceof ApiError) {
    const message = err.code === 'auth' ? '认证失败，请管理员检查密码'
      : err.code === 'handshake_failed' ? '握手失败，请管理员检查公钥'
      : '图形会话连接失败，请联系管理员'
    return { code: err.code || 'bridge_error', message }
  }
  return { code: 'bridge_error', message: 'RustDesk 会话桥接失败，请稍后重试或联系管理员' }
}

const VIDEO_CODEC_FIELDS: [string, string][] = [
  ['vp9', 'vp9s'],
  ['vp8', 'vp8s'],
  ['av1', 'av1s'],
  ['h264', 'h264s'],
  ['h265', 'h265s'],
]

export async function handleDesktopSocket(socket: WebSocket, req: FastifyRequest, resourceId: string): Promise<void> {
  const user = req.user || resolveSession(req)
  if (!user) {
    sendJson(socket, { type: 'error', code: 'unauthorized', message: '登录状态已失效，请重新使用 Passkey 登录' })
    socket.close(4401, 'unauthorized')
    return
  }
  let row: ReturnType<typeof getResourceRow>
  try {
    row = getResourceRow(resourceId, user)
  } catch {
    sendJson(socket, { type: 'error', code: 'not_found', message: '资源不存在' })
    socket.close(4404, 'not_found')
    return
  }
  if (!getEffectiveAccess(user, row).channels.includes('desktop')) {
    audit(req, {
      action: 'access.denied',
      category: 'access',
      targetType: 'resource',
      targetId: row.id,
      targetName: row.name,
      detail: '尝试打开未授权的图形会话，已拦截',
      status: 'denied',
    })
    sendJson(socket, { type: 'error', code: 'forbidden', message: '你没有被授权使用该服务器的图形会话' })
    socket.close(4403, 'forbidden')
    return
  }
  if (!!row.is_demo && DEMO_MODE) {
    sendJson(socket, { type: 'error', code: 'demo_resource', message: '演示资源使用内置演示桌面，不走真实 RustDesk 桥接' })
    socket.close(4400, 'demo_resource')
    return
  }

  const log = rustDeskDebugLogger(row.id, 'rustdesk-desktop')
  const cfg = normalizeServerConfig(parseResourceConfig(row))
  if (!cfg.desktop || cfg.desktop.protocol !== 'rustdesk') {
    sendJson(socket, { type: 'error', code: 'channel_missing', message: '该服务器未配置图形会话' })
    socket.close(4400, 'channel_missing')
    return
  }

  const sessionId = startSession({
    userId: user.id,
    userName: user.name,
    resourceId: row.id,
    channel: 'desktop',
    protocol: 'rustdesk',
    req,
    demo: false,
    metadata: { note: 'RustDesk 图形会话 · Jump 协议桥接' },
  })
  audit(req, {
    action: 'session.desktop.start',
    category: 'session',
    targetType: 'resource',
    targetId: row.id,
    targetName: row.name,
    detail: '发起 RustDesk 图形会话 · 由跳板服务器桥接视频流与输入事件',
  })

  let finished = false
  let session: RustDeskSession | null = null
  const abort = new AbortController()
  const unbind = bindConnection(sessionId, req, resourceId, 'desktop', () => {
    finished = true
    clearInterval(pingTimer)
    abort.abort()
    socket.terminate()
    session?.close('会话已结束')
  })
  const finish = (note: string) => {
    if (finished) return
    finished = true
    clearInterval(pingTimer)
    unbind()
    try {
      session?.close(note)
    } catch {
      /* ignore */
    }
    endSession(sessionId, req, note)
  }
  const pingTimer = setInterval(() => {
    try {
      socket.ping()
    } catch {
      /* ignore */
    }
  }, 25000)

  socket.on('close', () => {
    abort.abort()
    finish('图形会话已关闭')
  })
  socket.on('error', () => {
    abort.abort()
    finish('图形会话连接异常')
  })

  sendJson(socket, { type: 'status', phase: 'connecting', message: '正在通过跳板服务器连接 RustDesk 目标主机…' })
  log(`[/ws/desktop] 浏览器 ${user.name} 请求图形会话，会话 ${sessionId}`)

  try {
    const endpoint = resolveRustDeskEndpoint(cfg, 'desktop')
    const password = resolveRustDeskPassword(row.id, cfg, 'desktop')
    session = await connectRustDesk({
      endpoint,
      password,
      channel: 'desktop',
      operatorName: user.name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 64) || 'Jump',
      signal: abort.signal,
      log,
    })
  } catch (err) {
    log(`[/ws/desktop] 连接失败：${safeError(err)}${err instanceof Error && err.stack ? `\n${err.stack}` : ''}`)
    if (!abort.signal.aborted && socket.readyState === 1) {
      const info = bridgeErrorMessage(err)
      sendJson(socket, { type: 'error', ...info })
      finish('RustDesk 连接失败')
      socket.close(1011, info.code)
    } else {
      finish('图形会话已取消')
    }
    return
  }
  if (abort.signal.aborted) {
    session.close('浏览器已断开')
    return
  }

  const active = session
  let audioEnabled = false
  let sentReady = false
  let warnedRawFrame = false
  sendJson(socket, { type: 'ready', sessionId, protocol: 'rustdesk', demo: false })
  active.onClose(() => {
    if (finished) return
    if (socket.readyState === 1) sendJson(socket, { type: 'closed', message: 'RustDesk 会话已断开' })
    finish('RustDesk 会话结束')
    try {
      socket.close(1000, 'closed')
    } catch {
      /* ignore */
    }
  })
  active.onMessage((msg: RdMessage) => {
    if (socket.readyState !== 1) return
    try {
      if (msg.audio_frame) {
        const data = msg.audio_frame.data
        if (audioEnabled && data?.length && data.length <= 4096 && socket.bufferedAmount < 512 * 1024) {
          sendBinaryFrame(socket, 'opus', true, 0, 0, data)
        }
        return
      }
      if (msg.video_frame) {
        const vf = msg.video_frame
        const display = Number(vf.display || 0)
        let sentAny = false
        for (const [codec, field] of VIDEO_CODEC_FIELDS) {
          const container = vf[field]
          if (!container || !Array.isArray(container.frames)) continue
          for (const f of container.frames) {
            if (!f?.data || !f.data.length) continue
            sendBinaryFrame(socket, codec, !!f.key, Number(f.pts || 0), display, f.data)
            sentAny = true
          }
        }
        if (!sentAny && (vf.rgb || vf.yuv)) {
          if (!warnedRawFrame) {
            warnedRawFrame = true
            sendJson(socket, { type: 'error', code: 'unsupported_frame', message: '目标主机发送了未加密/原始像素帧，当前网页播放器仅支持 VP8 / VP9 / AV1 / H.264 视频流' })
          }
        }
        if (!sentReady) {
          sentReady = true
          sendJson(socket, { type: 'streaming' })
        }
        return
      }
      if (!sentReady) {
        sentReady = true
        sendJson(socket, { type: 'streaming' })
      }
      if (msg.cursor_position) {
        const p = msg.cursor_position
        sendJson(socket, { type: 'cursor', x: Number(p.x || 0), y: Number(p.y || 0) })
      } else if (msg.misc?.close_reason) {
        sendJson(socket, { type: 'closed', message: '远端主机已结束会话' })
      } else if (msg.message_box) {
        sendJson(socket, {
          type: 'messagebox',
          title: String(msg.message_box.title || ''),
          text: String(msg.message_box.text || ''),
          msgtype: String(msg.message_box.msgtype || ''),
        })
      } else if (msg.peer_info) {
        const peer = active.peerInfo
        sendJson(socket, { type: 'peer', peer: sanitizePeer(peer) })
      } else if (msg.misc?.refresh_video || msg.misc?.supported_encoding) {
        // informational only
      }
    } catch {
      /* ignore malformed frames */
    }
  })

  socket.on('message', (raw: Buffer) => {
    if (finished) return
    let msg: any
    try {
      msg = JSON.parse(raw.toString())
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return
    try {
      if (msg.type === 'audio' && typeof msg.enabled === 'boolean') {
        if (audioEnabled === msg.enabled) return
        active.send({ misc: { option: { disable_audio: msg.enabled ? 1 : 2 } } })
        audioEnabled = msg.enabled
      } else if (msg.type === 'ping') {
        sendJson(socket, { type: 'pong', t: Number(msg.t || 0) })
      } else if (msg.type === 'mouse') {
        const maskRaw = Number(msg.mask)
        const mask = Number.isFinite(maskRaw) ? Math.max(0, Math.min(0xff, Math.trunc(maskRaw))) : 0
        const x = Number.isFinite(Number(msg.x)) ? Math.trunc(Number(msg.x)) : 0
        const y = Number.isFinite(Number(msg.y)) ? Math.trunc(Number(msg.y)) : 0
        if (Math.abs(x) > 200000 || Math.abs(y) > 200000) return
        const modifiers = Array.isArray(msg.modifiers)
          ? msg.modifiers.map((n: any) => Math.trunc(Number(n))).filter((n: number) => Number.isFinite(n) && n >= 0 && n <= 101).slice(0, 8)
          : []
        active.sendMouse(mask, x, y, modifiers)
      } else if (msg.type === 'key') {
        const down = !!msg.down
        const k = msg.key && typeof msg.key === 'object' ? msg.key : {}
        const modifiers = Array.isArray(msg.modifiers)
          ? msg.modifiers.map((n: any) => Math.trunc(Number(n))).filter((n: number) => Number.isFinite(n) && n >= 0 && n <= 101).slice(0, 8)
          : []
        const payload: Record<string, any> = { down, press: false, modifiers }
        if (Number.isInteger(k.controlKey) && k.controlKey >= 0 && k.controlKey <= 101) payload.controlKey = k.controlKey
        else if (Number.isInteger(k.chr) && k.chr >= 0 && k.chr <= 0x10ffff) payload.chr = k.chr
        else if (Number.isInteger(k.unicode) && k.unicode >= 0 && k.unicode <= 0x10ffff) payload.unicode = k.unicode
        else if (typeof k.seq === 'string' && k.seq.length) payload.seq = k.seq.slice(0, 256)
        else return
        active.sendKeyEvent(payload)
      } else if (msg.type === 'refresh') {
        active.requestKeyframe()
      } else if (msg.type === 'close') {
        active.close('用户结束了图形会话')
      }
    } catch {
      /* ignore invalid input frames */
    }
  })
}
