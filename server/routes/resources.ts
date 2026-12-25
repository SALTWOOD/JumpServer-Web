import net from 'node:net'
import type { FastifyInstance } from 'fastify'
import { all, get, nowIso, run, tx } from '../lib/db.js'
import { requireAdmin, requireUser } from '../lib/auth.js'
import { ApiError, badRequest, forbidden, replyError } from '../lib/http.js'
import { audit, safeError } from '../lib/audit.js'
import { encryptSecret, randomId } from '../lib/crypto.js'
import {
  describeSessions,
  getEffectiveAccess,
  getResourceRow,
  parseResourceConfig,
  normalizeTags,
  toResourceDTO,
} from '../lib/resources.js'
import { DEMO_MODE } from '../config.js'
import { DIRECT_ACCESS_PORT, normalizeServerConfig, parseAddress, resolveRustDeskEndpoint } from '../services/rustdesk/config.js'
import { normalizeMac, sendWakeOnLan } from '../services/wol.js'
import type {
  AuditDTO,
  DatabaseConfig,
  FilesConfig,
  ResourceConfig,
  ResourceType,
  RustDeskMode,
  RustDeskOverride,
  SecretSlot,
  ServerConfig,
  ShellConfig,
  StorageConfig,
  WebsiteConfig,
} from '../../shared/types.js'
import { matchHost, normalizeAllowedHosts } from '../services/site-whitelist.js'

const TYPES: ResourceType[] = ['server', 'storage', 'database', 'website']

function str(v: unknown): string {
  return v === undefined || v === null ? '' : String(v).trim()
}

function portNum(v: unknown, fallback: number): number {
  const n = Number(v)
  if (!Number.isFinite(n) || n < 1 || n > 65535) return fallback
  return Math.floor(n)
}

function allowedSlots(type: ResourceType): SecretSlot[] {
  if (type === 'server') return ['desktop', 'shell', 'files']
  if (type === 'storage') return ['storage']
  if (type === 'database') return ['database']
  if (type === 'website') return ['website']
  return []
}

function parseDirectAddress(rawHost: unknown, rawPort: unknown): { host: string; port: number } {
  const hostInput = str(rawHost)
  if (!hostInput) throw badRequest('RustDesk 直连模式需要填写主机地址（IP 或域名）')
  const portInput = rawPort === undefined || rawPort === null || rawPort === '' ? DIRECT_ACCESS_PORT : Number(rawPort)
  if (!Number.isInteger(portInput) || portInput < 1 || portInput > 65535) throw badRequest('RustDesk 直连端口无效（1–65535）')
  try {
    return parseAddress(hostInput, portInput, 'RustDesk 直连地址')
  } catch (err: any) {
    throw badRequest(err?.message || 'RustDesk 直连地址格式无效')
  }
}

function normalizeRustDeskOverride(input: any): RustDeskOverride | undefined {
  if (!input || typeof input !== 'object') return undefined
  const out: RustDeskOverride = {}
  const id = str(input.id).replace(/\s+/g, '')
  if (id) out.id = id
  const directHostRaw = str(input.directHost)
  const modeRaw = str(input.mode)
  let mode: RustDeskMode | undefined
  if (modeRaw === 'direct' || (modeRaw !== 'self' && modeRaw !== 'public' && directHostRaw)) mode = 'direct'
  else if (modeRaw === 'self' || modeRaw === 'public') mode = modeRaw
  if (mode) out.mode = mode
  if (mode === 'direct') {
    if (directHostRaw) {
      const addr = parseDirectAddress(directHostRaw, input.directPort)
      out.directHost = addr.host
      out.directPort = addr.port
    } else if (input.directPort !== undefined && input.directPort !== null && input.directPort !== '') {
      const port = Number(input.directPort)
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw badRequest('RustDesk 直连端口无效（1–65535）')
      out.directPort = port
    }
  } else {
    const server = str(input.server)
    if (server) out.server = server
    const relay = str(input.relay)
    if (relay) out.relay = relay
    const publicKey = str(input.publicKey ?? input.key).replace(/\s+/g, '')
    if (publicKey) out.publicKey = publicKey
  }
  return Object.keys(out).length ? out : undefined
}

function validateAddressOrThrow(value: string, defaultPort: number, label: string): void {
  try {
    parseAddress(value, defaultPort, label)
  } catch (err: any) {
    throw badRequest(err?.message || `${label}格式无效`)
  }
}

function normalizeServer(input: any): ServerConfig {
  const raw = input || {}
  const cfg: ServerConfig = {}
  const os = str(raw.os)
  const address = str(raw.address)
  if (os) cfg.os = os
  if (address) cfg.address = address
  const macInput = str(raw.mac)
  if (macInput) {
    const mac = normalizeMac(macInput)
    if (!mac) throw badRequest('MAC 地址格式无效（例如 AA:BB:CC:DD:EE:FF）')
    cfg.mac = mac
  }

  if (raw.desktop !== undefined && raw.desktop !== null && raw.desktop !== false) {
    const dRaw = raw.desktop || {}
    if (dRaw.protocol && dRaw.protocol !== 'rustdesk') throw badRequest('图形会话仅支持 RustDesk')
    const r = dRaw.rustdesk || {}
    const id = str(r.id).replace(/\s+/g, '')
    const modeInput = str(r.mode)
    const directHostInput = str(r.directHost)
    let mode: RustDeskMode
    if (modeInput === 'direct') mode = 'direct'
    else if (modeInput === 'self') mode = 'self'
    else if (modeInput === 'public') mode = 'public'
    else if (directHostInput) mode = 'direct'
    else if (str(r.server)) mode = 'self'
    else mode = 'public'

    if (id && !/^[A-Za-z0-9._-]+$/.test(id)) throw badRequest('RustDesk ID 格式无效（仅允许数字、字母、点、下划线、短横线）')
    if (mode !== 'direct' && !id) throw badRequest('图形会话需要填写 RustDesk ID')

    if (mode === 'direct') {
      const addr = parseDirectAddress(directHostInput, r.directPort)
      cfg.desktop = {
        protocol: 'rustdesk',
        rustdesk: {
          ...(id ? { id } : {}),
          mode,
          directHost: addr.host,
          directPort: addr.port,
        },
      }
    } else {
      const server = str(r.server)
      const relay = str(r.relay)
      const publicKey = str(r.publicKey ?? r.key).replace(/\s+/g, '')
      if (mode === 'self') {
        if (!server) throw badRequest('自建 RustDesk 模式需要填写 hbbs 服务器地址（host 或 host:port）')
        validateAddressOrThrow(server, 21116, 'RustDesk 服务器地址')
      }
      if (relay) validateAddressOrThrow(relay, 21117, 'RustDesk 中继服务器地址')
      if (publicKey) {
        const b = Buffer.from(publicKey, 'base64')
        if (b.length !== 32) throw badRequest('RustDesk Public Key 应为 32 字节 Ed25519 公钥的 Base64 字符串')
      }
      cfg.desktop = {
        protocol: 'rustdesk',
        rustdesk: {
          id,
          mode,
          ...(mode === 'self' && server ? { server } : {}),
          ...(relay && mode === 'self' ? { relay } : {}),
          ...(publicKey ? { publicKey } : {}),
        },
      }
    }
  }

  if (raw.shell !== undefined && raw.shell !== null && raw.shell !== false) {
    const sRaw = raw.shell || {}
    const protocol = sRaw.protocol === 'rustdesk' ? 'rustdesk' : sRaw.protocol === 'ssh' || !sRaw.protocol ? 'ssh' : null
    if (!protocol) throw badRequest('命令行会话仅支持 SSH 或 RustDesk 终端')
    if (protocol === 'ssh') {
      const host = str(sRaw.host)
      const username = str(sRaw.username)
      if (!host) throw badRequest('SSH 会话需要填写主机地址')
      if (!username) throw badRequest('SSH 会话需要填写登录用户名')
      if (host.includes(' ') || /[^A-Za-z0-9._\-:\[\]]/.test(host)) throw badRequest('SSH 主机地址格式无效')
      const shell: ShellConfig = {
        protocol: 'ssh',
        host,
        port: portNum(sRaw.port, 22),
        username,
        authType: sRaw.authType === 'key' ? 'key' : 'password',
        term: str(sRaw.term) || 'xterm-256color',
      }
      cfg.shell = shell
    } else {
      const shell: ShellConfig = { protocol: 'rustdesk' }
      const ov = normalizeRustDeskOverride(sRaw.rustdesk)
      if (ov) shell.rustdesk = ov
      cfg.shell = shell
    }
  }

  if (raw.files !== undefined && raw.files !== null && raw.files !== false) {
    const fRaw = raw.files || {}
    const protocol = fRaw.protocol === 'rustdesk' ? 'rustdesk' : fRaw.protocol === 'sftp' || !fRaw.protocol ? 'sftp' : null
    if (!protocol) throw badRequest('文件管理仅支持 SFTP 或 RustDesk 文件传输')
    if (protocol === 'sftp') {
      const host = str(fRaw.host)
      const username = str(fRaw.username)
      if (!host) throw badRequest('SFTP 会话需要填写主机地址')
      if (!username) throw badRequest('SFTP 会话需要填写登录用户名')
      if (host.includes(' ') || /[^A-Za-z0-9._\-:\[\]]/.test(host)) throw badRequest('SFTP 主机地址格式无效')
      const files: FilesConfig = {
        protocol: 'sftp',
        host,
        port: portNum(fRaw.port, 22),
        username,
        rootPath: str(fRaw.rootPath) || '/',
        authType: fRaw.authType === 'key' ? 'key' : 'password',
      }
      cfg.files = files
    } else {
      const files: FilesConfig = { protocol: 'rustdesk' }
      const rootPath = str(fRaw.rootPath)
      if (rootPath) files.rootPath = rootPath.replace(/\\/g, '/')
      const ov = normalizeRustDeskOverride(fRaw.rustdesk)
      if (ov) files.rustdesk = ov
      cfg.files = files
    }
  }

  if (!cfg.desktop && !cfg.shell && !cfg.files) {
    throw badRequest('请至少启用一种会话方式（图形会话 / 命令行 / 文件管理）')
  }
  return cfg
}

function normalizeStorage(input: any): StorageConfig {
  const raw = input || {}
  const protocol = str(raw.protocol)
  if (protocol !== 's3' && protocol !== 'webdav') throw badRequest('请选择存储池协议（S3 / WebDAV）')
  const endpointInput = str(raw.endpoint)
  if (!endpointInput) throw badRequest('请填写存储池端点地址')
  let url: URL
  try {
    url = new URL(endpointInput)
  } catch {
    throw badRequest('存储池端点必须是合法的 URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw badRequest('存储池端点仅支持 http:// 或 https://')
  if (url.username || url.password) throw badRequest('存储池端点不要包含账号密码，请填写到凭据中')
  const out: StorageConfig = { protocol, endpoint: endpointInput.replace(/\/+$/, '') }
  if (protocol === 's3') {
    out.region = str(raw.region) || 'us-east-1'
    const bucket = str(raw.bucket)
    if (bucket) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,62}$/.test(bucket)) throw badRequest('Bucket 名称格式无效')
      out.bucket = bucket
    }
  } else {
    const basePath = str(raw.basePath).replace(/\\/g, '/')
    if (basePath && basePath.includes('..')) throw badRequest('WebDAV 根路径不能包含 ..')
    out.basePath = basePath ? '/' + basePath.replace(/^\/+|\/+$/g, '') : ''
    const username = str(raw.username)
    if (username) out.username = username.slice(0, 120)
  }
  return out
}

function normalizeDatabase(input: any): DatabaseConfig {
  const raw = input || {}
  if (str(raw.protocol) && str(raw.protocol) !== 'mysql') throw badRequest('数据库资源仅支持 MySQL 协议')
  const host = str(raw.host)
  const username = str(raw.username)
  if (!host) throw badRequest('请填写数据库主机地址')
  if (!username) throw badRequest('请填写数据库用户名')
  if (host.includes(' ') || /[^A-Za-z0-9._\-:\[\]]/.test(host)) throw badRequest('数据库主机地址格式无效')
  return {
    protocol: 'mysql',
    host,
    port: portNum(raw.port, 3306),
    username: username.slice(0, 120),
    ...(str(raw.database) ? { database: str(raw.database).slice(0, 120) } : {}),
    ssl: !!raw.ssl,
  }
}

function normalizeWebsite(input: any): WebsiteConfig {
  const raw = input || {}
  const urlInput = str(raw.url)
  if (!urlInput) throw badRequest('请填写网站入口地址')
  if (urlInput.startsWith('demo://')) {
    const slug = urlInput.slice('demo://'.length).replace(/^\/+|\/+$/g, '').toLowerCase()
    if (!/^[a-z0-9-]{1,40}$/.test(slug)) throw badRequest('演示站点标识无效')
    const { hosts, invalid } = normalizeAllowedHosts(raw.allowedHosts?.length ? raw.allowedHosts : [`${slug}.demo.local`])
    if (invalid.length) throw badRequest(`可用域格式无效：${invalid.slice(0, 3).join('、')}`)
    return { url: `demo://${slug}`, demoSlug: slug, allowedHosts: hosts }
  }
  let u: URL
  try {
    u = new URL(urlInput)
  } catch {
    throw badRequest('网站入口地址必须是合法的 URL')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw badRequest('网站入口地址仅支持 http:// 或 https://')
  if (u.username || u.password) throw badRequest('网站地址不要包含账号密码，请单独填写访问凭据')
  const { hosts, invalid } = normalizeAllowedHosts(raw.allowedHosts)
  if (invalid.length) throw badRequest(`可用域格式无效：${invalid.slice(0, 3).join('、')}`)
  if (!hosts.length) throw badRequest('请至少填写一个可用域（默认白名单，未列出的域名一律拒绝）', 'allowed_hosts_required')
  const host = u.hostname.toLowerCase()
  if (!matchHost(host, hosts)) throw badRequest(`入口域名 ${host} 必须在可用域白名单内（默认白名单）`, 'entry_host_not_allowed')
  return { url: urlInput.replace(/\/+$/, ''), allowedHosts: hosts }
}

function normalizeConfig(type: ResourceType, input: unknown): ResourceConfig {
  if (type === 'storage') return normalizeStorage(input)
  if (type === 'database') return normalizeDatabase(input)
  if (type === 'website') return normalizeWebsite(input)
  return normalizeServer(input)
}

export function extractSecrets(type: ResourceType, input: any): { slot: SecretSlot; kind: string; payload: Record<string, unknown> }[] {
  const secrets = input || {}
  const out: { slot: SecretSlot; kind: string; payload: Record<string, unknown> }[] = []
  for (const slot of allowedSlots(type)) {
    const s = secrets[slot]
    if (!s || typeof s !== 'object') continue
    if (slot === 'storage') {
      const accessKeyId = str(s.accessKeyId)
      const secretAccessKey = str(s.secretAccessKey)
      if (accessKeyId && secretAccessKey) {
        out.push({ slot, kind: 's3', payload: { accessKeyId, secretAccessKey, ...(str(s.sessionToken) ? { sessionToken: str(s.sessionToken) } : {}) } })
        continue
      }
      if (accessKeyId || secretAccessKey) throw badRequest('S3 Access Key ID 与 Secret Access Key 需同时填写')
      const username = str(s.username)
      const password = str(s.password ?? s.value)
      if (username && password) {
        out.push({ slot, kind: 'basic', payload: { username, password } })
      } else if (username || password) {
        throw badRequest('WebDAV Basic 认证需要同时填写用户名与密码')
      }
      continue
    }
    if (slot === 'website') {
      const username = str(s.username)
      const password = str(s.password ?? s.value)
      if (username && password) out.push({ slot, kind: 'basic', payload: { username, password } })
      else if (username || password) throw badRequest('网站 Basic 认证需要同时填写用户名与密码')
      continue
    }
    const value = str(s.value ?? s.password ?? s.privateKey)
    if (!value) continue
    if (slot === 'database') {
      out.push({ slot, kind: 'password', payload: { password: value } })
      continue
    }
    if (slot !== 'desktop' && (s.kind === 'key' || value.includes('PRIVATE KEY'))) {
      out.push({ slot, kind: 'key', payload: { privateKey: value, passphrase: str(s.passphrase) } })
    } else if (s.kind === 'key') {
      throw badRequest('图形会话只能托管 RustDesk 访问密码')
    } else {
      out.push({ slot, kind: 'password', payload: { password: value } })
    }
  }
  return out
}

function requireDatabaseSecret(type: ResourceType, rowId: string | null, newSecrets: { slot: string; kind: string }[]): void {
  if (type !== 'database') return
  if (newSecrets.some((s) => s.slot === 'database')) return
  if (rowId) {
    const existing = get<{ kind: string }>("SELECT kind FROM vault_secrets WHERE resource_id = ? AND slot = 'database'", rowId)
    if (existing) return
  }
  throw badRequest('MySQL 数据库需要填写密码')
}

function requireStorageSecret(type: ResourceType, config: ResourceConfig, rowId: string | null, newSecrets: { slot: string; kind: string }[]): void {
  if (type !== 'storage' || (config as StorageConfig).protocol !== 's3') return
  if (newSecrets.some((s) => s.slot === 'storage' && s.kind === 's3')) return
  if (rowId) {
    const existing = get<{ kind: string }>("SELECT kind FROM vault_secrets WHERE resource_id = ? AND slot = 'storage'", rowId)
    if (existing?.kind === 's3') return
  }
  throw badRequest('S3 存储池需要填写 Access Key ID 与 Secret Access Key')
}

function auditDTO(row: any): AuditDTO {
  return {
    id: row.id,
    actorId: row.actor_id,
    actorName: row.actor_name,
    action: row.action,
    category: row.category,
    targetType: row.target_type,
    targetId: row.target_id,
    targetName: row.target_name,
    detail: row.detail,
    status: row.status,
    ip: row.ip,
    createdAt: row.created_at,
  }
}

async function tcpProbe(host: string, port: number, timeoutMs = 3500): Promise<number> {
  const start = Date.now()
  await new Promise<void>((resolve, reject) => {
    const socket = net.connect({ host, port })
    let done = false
    const finish = (err?: Error) => {
      if (done) return
      done = true
      socket.destroy()
      err ? reject(err) : resolve()
    }
    socket.setTimeout(timeoutMs, () => finish(new Error('连接超时')))
    socket.once('connect', () => finish())
    socket.once('error', (e) => finish(e))
  })
  return Date.now() - start
}

async function probeStorage(config: StorageConfig, startedAt: number): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  try {
    const res = await fetch(config.endpoint, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
      headers: { 'User-Agent': 'Jump-Healthcheck/1.0' },
    })
    const latency = Date.now() - startedAt
    const ok = res.status < 500 || res.status === 401 || res.status === 403
    return {
      ok,
      latencyMs: latency,
      message: ok
        ? `${config.protocol === 's3' ? 'S3' : 'WebDAV'} 端点可达（HTTP ${res.status}）`
        : `${config.protocol === 's3' ? 'S3' : 'WebDAV'} 端点返回 HTTP ${res.status}`,
    }
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - startedAt, message: safeError(err) }
  }
}

async function probeResource(type: ResourceType, config: ResourceConfig): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const start = Date.now()
  try {
    if (type === 'storage') return await probeStorage(config as StorageConfig, start)
    if (type === 'database') {
      const d = config as DatabaseConfig
      const latency = await tcpProbe(d.host, d.port || 3306)
      return { ok: true, latencyMs: latency, message: `已连通 MySQL 端点 ${d.host}:${d.port || 3306}` }
    }
    if (type === 'website') {
      const w = config as WebsiteConfig
      if (w.url.startsWith('demo://')) return { ok: true, latencyMs: Math.max(1, Date.now() - start), message: '演示内网站点可用' }
      const res = await fetch(w.url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'Jump-Healthcheck/1.0' } })
      return { ok: res.status < 500, latencyMs: Date.now() - start, message: res.status < 500 ? `站点可达（HTTP ${res.status}）` : `站点返回 HTTP ${res.status}` }
    }
    const c = normalizeServerConfig(config)
    const rdChannels: ('desktop' | 'shell' | 'files')[] = []
    if (c.desktop) rdChannels.push('desktop')
    if (c.shell?.protocol === 'rustdesk') rdChannels.push('shell')
    if (c.files?.protocol === 'rustdesk') rdChannels.push('files')
    if (rdChannels.length) {
      const ep = resolveRustDeskEndpoint(c, rdChannels[0])
      const latency = await tcpProbe(ep.serverHost, ep.serverPort)
      if (ep.mode === 'direct') {
        return {
          ok: true,
          latencyMs: latency,
          message: `RustDesk 直连主机 ${ep.directHost}:${ep.directPort} 可达（${latency}ms）· 明文 TCP 直连，不经过 rendezvous / 中继`,
        }
      }
      return {
        ok: true,
        latencyMs: latency,
        message: `RustDesk ${ep.mode === 'public' ? '公共' : '自建'} rendezvous 服务可达（${latency}ms）· 目标主机是否在线以实际会话为准`,
      }
    }
    if (c.shell?.protocol === 'ssh' && c.shell.host) {
      const latency = await tcpProbe(c.shell.host, c.shell.port || 22)
      return { ok: true, latencyMs: latency, message: `已连通 SSH 端点（${latency}ms）` }
    }
    if (c.files?.protocol === 'sftp' && c.files.host) {
      const latency = await tcpProbe(c.files.host, c.files.port || 22)
      return { ok: true, latencyMs: latency, message: `已连通 SFTP 端点（${latency}ms）` }
    }
    return { ok: false, latencyMs: Date.now() - start, message: '资源配置不完整，无法探测' }
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - start, message: safeError(err) }
  }
}

export async function resourcesRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/resources', async (req, reply) => {
    try {
      const user = requireUser(req)
      const rows = all<any>('SELECT * FROM resources ORDER BY created_at DESC')
      return reply.send({ resources: rows.map((r) => toResourceDTO(r, user)) })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.get('/api/resources/:id', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const row = getResourceRow(id)
      const dto = toResourceDTO(row, user)
      let activity: AuditDTO[] = []
      if (user.role === 'admin') {
        activity = all<any>("SELECT * FROM audit_logs WHERE target_id = ? OR (category = 'session' AND detail LIKE ?) ORDER BY created_at DESC LIMIT 10", id, `%${row.name}%`).map(auditDTO)
      } else {
        activity = all<any>('SELECT * FROM audit_logs WHERE actor_id = ? AND target_id = ? ORDER BY created_at DESC LIMIT 8', user.id, id).map(auditDTO)
      }
      return reply.send({ resource: dto, activity })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/resources', async (req, reply) => {
    try {
      const admin = requireAdmin(req)
      const body = (req.body || {}) as any
      const type = body.type as ResourceType
      if (!TYPES.includes(type)) throw badRequest('无效的资源类型')
      const name = str(body.name)
      if (!name) throw badRequest('请填写资源名称')
      if (name.length > 60) throw badRequest('资源名称不能超过 60 个字符')
      if (get('SELECT id FROM resources WHERE name = ?', name)) throw badRequest('已存在同名资源，请更换名称')
      const config = normalizeConfig(type, body.config)
      const secrets = extractSecrets(type, body.secrets)
      requireStorageSecret(type, config, null, secrets)
      requireDatabaseSecret(type, null, secrets)
      const id = randomId('res', 6)
      const now = nowIso()
      tx(() => {
        run(
          `INSERT INTO resources (id, type, name, description, tags, status, is_demo, config, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'unknown', 0, ?, ?, ?, ?)`,
          id,
          type,
          name,
          str(body.description).slice(0, 200),
          JSON.stringify(normalizeTags(body.tags)),
          JSON.stringify(config),
          admin.id,
          now,
          now,
        )
        for (const s of secrets) {
          run('INSERT INTO vault_secrets (resource_id, slot, kind, ciphertext, updated_at) VALUES (?, ?, ?, ?, ?)', id, s.slot, s.kind, encryptSecret(JSON.stringify(s.payload)), now)
        }
      })
      const row = getResourceRow(id)
      const createdDetail =
        type === 'storage'
          ? `新增存储池（${(config as StorageConfig).protocol === 's3' ? 'S3' : 'WebDAV'}）`
          : type === 'database'
            ? '新增数据库（MySQL）'
            : type === 'website'
              ? `新增网站资源（${(config as WebsiteConfig).url.startsWith('demo://') ? '演示站点' : (config as WebsiteConfig).allowedHosts.length + ' 个可用域'}）`
              : `新增服务器资源（${[(config as ServerConfig).desktop ? '图形' : '', (config as ServerConfig).shell ? '命令行' : '', (config as ServerConfig).files ? '文件' : ''].filter(Boolean).join(' / ')}）`
      audit(req, { action: 'resource.created', category: 'resource', targetType: 'resource', targetId: id, targetName: name, detail: createdDetail })
      if (secrets.length) audit(req, { action: 'vault.secret.created', category: 'vault', targetType: 'resource', targetId: id, targetName: name, detail: `已加密托管 ${secrets.map((s) => s.slot).join(', ')} 凭据` })
      return reply.send({ resource: toResourceDTO(row, admin) })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.patch('/api/resources/:id', async (req, reply) => {
    try {
      const admin = requireAdmin(req)
      const { id } = req.params as { id: string }
      const row = getResourceRow(id)
      const body = (req.body || {}) as any
      const name = body.name !== undefined ? str(body.name) : row.name
      if (!name) throw badRequest('资源名称不能为空')
      if (name !== row.name && get('SELECT id FROM resources WHERE name = ? AND id != ?', name, id)) throw badRequest('已存在同名资源')
      const existingConfig = parseResourceConfig(row)
      const config = body.config !== undefined ? normalizeConfig(row.type, body.config) : existingConfig
      const secrets = extractSecrets(row.type, body.secrets)
      requireStorageSecret(row.type, config, id, secrets)
      requireDatabaseSecret(row.type, id, secrets)
      const now = nowIso()
      tx(() => {
        run(
          'UPDATE resources SET name = ?, description = ?, tags = ?, config = ?, updated_at = ? WHERE id = ?',
          name,
          body.description !== undefined ? str(body.description).slice(0, 200) : row.description,
          body.tags !== undefined ? JSON.stringify(normalizeTags(body.tags)) : row.tags,
          JSON.stringify(config),
          now,
          id,
        )
        for (const s of secrets) {
          run(
            `INSERT INTO vault_secrets (resource_id, slot, kind, ciphertext, updated_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(resource_id, slot) DO UPDATE SET kind = excluded.kind, ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
            id,
            s.slot,
            s.kind,
            encryptSecret(JSON.stringify(s.payload)),
            now,
          )
        }
      })
      if (secrets.length) audit(req, { action: 'vault.secret.updated', category: 'vault', targetType: 'resource', targetId: id, targetName: name, detail: `轮换凭据：${secrets.map((s) => s.slot).join(', ')}（已重新加密）` })
      audit(req, { action: 'resource.updated', category: 'resource', targetType: 'resource', targetId: id, targetName: name, detail: '更新资源配置' })
      return reply.send({ resource: toResourceDTO(getResourceRow(id), admin) })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.delete('/api/resources/:id', async (req, reply) => {
    try {
      const admin = requireAdmin(req)
      const { id } = req.params as { id: string }
      const row = getResourceRow(id)
      const now = nowIso()
      tx(() => {
        run("UPDATE active_sessions SET status = 'ended', ended_at = ? WHERE resource_id = ? AND status = 'active'", now, id)
        run('DELETE FROM demo_fs WHERE resource_id = ?', id)
        run('DELETE FROM site_cookies WHERE resource_id = ?', id)
        run('DELETE FROM site_storage WHERE resource_id = ?', id)
        run('DELETE FROM resources WHERE id = ?', id)
      })
      audit(req, { action: 'resource.deleted', category: 'resource', targetType: 'resource', targetId: id, targetName: row.name, detail: '删除资源，同时清除托管凭据、访问授权与会话记录' })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/resources/:id/test', async (req, reply) => {
    try {
      requireAdmin(req)
      const { id } = req.params as { id: string }
      const row = getResourceRow(id)
      const config = parseResourceConfig(row)
      const now = nowIso()
      let result: { ok: boolean; latencyMs: number; message: string }
      if (row.is_demo && DEMO_MODE) {
        result = { ok: true, latencyMs: 9 + Math.floor(Math.random() * 18), message: '演示资源 · 健康检查通过' }
      } else {
        result = await probeResource(row.type, config)
      }
      const status = row.status === 'maintenance' ? 'maintenance' : result.ok ? 'online' : 'offline'
      run('UPDATE resources SET status = ?, last_checked_at = ?, last_error = ?, updated_at = ? WHERE id = ?', status, now, result.ok ? null : result.message, now, id)
      audit(req, { action: 'resource.tested', category: 'resource', targetType: 'resource', targetId: id, targetName: row.name, detail: `${result.ok ? '连通性检测通过' : '连通性检测失败'} · ${result.latencyMs}ms · ${result.message}`, status: result.ok ? 'success' : 'failed' })
      return reply.send({ status, latencyMs: result.latencyMs, message: result.message, checkedAt: now })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/resources/:id/wol', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const row = getResourceRow(id)
      if (getEffectiveAccess(user, row).channels.length === 0) throw forbidden('没有访问该资源的权限', 'channel_forbidden')
      const cfg = parseResourceConfig(row) as ServerConfig
      if (row.type !== 'server' || !cfg.mac) throw badRequest('该资源尚未配置 MAC 地址', 'mac_missing')
      try {
        await sendWakeOnLan(cfg.mac)
      } catch (err) {
        console.error(`[jump] WOL send failed for ${row.id}:`, err)
        audit(req, {
          action: 'resource.wol',
          category: 'resource',
          targetType: 'resource',
          targetId: row.id,
          targetName: row.name,
          detail: '发送 WOL 唤醒魔术包失败',
          status: 'failed',
        })
        throw new ApiError(502, 'WOL 唤醒包发送失败，请检查后端广播网络配置', 'wol_send_failed')
      }
      audit(req, { action: 'resource.wol', category: 'resource', targetType: 'resource', targetId: row.id, targetName: row.name, detail: '发送 WOL 唤醒魔术包' })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // Member-safe summary for the command palette / quick connect lists.
  app.get('/api/resources/:id/sessions', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const row = getResourceRow(id)
      const access = getEffectiveAccess(user, row)
      if (access.channels.length === 0) throw forbidden()
      return reply.send({ sessions: describeSessions(row, user.role !== 'admin'), access, config: user.role === 'admin' ? parseResourceConfig(row) : null })
    } catch (err) {
      return replyError(reply, err)
    }
  })
}
