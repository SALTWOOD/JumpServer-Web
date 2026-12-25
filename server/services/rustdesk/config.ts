import net from 'node:net'
import type { RustDeskEndpoint, RustDeskMode, RustDeskOverride, ServerConfig } from '../../../shared/types.js'
import { RUSTDESK_DIRECT_PORT } from '../../../shared/types.js'
import { getVaultSecret } from '../vault.js'
import { normalizeMac } from '../wol.js'

export const OFFICIAL_RENDEZVOUS_HOST = 'rs-ny.rustdesk.com'
export const OFFICIAL_RENDEZVOUS_PORT = 21116
export const OFFICIAL_RELAY_PORT = 21117
export const DIRECT_ACCESS_PORT = RUSTDESK_DIRECT_PORT
export const OFFICIAL_PUBLIC_KEY = 'OeVuKk5nlHiXp+APNn0Y3pC1Iwpwn44JGqrQCsWqmBw='
export const RUSTDESK_WIRE_VERSION = '1.4.2'

export class RustDeskBridgeError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'RustDeskBridgeError'
    this.code = code
  }
}

export interface ResolvedRustDeskEndpoint {
  id: string
  mode: RustDeskMode
  /** rendezvous 主机或直连主机。 */
  serverHost: string
  serverPort: number
  relayHost?: string
  relayPort?: number
  publicKey: string
  publicKeyBytes: Buffer | null
  /** Present for `direct` mode. */
  directHost?: string
  directPort?: number
}

export interface ParsedAddress {
  host: string
  port: number
}

/** 解析 host / host:port / tcp://host:port。 */
export function parseAddress(input: string, defaultPort: number, label: string): ParsedAddress {
  let s = String(input || '').trim()
  if (!s) throw new RustDeskBridgeError('config', `${label}未填写`)
  if (/^tcp:\/\//i.test(s)) s = s.replace(/^tcp:\/\//i, '')
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    throw new RustDeskBridgeError('config', `${label}目前仅支持 TCP 地址（host 或 host:port）`)
  }
  if (s.includes('/') || s.includes('?') || s.includes('#') || s.includes('@')) {
    throw new RustDeskBridgeError('config', `${label}格式无效：请填写 host 或 host:port`)
  }
  let host = s
  let port = defaultPort
  const bracket = s.match(/^\[([^\]]+)\](?::(\d+))?$/)
  if (bracket) {
    host = bracket[1]
    if (bracket[2]) port = Number(bracket[2])
  } else {
    const idx = s.lastIndexOf(':')
    if (idx > 0 && s.indexOf(':') === idx) {
      const p = Number(s.slice(idx + 1))
      if (!Number.isInteger(p) || p <= 0 || p > 65535) throw new RustDeskBridgeError('config', `${label}端口无效`)
      port = p
      host = s.slice(0, idx)
    }
  }
  if (!/^[a-zA-Z0-9._\-:[\]]+$/.test(host)) throw new RustDeskBridgeError('config', `${label}主机名无效`)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new RustDeskBridgeError('config', `${label}端口无效`)
  return { host, port }
}

function nonEmpty(...vals: (string | undefined | null)[]): string | undefined {
  for (const v of vals) {
    const s = typeof v === 'string' ? v.trim() : ''
    if (s) return s
  }
  return undefined
}

/** 规范化旧版配置字段。 */
export function normalizeServerConfig(raw: any): ServerConfig {
  const cfg: ServerConfig = {}
  if (!raw || typeof raw !== 'object') return cfg
  if (typeof raw.os === 'string' && raw.os) cfg.os = raw.os
  if (typeof raw.address === 'string' && raw.address) cfg.address = raw.address
  const mac = normalizeMac(raw.mac)
  if (mac) cfg.mac = mac
  if (raw.desktop && typeof raw.desktop === 'object' && raw.desktop.protocol === 'rustdesk') {
    const rd = raw.desktop.rustdesk || {}
    const directHost = nonEmpty(rd.directHost)
    // Legacy `direct` mode (pre direct-access support) was mapped to self/public; keep that
    // behaviour only when no directHost is stored.
    let mode: RustDeskMode | undefined
    if (rd.mode === 'direct' && directHost) mode = 'direct'
    else if (rd.mode === 'self' || (rd.mode === 'direct' && rd.server)) mode = 'self'
    else if (rd.mode === 'public' || rd.mode === 'direct') mode = 'public'
    else if (directHost) mode = 'direct'
    const outRd: RustDeskEndpoint = { id: String(rd.id || '').trim(), mode }
    if (mode === 'direct') {
      outRd.directHost = directHost
      if (Number(rd.directPort) > 0) outRd.directPort = Number(rd.directPort)
    } else {
      outRd.server = nonEmpty(rd.server)
      outRd.relay = nonEmpty(rd.relay)
      outRd.publicKey = nonEmpty(rd.publicKey, rd.key)
    }
    cfg.desktop = { protocol: 'rustdesk', rustdesk: outRd }
  }
  if (raw.shell && typeof raw.shell === 'object') {
    const s = raw.shell
    const protocol = s.protocol === 'rustdesk' ? 'rustdesk' : s.protocol === 'ssh' ? 'ssh' : undefined
    if (protocol) {
      const out: NonNullable<ServerConfig['shell']> = { protocol }
      if (typeof s.hostFingerprint === 'string') out.hostFingerprint = s.hostFingerprint
      if (typeof s.host === 'string' && s.host) out.host = s.host
      if (Number(s.port) > 0) out.port = Number(s.port)
      if (typeof s.username === 'string' && s.username) out.username = s.username
      if (s.authType === 'key' || s.authType === 'password') out.authType = s.authType
      if (typeof s.term === 'string' && s.term) out.term = s.term
      if (s.rustdesk && typeof s.rustdesk === 'object') {
        const o = s.rustdesk
        const ov: RustDeskOverride = {}
        if (nonEmpty(o.id)) ov.id = String(o.id).trim()
        const oDirectHost = nonEmpty(o.directHost)
        if (o.mode === 'direct' || (o.mode !== 'self' && o.mode !== 'public' && oDirectHost)) ov.mode = 'direct'
        else if (o.mode === 'self' || o.mode === 'public') ov.mode = o.mode
        if (ov.mode === 'direct') {
          if (oDirectHost) ov.directHost = oDirectHost
          if (Number(o.directPort) > 0) ov.directPort = Number(o.directPort)
        } else {
          if (nonEmpty(o.server)) ov.server = o.server.trim()
          if (nonEmpty(o.relay)) ov.relay = o.relay.trim()
          if (nonEmpty(o.publicKey, o.key)) ov.publicKey = nonEmpty(o.publicKey, o.key)
        }
        if (Object.keys(ov).length) out.rustdesk = ov
      }
      cfg.shell = out
    }
  }
  if (raw.files && typeof raw.files === 'object') {
    const f = raw.files
    const protocol = f.protocol === 'rustdesk' ? 'rustdesk' : f.protocol === 'sftp' ? 'sftp' : undefined
    if (protocol) {
      const out: NonNullable<ServerConfig['files']> = { protocol }
      if (typeof f.hostFingerprint === 'string') out.hostFingerprint = f.hostFingerprint
      if (typeof f.host === 'string' && f.host) out.host = f.host
      if (Number(f.port) > 0) out.port = Number(f.port)
      if (typeof f.username === 'string' && f.username) out.username = f.username
      if (typeof f.rootPath === 'string' && f.rootPath) out.rootPath = f.rootPath
      if (f.authType === 'key' || f.authType === 'password') out.authType = f.authType
      if (f.rustdesk && typeof f.rustdesk === 'object') {
        const o = f.rustdesk
        const ov: RustDeskOverride = {}
        if (nonEmpty(o.id)) ov.id = String(o.id).trim()
        const oDirectHost = nonEmpty(o.directHost)
        if (o.mode === 'direct' || (o.mode !== 'self' && o.mode !== 'public' && oDirectHost)) ov.mode = 'direct'
        else if (o.mode === 'self' || o.mode === 'public') ov.mode = o.mode
        if (ov.mode === 'direct') {
          if (oDirectHost) ov.directHost = oDirectHost
          if (Number(o.directPort) > 0) ov.directPort = Number(o.directPort)
        } else {
          if (nonEmpty(o.server)) ov.server = o.server.trim()
          if (nonEmpty(o.relay)) ov.relay = o.relay.trim()
          if (nonEmpty(o.publicKey, o.key)) ov.publicKey = nonEmpty(o.publicKey, o.key)
        }
        if (Object.keys(ov).length) out.rustdesk = ov
      }
      cfg.files = out
    }
  }
  return cfg
}

function mergeEndpoint(base: RustDeskEndpoint | undefined, override: RustDeskOverride | undefined): {
  id?: string
  mode?: string
  server?: string
  relay?: string
  publicKey?: string
  directHost?: string
  directPort?: number
} {
  return {
    id: nonEmpty(override?.id, base?.id),
    mode: nonEmpty(override?.mode, base?.mode),
    server: nonEmpty(override?.server, base?.server),
    relay: nonEmpty(override?.relay, base?.relay),
    publicKey: nonEmpty(override?.publicKey, base?.publicKey),
    directHost: nonEmpty(override?.directHost, base?.directHost),
    directPort: override?.directPort ?? base?.directPort,
  }
}

/** 解析通道的 RustDesk 端点，覆盖字段留空时继承图形会话配置。 */
export function resolveRustDeskEndpoint(cfg: ServerConfig, channel: 'desktop' | 'shell' | 'files'): ResolvedRustDeskEndpoint {
  const base = cfg.desktop?.rustdesk
  const override = channel === 'desktop' ? undefined : cfg[channel]?.rustdesk
  const merged = mergeEndpoint(base, override)
  const id = String(merged.id || '').replace(/\s+/g, '')
  if (id && !/^[A-Za-z0-9._-]+$/.test(id)) throw new RustDeskBridgeError('config', 'RustDesk 目标 ID 格式无效')

  const mode: RustDeskMode =
    merged.mode === 'direct'
      ? 'direct'
      : merged.mode === 'self'
        ? 'self'
        : merged.mode === 'public'
          ? 'public'
          : !merged.id && merged.directHost
            ? 'direct'
            : merged.server
              ? 'self'
              : 'public'

  if (mode === 'direct') {
    const addr = parseAddress(merged.directHost || '', merged.directPort || DIRECT_ACCESS_PORT, 'RustDesk 直连地址')
    return {
      id,
      mode,
      serverHost: addr.host,
      serverPort: addr.port,
      relayHost: undefined,
      relayPort: undefined,
      publicKey: '',
      publicKeyBytes: null,
      directHost: addr.host,
      directPort: addr.port,
    }
  }

  if (!id) throw new RustDeskBridgeError('config', 'RustDesk 目标 ID 尚未配置，请联系管理员补全资源设置')
  let serverHost: string
  let serverPort: number
  let publicKey: string
  if (mode === 'public') {
    serverHost = OFFICIAL_RENDEZVOUS_HOST
    serverPort = OFFICIAL_RENDEZVOUS_PORT
    publicKey = merged.publicKey || OFFICIAL_PUBLIC_KEY
  } else {
    const addr = parseAddress(merged.server || '', OFFICIAL_RENDEZVOUS_PORT, 'RustDesk 服务器地址')
    serverHost = addr.host
    serverPort = addr.port
    publicKey = merged.publicKey || ''
  }
  let relayHost: string | undefined
  let relayPort: number | undefined
  if (merged.relay) {
    const r = parseAddress(merged.relay, OFFICIAL_RELAY_PORT, 'RustDesk 中继服务器地址')
    relayHost = r.host
    relayPort = r.port
  }
  let publicKeyBytes: Buffer | null = null
  if (publicKey) {
    const b = Buffer.from(publicKey.replace(/\s+/g, ''), 'base64')
    publicKeyBytes = b.length === 32 ? b : null
  }
  return { id, mode, serverHost, serverPort, relayHost, relayPort, publicKey, publicKeyBytes }
}

/** LoginRequest 的 username：中继模式为 RustDesk ID，直连模式为 IP 或 domain:port。 */
export function rustDeskLoginUsername(endpoint: ResolvedRustDeskEndpoint): string {
  if (endpoint.mode !== 'direct') return endpoint.id
  const host = endpoint.directHost || endpoint.serverHost
  const port = endpoint.directPort || endpoint.serverPort
  if (net.isIP(host)) return host
  return `${host}:${port}`
}

/** 仅 JUMP_RUSTDESK_DEBUG=1 时输出到服务端控制台。 */
export function rustDeskDebugLogger(resourceId: string, tag = 'rustdesk'): (line: string) => void {
  const on = process.env.JUMP_RUSTDESK_DEBUG === '1'
  const prefix = `[${tag}:${resourceId}]`
  return (line: string) => {
    if (on) console.log(`${new Date().toISOString()} ${prefix} ${line}`)
  }
}

/** 仅用于服务端诊断日志。 */
export function describeRustDeskEndpoint(endpoint: ResolvedRustDeskEndpoint): string {
  if (endpoint.mode === 'direct') {
    return `direct ${endpoint.directHost}:${endpoint.directPort}（明文 TCP 直连，无 rendezvous / 中继）`
  }
  const keyState = endpoint.publicKey ? `publicKey=${endpoint.publicKey.slice(0, 6)}…` : 'publicKey=未配置'
  const relay = endpoint.relayHost ? ` relay=${endpoint.relayHost}:${endpoint.relayPort}` : ''
  return `${endpoint.mode} id=${endpoint.id || '-'} server=${endpoint.serverHost}:${endpoint.serverPort}${relay} ${keyState}`
}

/** 各通道优先使用自身凭据，否则回退图形会话密码。 */
export function resolveRustDeskPassword(resourceId: string, cfg: ServerConfig, channel: 'desktop' | 'shell' | 'files'): string {
  const passwordOf = (slot: 'desktop' | 'shell' | 'files'): string => {
    const secret = getVaultSecret(resourceId, slot)
    if (!secret) return ''
    if (secret.kind === 'password' && typeof secret.payload?.password === 'string') return secret.payload.password
    return ''
  }
  if (channel === 'desktop') return passwordOf('desktop')
  const own = passwordOf(channel)
  if (own) return own
  return passwordOf('desktop')
}
