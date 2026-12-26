/**
 * In-process fake RustDesk server stack (hbbs + hbbr + controlled peers) used by
 * the test-suite to exercise the jump bridge's real wire protocol: rendezvous key
 * exchange, punch-hole/relay negotiation, sodium secure handshake, login/password
 * hashing, video/input streaming, terminal actions, file transfer, plus the
 * RustDesk "direct IP access" listener (plain TCP, no rendezvous / handshake).
 *
 * It deliberately implements the peer side independently from the bridge code
 * (using the same low-level primitive helpers and protobuf schema) so the tests
 * verify handshake transcription, split keys, message framing and state machines.
 */
import net from 'node:net'
import { randomUUID } from 'node:crypto'
import { zstdCompressSync } from 'node:zlib'
import { encode, decode, CONN_TYPE } from '../server/services/rustdesk/proto.js'
import {
  boxKeyPair,
  edKeyPair,
  initSodium,
  openSymmetricKeyMsg,
  sha256,
  signMessage,
} from '../server/services/rustdesk/crypto.js'
import { RustDeskLink } from '../server/services/rustdesk/wire.js'

export interface FakeRustDeskOptions {
  targetId: string
  password: string
  hostname?: string
  /** If true, hbbs rejects punch requests whose licence_key is not its public key. */
  strictKey?: boolean
  /**
   * How hbbs / the controlled peer react to PunchHoleRequest:
   *  - 'relay' (default): the peer chooses relay → hbbs returns RelayResponse
   *  - 'punch': the peer opens a TCP punch listener → hbbs returns PunchHoleResponse with its address
   *  - 'punch_unreachable': like 'punch' but the advertised address is closed → controller must
   *    fall back to RequestRelay
   */
  punchBehavior?: 'relay' | 'punch' | 'punch_unreachable'
}

export interface FakeRustDeskEvents {
  punchRequests: any[]
  requestRelayRequests: any[]
  windowsFiles?: boolean
  loginRequests: any[]
  directLoginRequests: any[]
  punchDirectConnects: number
  desktopMessages: any[]
  terminalActions: any[]
  fileActions: { action: string; path?: string; id?: number; newName?: string }[]
  testDelayEchoes: number
  refreshes: number
  relayCount: number
}

interface FsNode {
  type: 'dir' | 'file'
  data?: Buffer
  mtime: number
}

export interface FakeRustDesk {
  targetId: string
  publicKey: string
  hbbsPort: number
  hbbrPort: number
  directPort: number
  events: FakeRustDeskEvents
  fs: Map<string, FsNode>
  stop: () => Promise<void>
}

function tryReadFrame(buf: Buffer): { frame: Buffer; rest: Buffer } | null {
  if (buf.length < 1) return null
  const headLen = (buf[0] & 3) + 1
  if (buf.length < headLen) return null
  let v = 0
  for (let i = 0; i < headLen; i++) v |= buf[i] << (8 * i)
  const len = (v >>> 2) >>> 0
  if (buf.length < headLen + len) return null
  return { frame: Buffer.from(buf.subarray(headLen, headLen + len)), rest: buf.subarray(headLen + len) }
}

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (addr && typeof addr === 'object') resolve(addr.port)
      else reject(new Error('failed to bind fake server'))
    })
  })
}

function parentOf(p: string): string {
  const s = p.replace(/\/+$/, '') || '/'
  if (s === '/') return '/'
  const i = s.lastIndexOf('/')
  return i <= 0 ? '/' : s.slice(0, i)
}

function normalize(p: string): string {
  const parts: string[] = []
  for (const seg of String(p || '/').split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return '/' + parts.join('/')
}

function joinPath(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir.replace(/\/+$/, '')}/${name}`
}

/** RustDesk `AddrMangle::encode` for IPv4 hosts (tests always use 127.0.0.1). */
export function encodeAddrMangle(host: string, port: number): Buffer {
  const octets = host.split('.').map((x) => Number(x) & 0xff)
  const ip = (octets[0] | (octets[1] << 8) | (octets[2] << 16) | (octets[3] << 24)) >>> 0
  const tm = Number((BigInt(Date.now()) * 1000n) & 0xffffffffn)
  const v = ((BigInt(ip) + BigInt(tm)) << 49n) | (BigInt(tm) << 17n) | BigInt(port + (tm & 0xffff))
  const bytes = Buffer.alloc(16)
  let x = v
  for (let i = 0; i < 16; i++) {
    bytes[i] = Number(x & 0xffn)
    x >>= 8n
  }
  let n = 16
  while (n > 0 && bytes[n - 1] === 0) n--
  return bytes.subarray(0, n)
}

export async function startFakeRustDesk(opts: FakeRustDeskOptions): Promise<FakeRustDesk> {
  await initSodium()
  const serverSign = edKeyPair()
  const peerIdentity = edKeyPair()
  const publicKey = serverSign.publicKey.toString('base64')
  const punchBehavior = opts.punchBehavior || 'relay'
  const events: FakeRustDeskEvents = {
    punchRequests: [],
    requestRelayRequests: [],
    loginRequests: [],
    directLoginRequests: [],
    punchDirectConnects: 0,
    desktopMessages: [],
    terminalActions: [],
    fileActions: [],
    testDelayEchoes: 0,
    refreshes: 0,
    relayCount: 0,
  }
  const fs = new Map<string, FsNode>([
    ['/', { type: 'dir', mtime: 1700000000 }],
    ['/data', { type: 'dir', mtime: 1700000000 }],
    ['/data/docs', { type: 'dir', mtime: 1700000000 }],
    ['/data/hello.txt', { type: 'file', data: Buffer.from('hello from fake rustdesk'), mtime: 1700000100 }],
    ['/data/docs/readme.md', { type: 'file', data: Buffer.from('# fake fs'), mtime: 1700000200 }],
    ['/empty-dir', { type: 'dir', mtime: 1700000000 }],
  ])

  const activeSockets = new Set<net.Socket>()
  const extraServers: net.Server[] = []
  const track = (s: net.Socket) => {
    activeSockets.add(s)
    s.on('close', () => activeSockets.delete(s))
  }

  // ------------------------------------------------------------------ shared peer protocol (after login)
  const dispatchAfterLogin = async (relay: RustDeskLink, connType: number) => {
    const sendMessage = (obj: Record<string, any>) => {
      if (!relay.isClosed) relay.sendFrame(encode('Message', obj))
    }

    // ------------------------------------------------------------------ desktop
    if (connType === CONN_TYPE.DEFAULT) {
      const sendVideo = (key: boolean) => {
        sendMessage({
          video_frame: {
            vp9s: { frames: [{ data: Buffer.from(key ? 'fake-vp9-keyframe' : 'fake-vp9-delta'), key, pts: key ? 0 : 33 }] },
            display: 0,
          },
        })
      }
      sendMessage({ test_delay: { last_delay: 12, target_bitrate: 2_000_000 } })
      sendVideo(true)
      relay.onFrame = null
      while (!relay.isClosed) {
        const frame = await relay.readFrame(0)
        if (!frame) break
        const msg = decode('Message', frame)
        if (msg.mouse_event || msg.key_event || msg.test_delay || msg.misc) {
          events.desktopMessages.push(msg)
        }
        if (msg.test_delay) events.testDelayEchoes += 1
        if (msg.misc?.option?.disable_audio) {
          sendMessage({ audio_frame: { data: Buffer.from([0xf8, 0xff, 0xfe]) } })
        }
        if (msg.misc?.refresh_video) {
          events.refreshes += 1
          sendVideo(true)
        }
        if (msg.mouse_event && msg.mouse_event.mask !== 0) {
          sendVideo(false)
        }
        if (msg.misc?.close_reason) break
      }
      return
    }

    // ------------------------------------------------------------------ terminal
    if (connType === CONN_TYPE.TERMINAL) {
      let terminalId = 1
      while (!relay.isClosed) {
        const frame = await relay.readFrame(0)
        if (!frame) break
        const msg = decode('Message', frame)
        const action = msg.terminal_action
        if (msg.misc?.close_reason) break
        if (!action) continue
        events.terminalActions.push(action)
        if (action.open) {
          terminalId = Number(action.open.terminal_id || 1)
          sendMessage({ terminal_response: { opened: { terminal_id: terminalId, success: true, pid: 4321 } } })
          sendMessage({ terminal_response: { data: { terminal_id: terminalId, data: Buffer.from('fake-shell$ '), compressed: false } } })
        } else if (action.data) {
          const input = Buffer.from(action.data.data || [])
          const echo = Buffer.concat([Buffer.from('echo:'), input])
          const compressed = echo.length > 4
          const payload = compressed ? zstdCompressSync(echo) : echo
          sendMessage({ terminal_response: { data: { terminal_id: terminalId, data: payload, compressed } } })
        } else if (action.resize) {
          sendMessage({ terminal_response: { data: { terminal_id: terminalId, data: Buffer.from(`[resize ${action.resize.rows}x${action.resize.cols}]\n`), compressed: false } } })
        } else if (action.close) {
          sendMessage({ terminal_response: { closed: { terminal_id: terminalId, exit_code: 0 } } })
          break
        }
      }
      return
    }

    // ------------------------------------------------------------------ file transfer
    if (connType === CONN_TYPE.FILE_TRANSFER) {
      interface SendJob {
        kind: 'send'
        id: number
        path: string
        data: Buffer
      }
      interface UploadJob {
        kind: 'upload'
        id: number
        dir: string
        name: string
        chunks: Buffer[]
        confirmed: boolean
      }
      const jobs = new Map<number, SendJob | UploadJob>()

      const sendError = (id: number, error: string, fileNum = -1) => {
        sendMessage({ file_response: { error: { id, error, file_num: fileNum } } })
      }
      const sendDone = (id: number, file_num = 0) => {
        sendMessage({ file_response: { done: { id, file_num } } })
      }
      const completeSend = (job: SendJob) => {
        const BLOCK = 65536
        const total = Math.max(1, Math.ceil(job.data.length / BLOCK))
        for (let i = 0; i < total; i++) {
          const chunk = job.data.subarray(i * BLOCK, Math.min(job.data.length, (i + 1) * BLOCK))
          if (!chunk.length) continue
          sendMessage({ file_response: { block: { id: job.id, file_num: 0, data: chunk, compressed: false, blk_id: i } } })
        }
        sendDone(job.id, 0)
        jobs.delete(job.id)
      }

      while (!relay.isClosed) {
        const frame = await relay.readFrame(0)
        if (!frame) break
        const msg = decode('Message', frame)
        if (msg.misc?.close_reason) break
        if (msg.file_action) {
          const fa = msg.file_action
          if (fa.read_dir) {
            const p = normalize(fa.read_dir.path)
            if (events.windowsFiles) {
              sendMessage({ file_response: { dir: { path: 'C:\\Users\\ops', entries: [] } } })
              const entries = p === '/' ? ['C:\\', 'D:'].map(name => ({ entry_type: 3, name }))
                : [{ entry_type: 0, name: 'Users' }]
              sendMessage({ file_response: { dir: { path: fa.read_dir.path, entries } } })
              continue
            }
            const node = fs.get(p)
            events.fileActions.push({ action: 'read_dir', path: p })
            if (!node) {
              sendError(0, 'No such file or directory (os error 2)')
            } else if (node.type !== 'dir') {
              sendError(0, 'Not a directory (os error 20)')
            } else {
              const prefix = p === '/' ? '/' : `${p}/`
              const entries: any[] = []
              for (const [fp, fn] of fs.entries()) {
                if (fp === p || !fp.startsWith(prefix)) continue
                const rel = fp.slice(prefix.length)
                if (!rel || rel.includes('/')) continue
                entries.push({ entry_type: fn.type === 'dir' ? 0 : 4, name: rel, size: fn.data?.length || 0, modified_time: fn.mtime })
              }
              sendMessage({ file_response: { dir: { id: 0, path: p, entries } } })
            }
          } else if (fa.create) {
            const p = normalize(fa.create.path)
            events.fileActions.push({ action: 'create', path: p, id: fa.create.id })
            fs.set(p, { type: 'dir', mtime: Math.floor(Date.now() / 1000) })
            sendDone(fa.create.id)
          } else if (fa.rename) {
            const p = normalize(fa.rename.path)
            const np = joinPath(parentOf(p), String(fa.rename.new_name || ''))
            events.fileActions.push({ action: 'rename', path: p, newName: fa.rename.new_name, id: fa.rename.id })
            const node = fs.get(p)
            if (!node) sendError(fa.rename.id, 'No such file or directory (os error 2)')
            else if (fs.has(np)) sendError(fa.rename.id, 'File exists (os error 17)')
            else {
              fs.delete(p)
              fs.set(np, node)
              sendDone(fa.rename.id)
            }
          } else if (fa.remove_dir) {
            const p = normalize(fa.remove_dir.path)
            events.fileActions.push({ action: 'remove_dir', path: p, id: fa.remove_dir.id })
            const node = fs.get(p)
            if (!node || node.type !== 'dir') sendError(fa.remove_dir.id, 'No such file or directory (os error 2)')
            else {
              const prefix = p === '/' ? '/' : `${p}/`
              const hasChild = [...fs.keys()].some((k) => k !== p && k.startsWith(prefix))
              if (hasChild && !fa.remove_dir.recursive) sendError(fa.remove_dir.id, 'Directory not empty (os error 39)')
              else {
                for (const k of [...fs.keys()]) if (k === p || k.startsWith(prefix)) fs.delete(k)
                sendDone(fa.remove_dir.id)
              }
            }
          } else if (fa.remove_file) {
            const p = normalize(fa.remove_file.path)
            events.fileActions.push({ action: 'remove_file', path: p, id: fa.remove_file.id })
            const node = fs.get(p)
            if (!node || node.type !== 'file') sendError(fa.remove_file.id, 'No such file or directory (os error 2)', fa.remove_file.file_num)
            else {
              fs.delete(p)
              sendDone(fa.remove_file.id, fa.remove_file.file_num)
            }
          } else if (fa.send) {
            const p = normalize(fa.send.path)
            const node = fs.get(p)
            events.fileActions.push({ action: 'send', path: p, id: fa.send.id })
            if (!node || node.type !== 'file') sendError(fa.send.id, 'No such file or directory (os error 2)')
            else {
              const job: SendJob = { kind: 'send', id: Number(fa.send.id), path: p, data: node.data || Buffer.alloc(0) }
              jobs.set(job.id, job)
              sendMessage({
                file_response: {
                  digest: { id: job.id, file_num: 0, last_modified: node.mtime, file_size: job.data.length, is_upload: false },
                },
              })
            }
          } else if (fa.receive) {
            const dir = normalize(fa.receive.path)
            const first = Array.isArray(fa.receive.files) ? fa.receive.files[0] : null
            events.fileActions.push({ action: 'receive', path: dir, id: fa.receive.id })
            if (!first) sendError(fa.receive.id, 'empty receive request')
            else {
              const job: UploadJob = {
                kind: 'upload',
                id: Number(fa.receive.id),
                dir,
                name: String(first.name || ''),
                chunks: [],
                confirmed: false,
              }
              jobs.set(job.id, job)
            }
          } else if (fa.send_confirm) {
            const sc = fa.send_confirm
            events.fileActions.push({ action: 'send_confirm', id: Number(sc.id) })
            if (sc.skip) {
              const job = jobs.get(Number(sc.id))
              if (job && job.kind === 'send') {
                sendDone(job.id, 0)
                jobs.delete(job.id)
              } else if (job && job.kind === 'upload') {
                job.confirmed = true
              }
            } else {
              const job = jobs.get(Number(sc.id))
              if (job && job.kind === 'send') completeSend(job)
              else if (job && job.kind === 'upload') job.confirmed = true
            }
          } else if (fa.cancel) {
            jobs.delete(Number(fa.cancel.id))
          }
          continue
        }
        if (msg.file_response) {
          const fr = msg.file_response
          if (fr.digest) {
            const job = jobs.get(Number(fr.digest.id))
            if (job && job.kind === 'upload') {
              sendMessage({
                file_response: {
                  digest: {
                    id: job.id,
                    file_num: 0,
                    last_modified: fr.digest.last_modified,
                    file_size: fr.digest.file_size,
                    is_upload: true,
                    is_identical: false,
                  },
                },
              })
            }
          } else if (fr.block) {
            const job = jobs.get(Number(fr.block.id))
            if (job && job.kind === 'upload' && Number(fr.block.file_num || 0) === 0) {
              job.chunks.push(Buffer.from(fr.block.data || []))
            }
          } else if (fr.done) {
            const job = jobs.get(Number(fr.done.id))
            if (job && job.kind === 'upload') {
              fs.set(joinPath(job.dir, job.name), {
                type: 'file',
                data: Buffer.concat(job.chunks),
                mtime: Math.floor(Date.now() / 1000),
              })
              jobs.delete(job.id)
              sendMessage({ file_response: { done: { id: job.id, file_num: 0 } } })
            }
          }
        }
      }
    }
  }

  /**
   * Send Hash, wait for LoginRequest, verify the salted password digest, reply with
   * peer_info or an error. Returns the resolved conn_type, or null when login failed.
   */
  const runLogin = async (
    link: RustDeskLink,
    connTypeHint: number | undefined,
    allowedUsernames: Set<string> | null,
  ): Promise<number | null> => {
    const sendMessage = (obj: Record<string, any>) => {
      if (!link.isClosed) link.sendFrame(encode('Message', obj))
    }
    const salt = 'fake-salt'
    const challenge = 'fake-challenge'
    sendMessage({ hash: { salt, challenge } })
    const lrFrame = await link.readFrame(8000)
    if (!lrFrame) return null
    const lr = decode('Message', lrFrame).login_request
    if (!lr) return null
    events.loginRequests.push(lr)
    if (connTypeHint === undefined) events.directLoginRequests.push(lr)
    if (allowedUsernames && !allowedUsernames.has(String(lr.username))) {
      sendMessage({ login_response: { error: 'Invalid username' } })
      await new Promise((r) => setTimeout(r, 100))
      return null
    }
    const h1 = sha256(opts.password, salt)
    const expected = opts.password ? sha256(h1, challenge) : Buffer.alloc(0)
    const got = Buffer.from(lr.password || [])
    if (!got.equals(expected)) {
      sendMessage({ login_response: { error: 'Wrong password' } })
      await new Promise((r) => setTimeout(r, 100))
      return null
    }
    const connType = connTypeHint ?? (lr.terminal ? CONN_TYPE.TERMINAL : lr.file_transfer ? CONN_TYPE.FILE_TRANSFER : CONN_TYPE.DEFAULT)
    sendMessage({
      login_response: {
        peer_info: {
          hostname: opts.hostname || 'fake-rustdesk-host',
          username: 'ops',
          platform: events.windowsFiles ? 'Windows' : 'Linux',
          version: '1.4.2',
          current_display: 0,
          displays: [{ x: 0, y: 0, width: 1280, height: 720, name: 'Fake Display', scale: 1 }],
        },
      },
    })
    return connType
  }

  /** Controlled peer side of the sodium secure handshake (responder): sends SignedId, awaits PublicKey. */
  const secureAccept = async (link: RustDeskLink): Promise<boolean> => {
    const eph = boxKeyPair()
    const signedIdBytes = signMessage(encode('IdPk', { id: opts.targetId, pk: eph.publicKey, kx_version: 1 }), peerIdentity.secretKey)
    link.sendFrame(encode('Message', { signed_id: { id: signedIdBytes } }))
    const pkFrame = await link.readFrame(8000)
    if (!pkFrame) return false
    const pkMsg = decode('Message', pkFrame).public_key
    if (!pkMsg) return false
    const shared = openSymmetricKeyMsg(Buffer.from(pkMsg.asymmetric_value), Buffer.from(pkMsg.symmetric_value), eph)
    const picked = Number(pkMsg.kx_version || 0)
    if (picked === 0) link.enableEncryptionV0(shared)
    else {
      link.enableEncryptionSplit(shared, false, {
        initiatorPk: Buffer.from(pkMsg.asymmetric_value),
        responderPk: eph.publicKey,
        advertised: 1,
        picked,
      })
    }
    return true
  }

  const signedPeerId = () =>
    signMessage(encode('IdPk', { id: opts.targetId, pk: peerIdentity.publicKey, kx_version: 1 }), serverSign.secretKey)

  // ------------------------------------------------------------------ hbbr (relay)
  interface Waiting {
    socket: net.Socket
    rest: Buffer
    uuid: string
  }
  const waiting = new Map<string, Waiting>()
  const pairedSockets = new WeakSet<net.Socket>()

  const pair = (a: Waiting, bSocket: net.Socket, bRest: Buffer) => {
    pairedSockets.add(a.socket)
    pairedSockets.add(bSocket)
    events.relayCount += 1
    if (a.rest.length) bSocket.write(a.rest)
    if (bRest.length) a.socket.write(bRest)
    a.socket.pipe(bSocket)
    bSocket.pipe(a.socket)
    a.socket.on('error', () => bSocket.destroy())
    bSocket.on('error', () => a.socket.destroy())
    a.socket.on('close', () => bSocket.destroy())
    bSocket.on('close', () => a.socket.destroy())
  }

  const hbbr = net.createServer((socket) => {
    track(socket)
    socket.setNoDelay(true)
    let buf: Buffer = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      if (pairedSockets.has(socket)) return
      buf = Buffer.concat([buf, chunk])
      const parsed = tryReadFrame(buf)
      if (!parsed) return
      socket.removeListener('data', onData)
      let uuid = ''
      try {
        const rv = decode('RendezvousMessage', parsed.frame)
        uuid = String(rv.request_relay?.uuid || '')
      } catch {
        socket.destroy()
        return
      }
      if (!uuid) {
        socket.destroy()
        return
      }
      const existing = waiting.get(uuid)
      if (existing) {
        waiting.delete(uuid)
        existing.socket.removeAllListeners('data')
        pair(existing, socket, parsed.rest)
      } else {
        const entry: Waiting = { socket, rest: Buffer.from(parsed.rest), uuid }
        waiting.set(uuid, entry)
        socket.on('data', (more: Buffer) => {
          if (!pairedSockets.has(socket)) entry.rest = Buffer.concat([entry.rest, more])
        })
        socket.on('close', () => {
          if (waiting.get(uuid) === entry) waiting.delete(uuid)
        })
      }
    }
    socket.on('data', onData)
    socket.on('error', () => {
      /* ignore */
    })
  })
  const hbbrPort = await listen(hbbr)

  const sockAddr = (port: number) => `127.0.0.1:${port}`

  // ------------------------------------------------------------------ controlled relay peer
  const makeRelayPeer = async (uuid: string, connType: number) => {
    let relay: RustDeskLink
    try {
      relay = await RustDeskLink.connect('127.0.0.1', hbbrPort, 5000)
    } catch {
      return
    }
    relay.sendFrame(encode('RendezvousMessage', { request_relay: { uuid } }))
    try {
      if (!(await secureAccept(relay))) return
      const resolved = await runLogin(relay, connType, new Set([opts.targetId]))
      if (resolved === null) return
      await dispatchAfterLogin(relay, resolved)
    } catch {
      /* connection aborted */
    } finally {
      relay.close()
    }
  }

  // ------------------------------------------------------------------ controlled direct-punch peer (peer opens a listener)
  const makePunchPeer = async (connType: number): Promise<number> => {
    let accepted: ((socket: net.Socket) => void) | null = null
    const server = net.createServer((socket) => {
      track(socket)
      socket.setNoDelay(true)
      if (accepted) accepted(socket)
    })
    extraServers.push(server)
    const port = await listen(server)
    accepted = (socket: net.Socket) => {
      void (async () => {
        const link = RustDeskLink.fromSocket(socket)
        events.punchDirectConnects += 1
        try {
          if (!(await secureAccept(link))) return
          const resolved = await runLogin(link, connType, new Set([opts.targetId]))
          if (resolved === null) return
          await dispatchAfterLogin(link, resolved)
        } catch {
          /* ignore */
        } finally {
          link.close()
        }
      })()
      setTimeout(() => {
        try {
          server.close()
        } catch {
          /* ignore */
        }
      }, 50)
    }
    return port
  }

  // ------------------------------------------------------------------ direct IP access listener (plain TCP, no handshake)
  const directServer = net.createServer((socket) => {
    track(socket)
    socket.setNoDelay(true)
    const link = RustDeskLink.fromSocket(socket)
    void (async () => {
      try {
        const resolved = await runLogin(link, undefined, null)
        if (resolved === null) return
        await dispatchAfterLogin(link, resolved)
      } catch {
        /* ignore */
      } finally {
        link.close()
      }
    })()
  })
  const directPort = await listen(directServer)

  // ------------------------------------------------------------------ hbbs (rendezvous)
  const hbbs = net.createServer((socket) => {
    track(socket)
    socket.setNoDelay(true)
    void (async () => {
      const link = RustDeskLink.fromSocket(socket)
      try {
        // Newer rendezvous key exchange (server speaks first, kx version 1).
        const eph = boxKeyPair()
        const signedPk = signMessage(eph.publicKey, serverSign.secretKey)
        link.sendFrame(encode('RendezvousMessage', { key_exchange: { keys: [signedPk], version: 1 } }))
        const respFrame = await link.readFrame(8000)
        if (!respFrame) return link.close()
        const resp = decode('RendezvousMessage', respFrame)
        const kx = resp.key_exchange
        if (!kx || !Array.isArray(kx.keys) || kx.keys.length !== 2) return link.close()
        const shared = openSymmetricKeyMsg(Buffer.from(kx.keys[0]), Buffer.from(kx.keys[1]), eph)
        const picked = Number(kx.version || 0)
        if (picked === 0) link.enableEncryptionV0(shared)
        else {
          link.enableEncryptionSplit(shared, false, {
            initiatorPk: Buffer.from(kx.keys[0]),
            responderPk: eph.publicKey,
            advertised: 1,
            picked,
          })
        }

        while (!link.isClosed) {
          const frame = await link.readFrame(10000)
          if (!frame) break
          let rv: Record<string, any>
          try {
            rv = decode('RendezvousMessage', frame)
          } catch {
            continue
          }
          if (rv.request_relay) {
            const rf = rv.request_relay
            events.requestRelayRequests.push(rf)
            const uuid = String(rf.uuid || '')
            if (!uuid) continue
            void makeRelayPeer(uuid, Number(rf.conn_type || 0))
            link.sendFrame(
              encode('RendezvousMessage', {
                relay_response: {
                  uuid,
                  relay_server: sockAddr(hbbrPort),
                  pk: signedPeerId(),
                  version: '1.4.2',
                },
              }),
            )
            continue
          }
          const ph = rv.punch_hole_request
          if (!ph) continue
          events.punchRequests.push(ph)
          if (String(ph.id) !== opts.targetId) {
            link.sendFrame(encode('RendezvousMessage', { punch_hole_response: { failure: 0 } }))
            continue
          }
          if (opts.strictKey && String(ph.licence_key || '') !== publicKey) {
            link.sendFrame(encode('RendezvousMessage', { punch_hole_response: { failure: 3 } }))
            continue
          }
          const connType = Number(ph.conn_type || 0)
          if (punchBehavior === 'relay') {
            const uuid = randomUUID()
            void makeRelayPeer(uuid, connType)
            link.sendFrame(
              encode('RendezvousMessage', {
                relay_response: {
                  uuid,
                  relay_server: sockAddr(hbbrPort),
                  pk: signedPeerId(),
                  version: '1.4.2',
                },
              }),
            )
          } else {
            let punchPort: number
            if (punchBehavior === 'punch') {
              punchPort = await makePunchPeer(connType)
            } else {
              // Bind then release an ephemeral port so the advertised address refuses connections.
              const dead = net.createServer()
              punchPort = await listen(dead)
              await new Promise<void>((r) => dead.close(() => r()))
            }
            link.sendFrame(
              encode('RendezvousMessage', {
                punch_hole_response: {
                  socket_addr: encodeAddrMangle('127.0.0.1', punchPort),
                  pk: signedPeerId(),
                  failure: 0,
                  relay_server: sockAddr(hbbrPort),
                  is_local: false,
                },
              }),
            )
          }
        }
      } catch {
        /* connection aborted */
      } finally {
        link.close()
      }
    })()
  })
  const hbbsPort = await listen(hbbs)

  return {
    targetId: opts.targetId,
    publicKey,
    hbbsPort,
    hbbrPort,
    directPort,
    events,
    fs,
    stop: async () => {
      for (const s of activeSockets) {
        try {
          s.destroy()
        } catch {
          /* ignore */
        }
      }
      await Promise.all([
        new Promise<void>((r) => hbbs.close(() => r())),
        new Promise<void>((r) => hbbr.close(() => r())),
        new Promise<void>((r) => directServer.close(() => r())),
        ...extraServers.map((s) => new Promise<void>((r) => s.close(() => r()))),
      ])
    },
  }
}

// Keep helper tree types referenced for TS isolatedModules consumers.
export type { FakeRustDeskOptions as FakeRustDeskConfig }
export { parentOf as fakeParentOf }
