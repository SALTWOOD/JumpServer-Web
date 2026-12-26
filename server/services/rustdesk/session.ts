import { randomBytes as nodeRandomBytes, randomUUID } from 'node:crypto'
import {
  CONN_TYPE,
  KEYBOARD_MODE,
  NAT_TYPE,
  decode,
  encode,
  unionOf,
} from './proto.js'
import {
  createSymmetricKeyMsg,
  initSodium,
  parseServerKey,
  sha256,
  signOpen,
} from './crypto.js'
import { RustDeskLink } from './wire.js'
import {
  RUSTDESK_WIRE_VERSION,
  RustDeskBridgeError,
  describeRustDeskEndpoint,
  parseAddress,
  rustDeskLoginUsername,
  type ResolvedRustDeskEndpoint,
} from './config.js'
import type { RustDeskPeerInfo } from '../../../shared/types.js'

export type RustDeskChannel = 'desktop' | 'shell' | 'files'
export type RdMessage = Record<string, any>

export interface RustDeskSessionOptions {
  operatorName?: string
  endpoint: ResolvedRustDeskEndpoint
  password: string
  channel: RustDeskChannel
  log?: (line: string) => void
  signal?: AbortSignal
}

export interface DecodedIdPk {
  id: string
  pk: Buffer
  kxVersion: number
}

function decodeIdPkMessage(message: Buffer): DecodedIdPk | null {
  try {
    const obj = decode('IdPk', message)
    return { id: String(obj.id || ''), pk: Buffer.from(obj.pk || []), kxVersion: Number(obj.kx_version || 0) }
  } catch {
    return null
  }
}

/** Verify a sodiumoxide-style signed IdPk blob (signature || protobuf). */
function verifySignedIdPk(signed: Buffer, publicKey: Buffer | null): DecodedIdPk | null {
  if (!publicKey || !signed.length) return null
  const message = signOpen(signed, publicKey)
  if (!message) return null
  return decodeIdPkMessage(message)
}

/** Parse a signed blob without verifying (signature is fixed 64 bytes, protobuf follows). */
function parseSignedIdPkUnverified(signed: Buffer): DecodedIdPk | null {
  if (signed.length <= 64) return null
  return decodeIdPkMessage(signed.subarray(64))
}

function abortError(): RustDeskBridgeError {
  return new RustDeskBridgeError('aborted', '会话已取消')
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError()
}

/** Map a LoginResponse error string into a friendly message. */
function mapLoginError(raw: string): string {
  const s = raw.trim()
  const low = s.toLowerCase()
  if (/wrong password|password.*(wrong|incorrect)|incorrect password/.test(low)) return 'RustDesk 访问密码错误，请管理员检查托管凭据'
  if (/2fa|verification code|totp/.test(low)) return '目标主机开启了两步验证，Jump 中继暂不支持自动输入验证码'
  if (/too many|frequent|try again/.test(low)) return '登录尝试过于频繁，已被目标主机暂时限制，请稍后再试'
  if (/not.*(allowed|authorized|whitelist)|ip.*(block|denied)/.test(low)) return '目标主机拒绝了本次登录（IP 白名单或安全策略限制）'
  if (/version/.test(low)) return `目标主机不接受当前客户端版本：${s}`
  return s ? `RustDesk 登录被拒绝：${s}` : 'RustDesk 登录被拒绝'
}

function parseDisplays(peerInfo: any): RustDeskPeerInfo {
  const displays = Array.isArray(peerInfo.display_list?.displays)
    ? peerInfo.display_list.displays
    : Array.isArray(peerInfo.displays)
      ? peerInfo.displays
      : []
  return {
    hostname: String(peerInfo.hostname || ''),
    username: String(peerInfo.username || ''),
    platform: String(peerInfo.platform || ''),
    version: String(peerInfo.version || ''),
    currentDisplay: Number(peerInfo.current_display || 0),
    displays: displays.map((d: any) => ({
      x: Number(d.x || 0),
      y: Number(d.y || 0),
      width: Number(d.width || 0),
      height: Number(d.height || 0),
      name: typeof d.name === 'string' ? d.name : undefined,
      scale: Number(d.scale || d.scale_ratio || 1),
      online: d.online !== false,
    })),
  }
}

function buildDesktopOptionMessage(): Record<string, any> {
  return {
    // ImageQuality.Balanced = 3
    image_quality: 3,
    // BoolOption.Yes = 2, No = 1
    disable_audio: 2,
    disable_clipboard: 2,
    enable_file_transfer: 1,
    show_remote_cursor: 1,
    show_my_cursor: 1,
    supported_decoding: {
      ability_vp9: 1,
      ability_vp8: 1,
      ability_h264: 0,
      ability_h265: 0,
      ability_av1: 0,
      // PreferCodec.VP9 = 1
      prefer: 1,
      i444: { vp8: false, vp9: false, av1: false, h264: false, h265: false },
      // Chroma.I420 = 0
      prefer_chroma: 0,
    },
  }
}

function channelWireType(channel: RustDeskChannel): number {
  if (channel === 'files') return CONN_TYPE.FILE_TRANSFER
  if (channel === 'shell') return CONN_TYPE.TERMINAL
  return CONN_TYPE.DEFAULT
}

/** One attached RustDesk peer session (already authenticated). */
export class RustDeskSession {
  peerInfo: RustDeskPeerInfo = { hostname: '', displays: [] }
  readonly channel: RustDeskChannel
  readonly link: RustDeskLink
  private listeners = new Set<(msg: RdMessage) => void>()
  private closeListeners = new Set<(reason: string) => void>()
  private closed = false
  private closeReason = ''
  private readerStarted = false

  constructor(link: RustDeskLink, channel: RustDeskChannel, peerInfoObj: any) {
    this.link = link
    this.channel = channel
    if (peerInfoObj) this.peerInfo = parseDisplays(peerInfoObj)
    link.onClose = () => this.finish(link.lastError?.message || 'RustDesk 连接已断开')
    link.onFrame = null
  }

  get isClosed(): boolean {
    return this.closed
  }

  get isEncrypted(): boolean {
    return this.link.encrypted
  }

  /** Register a listener for decoded Message objects (one union key set). */
  onMessage(fn: (msg: RdMessage) => void): () => void {
    this.listeners.add(fn)
    this.ensureReader()
    return () => this.listeners.delete(fn)
  }

  onClose(fn: (reason: string) => void): () => void {
    this.closeListeners.add(fn)
    if (this.closed) fn(this.closeReason)
    return () => this.closeListeners.delete(fn)
  }

  /** Send a Message union object, e.g. `{ mouse_event: {...} }`. */
  send(obj: RdMessage): void {
    if (this.closed) return
    this.link.sendFrame(encode('Message', obj))
  }

  sendMouse(mask: number, x: number, y: number, modifiers: number[] = []): void {
    this.send({ mouse_event: { mask, x, y, modifiers: modifiers.length ? modifiers : undefined } })
  }

  sendKeyEvent(key: Record<string, any>): void {
    this.send({
      key_event: {
        down: !!key.down,
        press: !!key.press,
        mode: KEYBOARD_MODE.LEGACY,
        ...(key.controlKey !== undefined ? { control_key: key.controlKey } : {}),
        ...(key.chr !== undefined ? { chr: key.chr } : {}),
        ...(key.unicode !== undefined ? { unicode: key.unicode } : {}),
        ...(key.seq !== undefined ? { seq: key.seq } : {}),
        ...(Array.isArray(key.modifiers) && key.modifiers.length ? { modifiers: key.modifiers } : {}),
      },
    })
  }

  requestKeyframe(): void {
    this.send({ misc: { refresh_video: true } })
  }

  close(reason = '会话已关闭'): void {
    this.finish(reason)
    try {
      this.link.close()
    } catch {
      /* ignore */
    }
  }

  private finish(reason: string): void {
    if (this.closed) return
    this.closed = true
    this.closeReason = reason
    for (const fn of [...this.closeListeners]) {
      try {
        fn(reason)
      } catch {
        /* ignore */
      }
    }
    this.closeListeners.clear()
    this.listeners.clear()
  }

  private ensureReader(): void {
    if (this.readerStarted) return
    this.readerStarted = true
    void (async () => {
      while (!this.closed) {
        const frame = await this.link.readFrame(0)
        if (frame === null) break
        if (this.closed) break
        let msg: RdMessage
        try {
          msg = decode('Message', frame)
        } catch {
          continue
        }
        // 回显 TestDelay 保活。
        if (msg.test_delay) {
          try {
            this.send({ test_delay: msg.test_delay })
          } catch {
            /* ignore */
          }
        }
        if (msg.misc?.close_reason) {
          for (const fn of [...this.listeners]) {
            try {
              fn(msg)
            } catch {
              /* ignore */
            }
          }
          this.close(String(msg.misc.close_reason || '远端已结束会话'))
          return
        }
        for (const fn of [...this.listeners]) {
          try {
            fn(msg)
          } catch {
            /* listener errors must not kill the read loop */
          }
        }
      }
      this.finish(this.link.lastError?.message || 'RustDesk 连接已断开')
    })()
  }
}

async function readMessage(link: RustDeskLink, timeoutMs: number, signal?: AbortSignal): Promise<RdMessage | null> {
  throwIfAborted(signal)
  const frame = await link.readFrame(timeoutMs)
  throwIfAborted(signal)
  if (frame === null) return null
  try {
    return decode('Message', frame)
  } catch {
    throw new RustDeskBridgeError('protocol', 'RustDesk 协议消息解包失败')
  }
}

async function serverHandshake(hbbs: RustDeskLink, endpoint: ResolvedRustDeskEndpoint, log: (s: string) => void): Promise<void> {
  // 新版 hbbs 先发送 KeyExchange；旧版不发送。
  const first = await hbbs.readFrame(1500)
  if (!first) {
    log('RustDesk 服务器未发送 KeyExchange（旧版或未启用加密握手），以明文进行 rendezvous')
    return
  }
  let rv: Record<string, any>
  try {
    rv = decode('RendezvousMessage', first)
  } catch {
    throw new RustDeskBridgeError('protocol', 'RustDesk 服务器握手消息无效')
  }
  if (!rv.key_exchange) return
  const ex = rv.key_exchange
  const keys: Buffer[] = Array.isArray(ex.keys) ? ex.keys.map((k: Buffer) => Buffer.from(k)) : []
  if (keys.length !== 1) throw new RustDeskBridgeError('handshake_failed', 'RustDesk 服务器密钥交换消息无效')
  const serverPk = parseServerKey(endpoint.publicKey)
  if (!serverPk) {
    throw new RustDeskBridgeError('config', 'RustDesk 服务器启用了加密握手，但未配置或配置了无效的 Public Key')
  }
  const signedPk = signOpen(keys[0], serverPk)
  if (!signedPk || signedPk.length !== 32) {
    throw new RustDeskBridgeError('handshake_failed', 'RustDesk 服务器公钥校验失败（Public Key 不匹配）')
  }
  const theirPk = Buffer.from(signedPk)
  const advertised = Number(ex.version || 0)
  const picked = Math.min(advertised, 1)
  log(`RustDesk 服务器 KeyExchange 验签通过（advertised=${advertised} picked=${picked}）`)
  const kx = createSymmetricKeyMsg(theirPk)
  hbbs.sendFrame(encode('RendezvousMessage', { key_exchange: { keys: [kx.ourPk, kx.sealedKey], version: picked } }))
  if (picked === 0) {
    hbbs.enableEncryptionV0(kx.key)
  } else {
    hbbs.enableEncryptionSplit(kx.key, true, {
      initiatorPk: kx.ourPk,
      responderPk: theirPk,
      advertised,
      picked,
    })
  }
  log(`RustDesk rendezvous 通道加密已启用（KX v${picked}）`)
}

interface RelayTarget {
  uuid: string
  relayServer: string
  signedIdPk: Buffer
}

interface PunchDirectTarget {
  kind: 'direct'
  host: string
  port: number
  relayServer: string
  signedIdPk: Buffer
  isLocal: boolean
}

interface RelayRouteTarget {
  kind: 'relay'
  uuid: string
  relayServer: string
  signedIdPk: Buffer
}

type PeerRoute = RelayRouteTarget | PunchDirectTarget

/**
 * Decode RustDesk `AddrMangle` bytes (IPv4 mangled into up to 16 little-endian bytes,
 * or 16 IPv6 octets + 2-byte LE port) back into a TCP host/port.
 */
export function decodeAddrMangle(bytes: Buffer): { host: string; port: number } | null {
  if (!bytes || !bytes.length) return null
  if (bytes.length > 16) {
    if (bytes.length !== 18) return null
    const groups: string[] = []
    for (let i = 0; i < 16; i += 2) groups.push(bytes.readUInt16BE(i).toString(16))
    const port = bytes.readUInt16LE(16)
    if (port <= 0) return null
    return { host: groups.join(':'), port }
  }
  const padded = Buffer.alloc(16)
  bytes.copy(padded, 0, 0, bytes.length)
  let n = 0n
  for (let i = 15; i >= 0; i--) n = (n << 8n) | BigInt(padded[i])
  const tm = Number((n >> 17n) & 0xffffffffn)
  const ipNum = Number(((n >> 49n) - BigInt(tm)) & 0xffffffffn)
  // RustDesk casts the difference to u16, which drops the upper bits borrowed from tm.
  const port = (Number(n & 0xffffffn) - (tm & 0xffff)) & 0xffff
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  const host = [ipNum & 0xff, (ipNum >>> 8) & 0xff, (ipNum >>> 16) & 0xff, (ipNum >>> 24) & 0xff].join('.')
  return { host, port }
}

function failureText(payload: any): string {
  const failure = Number(payload.failure || 0)
  const other = String(payload.other_failure || '').trim()
  if (other) return other
  switch (failure) {
    case 0:
      return '目标 RustDesk ID 不存在或未注册到该服务器'
    case 2:
      return '目标主机离线（RustDesk 未运行或未连接到中继服务器）'
    case 3:
      return 'RustDesk Public Key / 许可证不匹配'
    case 4:
      return 'RustDesk 许可证使用超出限制'
    default:
      return 'RustDesk 服务器拒绝了打洞请求'
  }
}

/** 打洞失败回退中继时向 hbbs 声明的中继地址。 */
function resolveRelayHint(relayServer: string | undefined, endpoint: ResolvedRustDeskEndpoint): string {
  const given = String(relayServer || '').trim()
  if (given) return given
  const host = endpoint.relayHost || endpoint.serverHost
  const port = endpoint.relayHost ? endpoint.relayPort || 21117 : 21117
  const formatted = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `${formatted}:${port}`
}

function resolveRelayAddress(relayServer: string | undefined, endpoint: ResolvedRustDeskEndpoint): { host: string; port: number } {
  const server = String(relayServer || '').trim()
  if (server) return parseAddress(server, 21117, 'RustDesk 中继服务器地址')
  if (endpoint.relayHost) return { host: endpoint.relayHost, port: endpoint.relayPort || 21117 }
  return { host: endpoint.serverHost, port: 21117 }
}

async function punchAndAwaitRelay(
  hbbs: RustDeskLink,
  endpoint: ResolvedRustDeskEndpoint,
  channel: RustDeskChannel,
  log: (s: string) => void,
  signal?: AbortSignal,
): Promise<PeerRoute> {
  const req = {
    id: endpoint.id,
    nat_type: NAT_TYPE.SYMMETRIC,
    licence_key: endpoint.publicKey,
    conn_type: channelWireType(channel),
    token: '',
    version: RUSTDESK_WIRE_VERSION,
    force_relay: true,
    udp_port: 0,
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    throwIfAborted(signal)
    const t0 = Date.now()
    hbbs.sendFrame(encode('RendezvousMessage', { punch_hole_request: req }))
    log(
      `[punch #${attempt}] 发送 PunchHoleRequest：id=${endpoint.id} conn_type=${req.conn_type} nat_type=SYMMETRIC force_relay=true version=${req.version}`,
    )
    const deadline = Date.now() + 6000
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now()
      const frame = await hbbs.readFrame(remaining)
      throwIfAborted(signal)
      if (!frame) break
      let rv: Record<string, any>
      try {
        rv = decode('RendezvousMessage', frame)
      } catch (err: any) {
        log(`[punch #${attempt}] 无法解析 rendezvous 消息：${err?.message || err}`)
        continue
      }
      if (rv.key_exchange) continue
      if (rv.relay_response) {
        const rr = rv.relay_response
        log(
          `[punch #${attempt}] 收到 RelayResponse（${Date.now() - t0}ms）：uuid=${rr.uuid || ''} relay_server=${rr.relay_server || ''} pk=${rr.pk?.length || 0}B refuse=${rr.refuse_reason || '-'}`,
        )
        if (rr.refuse_reason) throw new RustDeskBridgeError('peer_refused', `目标主机拒绝了中继请求：${rr.refuse_reason}`)
        if (!rr.uuid) throw new RustDeskBridgeError('protocol', 'RustDesk 中继响应缺少会话标识')
        return {
          kind: 'relay',
          uuid: String(rr.uuid),
          relayServer: String(rr.relay_server || ''),
          signedIdPk: Buffer.from(rr.pk || []),
        }
      }
      if (rv.punch_hole_response) {
        const ph = rv.punch_hole_response
        const addrBytes: Buffer = ph.socket_addr ? Buffer.from(ph.socket_addr) : Buffer.alloc(0)
        log(
          `[punch #${attempt}] 收到 PunchHoleResponse（${Date.now() - t0}ms）：socket_addr=${addrBytes.length}B failure=${ph.failure || 0} other_failure=${ph.other_failure || '-'} relay_server=${ph.relay_server || '-'} is_local=${!!ph.is_local} is_udp=${!!ph.is_udp} pk=${ph.pk?.length || 0}B nat_type=${ph.nat_type ?? '-'}`,
        )
        if (!addrBytes.length) throw new RustDeskBridgeError('peer_error', failureText(ph))
        const decoded = decodeAddrMangle(addrBytes)
        if (!decoded) throw new RustDeskBridgeError('protocol', 'RustDesk 服务器返回的对端地址无法解析')
        log(`[punch #${attempt}] 对端要求直连打洞：${decoded.host}:${decoded.port}（is_local=${!!ph.is_local}）`)
        return {
          kind: 'direct',
          host: decoded.host,
          port: decoded.port,
          relayServer: String(ph.relay_server || ''),
          signedIdPk: Buffer.from(ph.pk || []),
          isLocal: !!ph.is_local,
        }
      }
    }
    log(`[punch #${attempt}] 等待 rendezvous 响应超时（${Date.now() - t0}ms）`)
  }
  throw new RustDeskBridgeError('peer_offline', '目标主机未响应：请确认 RustDesk 在线、ID 正确且与中继服务器网络互通')
}

async function requestRelayFallback(
  endpoint: ResolvedRustDeskEndpoint,
  channel: RustDeskChannel,
  relayServerHint: string,
  initialSignedIdPk: Buffer,
  log: (s: string) => void,
  signal?: AbortSignal,
): Promise<RelayTarget> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    throwIfAborted(signal)
    const t0 = Date.now()
    let link: RustDeskLink
    try {
      link = await RustDeskLink.connect(endpoint.serverHost, endpoint.serverPort, 8000)
    } catch (err: any) {
      log(`[relay-fallback #${attempt}] 连接 rendezvous 服务器失败：${err?.message || err}`)
      continue
    }
    try {
      await serverHandshake(link, endpoint, log)
      const uuid = randomUUID()
      link.sendFrame(
        encode('RendezvousMessage', {
          request_relay: {
            id: endpoint.id,
            uuid,
            relay_server: relayServerHint,
            conn_type: channelWireType(channel),
            secure: true,
          },
        }),
      )
      log(
        `[relay-fallback #${attempt}] 发送 RequestRelay：id=${endpoint.id} uuid=${uuid} relay_server=${relayServerHint || '(默认)'} conn_type=${channelWireType(channel)}`,
      )
      const deadline = Date.now() + 7000
      while (Date.now() < deadline) {
        const frame = await link.readFrame(deadline - Date.now())
        throwIfAborted(signal)
        if (!frame) break
        let rv: Record<string, any>
        try {
          rv = decode('RendezvousMessage', frame)
        } catch {
          continue
        }
        if (!rv.relay_response) continue
        const rr = rv.relay_response
        log(
          `[relay-fallback #${attempt}] 收到 RelayResponse（${Date.now() - t0}ms）：uuid=${rr.uuid || ''} relay_server=${rr.relay_server || ''} pk=${rr.pk?.length || 0}B refuse=${rr.refuse_reason || '-'}`,
        )
        if (rr.refuse_reason) throw new RustDeskBridgeError('peer_refused', `目标主机拒绝了中继请求：${rr.refuse_reason}`)
        return {
          uuid,
          relayServer: String(rr.relay_server || relayServerHint || ''),
          signedIdPk: rr.pk?.length ? Buffer.from(rr.pk) : initialSignedIdPk,
        }
      }
      log(`[relay-fallback #${attempt}] 等待 RelayResponse 超时（${Date.now() - t0}ms）`)
    } finally {
      try {
        link.close()
      } catch {
        /* ignore */
      }
    }
  }
  throw new RustDeskBridgeError('network', '已尝试直连 RustDesk 主机但未成功，回退请求中继也超时，请检查后端到 rendezvous / 中继服务器的网络')
}

async function connectRelayPeer(
  endpoint: ResolvedRustDeskEndpoint,
  channel: RustDeskChannel,
  target: RelayTarget,
  log: (s: string) => void,
): Promise<RustDeskLink> {
  const relayAddr = resolveRelayAddress(target.relayServer, endpoint)
  log(`连接 RustDesk 中继 ${relayAddr.host}:${relayAddr.port}（uuid=${target.uuid}）`)
  let relay: RustDeskLink
  try {
    relay = await RustDeskLink.connect(relayAddr.host, relayAddr.port, 15000)
  } catch (err: any) {
    log(`连接 RustDesk 中继失败：${err?.message || err}`)
    throw new RustDeskBridgeError('network', '无法连接 RustDesk 中继服务，请检查后端中继配置与网络连通性')
  }
  relay.sendFrame(
    encode('RendezvousMessage', {
      request_relay: {
        id: endpoint.id,
        uuid: target.uuid,
        licence_key: endpoint.publicKey,
        conn_type: channelWireType(channel),
        secure: true,
      },
    }),
  )
  return relay
}

async function securePeerHandshake(
  relay: RustDeskLink,
  endpoint: ResolvedRustDeskEndpoint,
  signedIdPk: Buffer,
  log: (s: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  let peerIdentityPk: Buffer | null = null
  if (signedIdPk.length) {
    const serverPk = endpoint.publicKeyBytes
    if (serverPk) {
      const idpk = verifySignedIdPk(signedIdPk, serverPk)
      if (!idpk) throw new RustDeskBridgeError('handshake_failed', 'RustDesk 服务器签名校验失败（Public Key 不匹配）')
      if (idpk.id !== endpoint.id) throw new RustDeskBridgeError('handshake_failed', 'RustDesk 对端 ID 与中继服务器签名不一致')
      peerIdentityPk = idpk.pk
      log(`对端身份签名校验通过：id=${idpk.id} kx_version=${idpk.kxVersion}`)
    } else {
      log('未配置 Public Key，跳过对端身份签名校验（建议在资源中填写公钥）')
    }
  } else {
    log('服务器未下发对端身份签名（pk 为空，通常因未配置 Public Key），跳过身份签名校验')
  }

  const frame = await relay.readFrame(12000)
  throwIfAborted(signal)
  if (!frame) throw new RustDeskBridgeError('handshake_failed', 'RustDesk 对端未响应安全握手')
  let msg: RdMessage
  try {
    msg = decode('Message', frame)
  } catch {
    throw new RustDeskBridgeError('handshake_failed', 'RustDesk 对端握手消息无效')
  }
  if (!msg.signed_id) {
    log(`握手阶段收到意外的首帧（字段：${Object.keys(msg).join(',') || '空'}）`)
    throw new RustDeskBridgeError('handshake_failed', 'RustDesk 对端未发送身份信息')
  }
  const signedBlob = Buffer.from(msg.signed_id.id || [])
  let idpk: DecodedIdPk | null
  if (peerIdentityPk) {
    idpk = verifySignedIdPk(signedBlob, peerIdentityPk)
    if (!idpk) throw new RustDeskBridgeError('handshake_failed', 'RustDesk 对端身份签名校验失败')
    if (idpk.id !== endpoint.id) throw new RustDeskBridgeError('handshake_failed', 'RustDesk 对端身份与本端请求的 ID 不一致')
  } else {
    idpk = parseSignedIdPkUnverified(signedBlob)
    if (!idpk) throw new RustDeskBridgeError('handshake_failed', 'RustDesk 对端身份消息无法解析')
  }
  if (idpk.pk.length !== 32) throw new RustDeskBridgeError('handshake_failed', 'RustDesk 对端临时公钥无效')
  log(`收到对端 SignedId：id=${idpk.id || '(空)'} kx_version=${idpk.kxVersion}，回送 PublicKey 完成密钥协商`)
  const theirEphemeral = idpk.pk
  const advertised = Number(idpk.kxVersion || 0)
  const picked = Math.min(advertised, 1)
  const kx = createSymmetricKeyMsg(theirEphemeral)
  relay.sendFrame(
    encode('Message', {
      public_key: { asymmetric_value: kx.ourPk, symmetric_value: kx.sealedKey, kx_version: picked },
    }),
  )
  if (picked === 0) {
    relay.enableEncryptionV0(kx.key)
  } else {
    relay.enableEncryptionSplit(kx.key, true, {
      initiatorPk: kx.ourPk,
      responderPk: theirEphemeral,
      advertised,
      picked,
    })
  }
  log(`RustDesk 端到端加密已建立（kx v${picked}）`)
}

function buildLoginRequest(
  endpoint: ResolvedRustDeskEndpoint,
  channel: RustDeskChannel,
  passwordDigest: Buffer,
  operatorName?: string,
): Record<string, any> {
  const req: Record<string, any> = {
    username: rustDeskLoginUsername(endpoint),
    my_id: `${operatorName ? '' : 'jump'}${nodeRandomBytes(6).toString('hex')}`,
    my_name: operatorName?.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 64) || 'Jump',
    my_platform: 'Linux',
    version: RUSTDESK_WIRE_VERSION,
    session_id: Number(BigInt('0x' + nodeRandomBytes(7).toString('hex'))),
    hwid: nodeRandomBytes(16),
  }
  if (passwordDigest.length) req.password = passwordDigest
  if (channel === 'desktop') {
    req.option = buildDesktopOptionMessage()
  } else if (channel === 'files') {
    req.file_transfer = { dir: '', show_hidden: true }
  } else {
    req.terminal = { service_id: '' }
  }
  return req
}

/** 等待 Hash 挑战并完成登录握手。 */
async function performLogin(
  link: RustDeskLink,
  endpoint: ResolvedRustDeskEndpoint,
  channel: RustDeskChannel,
  password: string,
  log: (s: string) => void,
  signal?: AbortSignal,
  operatorName?: string,
): Promise<any> {
  // Wait for Hash{salt, challenge} from the controlled peer.
  let hash: { salt: string; challenge: string } | null = null
  const hashDeadline = Date.now() + 12000
  while (!hash) {
    throwIfAborted(signal)
    const remain = hashDeadline - Date.now()
    if (remain <= 0) break
    const msg = await readMessage(link, remain, signal)
    if (!msg) break
    if (msg.test_delay) {
      link.sendFrame(encode('Message', { test_delay: msg.test_delay }))
      continue
    }
    if (msg.hash) {
      hash = { salt: String(msg.hash.salt || ''), challenge: String(msg.hash.challenge || '') }
      break
    }
    if (msg.login_response) throw new RustDeskBridgeError('protocol', 'RustDesk 登录顺序异常')
  }
  if (!hash) throw new RustDeskBridgeError('timeout', 'RustDesk 对端未返回认证挑战（通道类型可能被目标主机禁用）')

  const h1 = sha256(password, hash.salt)
  const digest = password ? sha256(h1, hash.challenge) : Buffer.alloc(0)
  link.sendFrame(encode('Message', { login_request: buildLoginRequest(endpoint, channel, digest, operatorName) }))
  log(`已提交登录请求：username=${rustDeskLoginUsername(endpoint)} channel=${channel} password=${password ? '已按挑战哈希' : '空'}`)

  const loginDeadline = Date.now() + (password ? 18000 : 90000)
  let loginResponse: Record<string, any> | null = null
  while (!loginResponse) {
    throwIfAborted(signal)
    const remain = loginDeadline - Date.now()
    if (remain <= 0) {
      throw new RustDeskBridgeError(
        'timeout',
        password
          ? '等待 RustDesk 登录响应超时（目标主机可能未响应或网络不稳定）'
          : '等待主机端点击「接受」超时，请确认目标主机有人值守并允许连接',
      )
    }
    const msg = await readMessage(link, remain, signal)
    if (!msg) throw new RustDeskBridgeError('closed', 'RustDesk 对端在登录阶段关闭了连接（密码错误次数过多或安全策略拒绝）')
    if (msg.test_delay) {
      link.sendFrame(encode('Message', { test_delay: msg.test_delay }))
      continue
    }
    if (msg.login_response) loginResponse = msg.login_response
  }
  if (loginResponse.error) throw new RustDeskBridgeError('auth', mapLoginError(String(loginResponse.error)))
  const peerInfoObj = loginResponse.peer_info || {}
  log(`RustDesk 登录成功：hostname=${peerInfoObj.hostname || '-'} platform=${peerInfoObj.platform || '-'} version=${peerInfoObj.version || '-'}`)
  return peerInfoObj
}

/** 直连模式：明文 TCP 连接主机直连端口。 */
async function connectDirectPeer(
  endpoint: ResolvedRustDeskEndpoint,
  channel: RustDeskChannel,
  password: string,
  log: (s: string) => void,
  signal: AbortSignal | undefined,
  registerLink: (link: RustDeskLink) => void,
  operatorName?: string,
): Promise<RustDeskSession> {
  const host = endpoint.directHost || endpoint.serverHost
  const port = endpoint.directPort || endpoint.serverPort
  const t0 = Date.now()
  let link: RustDeskLink
  try {
    link = await RustDeskLink.connect(host, port, 8000)
  } catch (err: any) {
    log(`[direct] TCP 连接 ${host}:${port} 失败（${Date.now() - t0}ms）：${err?.message || err}`)
    throw new RustDeskBridgeError('network', `无法直连 RustDesk 主机 ${host}:${port}（明文 TCP），请检查直连地址、端口与网络连通性`)
  }
  registerLink(link)
  log(`[direct] TCP 已连接 ${host}:${port}（${Date.now() - t0}ms），等待主机发送认证挑战（Hash）`)
  try {
    const peerInfoObj = await performLogin(link, endpoint, channel, password, log, signal, operatorName)
    log('[direct] 登录成功（明文 TCP 直连，无 rendezvous / 中继 / 流加密）')
    link.onFrame = null
    return new RustDeskSession(link, channel, peerInfoObj)
  } catch (err) {
    try {
      link.close()
    } catch {
      /* ignore */
    }
    throw err
  }
}

/** 连接 RustDesk 对端（直连或 rendezvous/中继），完成加密握手与登录。 */
export async function connectRustDesk(opts: RustDeskSessionOptions): Promise<RustDeskSession> {
  await initSodium()
  const { endpoint, channel, password, signal } = opts
  const log = opts.log || (() => {})
  const links: RustDeskLink[] = []
  const onAbort = () => {
    for (const l of links) {
      try {
        l.close()
      } catch {
        /* ignore */
      }
    }
  }
  if (signal) signal.addEventListener('abort', onAbort, { once: true })

  try {
    throwIfAborted(signal)
    log(`[connect] ${describeRustDeskEndpoint(endpoint)} channel=${channel} password=${password ? '已配置' : '空'}`)

    if (endpoint.mode === 'direct') {
      return await connectDirectPeer(endpoint, channel, password, log, signal, (l) => links.push(l), opts.operatorName)
    }

    const t0 = Date.now()
    log(`连接 RustDesk 服务器 ${endpoint.serverHost}:${endpoint.serverPort}（${endpoint.mode === 'public' ? '官方公共服务器' : '自建服务器'}）`)
    let hbbs: RustDeskLink
    try {
      hbbs = await RustDeskLink.connect(endpoint.serverHost, endpoint.serverPort, 12000)
    } catch (err: any) {
      log(`连接 RustDesk 服务器失败：${err?.message || err}`)
      throw new RustDeskBridgeError('network', '无法连接 RustDesk 服务，请检查后端资源配置与网络连通性')
    }
    links.push(hbbs)
    try {
      await serverHandshake(hbbs, endpoint, log)
      const route = await punchAndAwaitRelay(hbbs, endpoint, channel, log, signal)
      try {
        hbbs.close()
      } catch {
        /* ignore */
      }

      let peerLink: RustDeskLink
      let signedIdPk: Buffer
      if (route.kind === 'direct') {
        log(`[punch] 对端未选择中继，尝试直连打洞地址 ${route.host}:${route.port} …`)
        const tDirect = Date.now()
        let direct: RustDeskLink | null = null
        try {
          direct = await RustDeskLink.connect(route.host, route.port, 4000)
        } catch (err: any) {
          log(`[punch] 直连 ${route.host}:${route.port} 失败（${Date.now() - tDirect}ms）：${err?.message || err}`)
        }
        throwIfAborted(signal)
        if (direct) {
          log(`[punch] 直连打洞成功（${Date.now() - tDirect}ms），进入端到端握手`)
          links.push(direct)
          peerLink = direct
          signedIdPk = route.signedIdPk
        } else {
          const relayHint = resolveRelayHint(route.relayServer, endpoint)
          log(`[punch] 改用中继回退（relay_server=${relayHint}）`)
          const target = await requestRelayFallback(endpoint, channel, relayHint, route.signedIdPk, log, signal)
          peerLink = await connectRelayPeer(endpoint, channel, target, log)
          links.push(peerLink)
          signedIdPk = target.signedIdPk
        }
      } else {
        peerLink = await connectRelayPeer(endpoint, channel, route, log)
        links.push(peerLink)
        signedIdPk = route.signedIdPk
      }

      await securePeerHandshake(peerLink, endpoint, signedIdPk, log, signal)
      const peerInfoObj = await performLogin(peerLink, endpoint, channel, password, log, signal, opts.operatorName)
      log(`RustDesk 会话建立完成（总耗时 ${Date.now() - t0}ms）`)

      peerLink.onFrame = null
      return new RustDeskSession(peerLink, channel, peerInfoObj)
    } catch (err) {
      for (const l of links) {
        try {
          l.close()
        } catch {
          /* ignore */
        }
      }
      throw err
    }
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}

export { KEYBOARD_MODE, unionOf }
