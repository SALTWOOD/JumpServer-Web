import {
  CHANNELS_BY_TYPE,
  type Channel,
  type DatabaseConfig,
  type ResourceAccessInfo,
  type ResourceConfig,
  type ResourceDTO,
  type ResourceType,
  type SecretSlotDTO,
  type ServerConfig,
  type SessionDescriptor,
  type StorageConfig,
  type WebsiteConfig,
  type SessionUser,
} from '../../shared/types.js'
import { all, get, parseJson } from './db.js'
import { notFound } from './http.js'
import { normalizeServerConfig } from '../services/rustdesk/config.js'

export interface ResourceRow {
  id: string
  type: ResourceType
  name: string
  description: string
  tags: string
  status: 'online' | 'offline' | 'maintenance' | 'unknown'
  is_demo: number
  config: string
  created_by: string | null
  created_at: string
  updated_at: string
  last_checked_at: string | null
  last_error: string | null
}

export function getResourceRow(id: string): ResourceRow {
  const row = get<ResourceRow>('SELECT * FROM resources WHERE id = ?', id)
  if (!row) throw notFound('资源不存在或已被删除')
  return row
}

/** 解析并规范化存储的配置。 */
export function parseResourceConfig(row: ResourceRow): ResourceConfig {
  const raw = parseJson<Record<string, unknown>>(row.config, {})
  if (row.type === 'server') return normalizeServerConfig(raw)
  return raw as unknown as ResourceConfig
}

export function listSecretSlots(resourceId: string): SecretSlotDTO[] {
  return all<{ slot: string; kind: string; updated_at: string }>(
    'SELECT slot, kind, updated_at FROM vault_secrets WHERE resource_id = ? ORDER BY slot',
    resourceId,
  ).map((r) => ({ slot: r.slot as SecretSlotDTO['slot'], configured: true, kind: r.kind, updatedAt: r.updated_at }))
}

function rustDeskSummary(cfg: ServerConfig, channel: 'shell' | 'files', kind: 'terminal' | 'transfer'): string {
  const own = cfg[channel]?.rustdesk
  const base = cfg.desktop?.rustdesk
  const label = kind === 'terminal' ? 'RustDesk 终端' : 'RustDesk 文件传输'
  const mode = own?.mode || base?.mode || (own?.directHost || base?.directHost ? 'direct' : 'public')
  if (mode === 'direct') {
    const host = own?.directHost || base?.directHost || ''
    const port = own?.directPort || base?.directPort || 21118
    return `${label} · 直连 ${host}:${port}`
  }
  const id = own?.id?.trim() || base?.id || ''
  return `${label} · ${id || '未配置 ID'}`
}

export function describeSessions(row: ResourceRow, redact = false): SessionDescriptor[] {
  const cfg = parseResourceConfig(row) as ServerConfig
  const out: SessionDescriptor[] = []

  if (row.type === 'database') {
    const db = cfg as unknown as DatabaseConfig
    return [
      {
        channel: 'sql',
        protocol: 'mysql',
        protocolLabel: 'MySQL',
        title: 'SQL 控制台',
        summary: redact ? 'MySQL 数据库' : `${db.username}@${db.host}:${db.port || 3306}${db.database ? `/${db.database}` : ''}`,
        detail: redact ? '经后端代理' : `可视化编辑与 SQL 命令行${db.ssl ? ' · SSL' : ''}`,
      },
    ]
  }

  if (row.type === 'website') {
    const w = cfg as unknown as WebsiteConfig
    const isDemo = w.url?.startsWith('demo://')
    return [
      {
        channel: 'web',
        protocol: 'http-proxy',
        protocolLabel: '网站代理',
        title: '网站会话',
        summary: redact ? '内网站点代理' : isDemo ? `演示站点 · ${w.demoSlug || w.url.replace('demo://', '')}` : w.url || '未配置地址',
        detail: redact ? '经后端代理' : `${w.allowedHosts?.length || 0} 个可用域 · Cookie / LocalStorage 托管在后端`,
      },
    ]
  }

  if (row.type === 'storage') {
    const st = cfg as unknown as StorageConfig
    const isS3 = st.protocol === 's3'
    return [
      {
        channel: 'files',
        protocol: st.protocol,
        protocolLabel: isS3 ? 'S3' : 'WebDAV',
        title: '文件管理',
        summary: redact ? (isS3 ? 'S3 存储池' : 'WebDAV 存储池') : st.endpoint || '未配置端点',
        detail: redact
          ? '经后端代理'
          : isS3
            ? `对象存储${st.bucket ? ` · 默认桶 ${st.bucket}` : ' · 多桶模式'}`
            : `WebDAV${st.basePath ? ` · 根路径 ${st.basePath}` : ''}`,
      },
    ]
  }

  if (cfg.desktop?.protocol === 'rustdesk') {
    const rd = cfg.desktop.rustdesk
    const direct = rd?.mode === 'direct'
    out.push({
      channel: 'desktop',
      protocol: 'rustdesk',
      protocolLabel: 'RustDesk',
      title: '图形会话',
      summary: redact
        ? 'RustDesk 图形会话'
        : direct
          ? `RustDesk 直连 ${rd?.directHost || ''}:${rd?.directPort || 21118}`
          : `RustDesk ${rd?.id || '未配置 ID'}`,
      detail: redact
        ? '经后端桥接'
        : direct
          ? '明文 TCP 直连'
          : `${rd?.mode === 'self' ? '自建' : '官方公共'}${rd?.server && rd.mode === 'self' ? ` · ${rd.server}` : ''} · 后端桥接`,
    })
  }

  const s = cfg.shell
  if (s) {
    if (s.protocol === 'ssh') {
      out.push({
        channel: 'shell',
        protocol: 'ssh',
        protocolLabel: 'SSH',
        title: '命令行会话',
        summary: redact ? 'SSH 终端' : `${s.username || 'user'}@${s.host || cfg.address || '未配置'}:${s.port || 22}`,
        detail: s.authType === 'key' ? '公钥认证' : '密码认证',
      })
    } else {
      out.push({
        channel: 'shell',
        protocol: 'rustdesk',
        protocolLabel: 'RustDesk 终端',
        title: '命令行会话',
        summary: redact ? 'RustDesk 终端' : rustDeskSummary(cfg, 'shell', 'terminal'),
        detail: redact
          ? '经后端转译'
          : s.rustdesk && Object.keys(s.rustdesk).length
            ? '自定义连接'
            : '复用图形会话配置',
      })
    }
  }

  const f = cfg.files
  if (f) {
    if (f.protocol === 'sftp') {
      out.push({
        channel: 'files',
        protocol: 'sftp',
        protocolLabel: 'SFTP',
        title: '文件管理',
        summary: redact ? 'SFTP 文件' : `${f.username || 'user'}@${f.host || cfg.address || '未配置'}:${f.port || 22}`,
        detail: redact ? '经后端代理' : `根目录 ${f.rootPath || '/'}`,
      })
    } else {
      out.push({
        channel: 'files',
        protocol: 'rustdesk',
        protocolLabel: 'RustDesk 文件',
        title: '文件管理',
        summary: redact ? 'RustDesk 文件传输' : rustDeskSummary(cfg, 'files', 'transfer'),
        detail: redact
          ? '经后端转译'
          : f.rustdesk && Object.keys(f.rustdesk).length
            ? '自定义连接'
            : '复用图形会话配置',
      })
    }
  }
  return out
}

export function getEffectiveAccess(user: SessionUser, resource: Pick<ResourceRow, 'id' | 'type'>): ResourceAccessInfo {
  const allChannels = CHANNELS_BY_TYPE[resource.type] || CHANNELS_BY_TYPE.server
  if (user.role === 'admin') {
    return { channels: [...allChannels], via: [{ type: 'admin', name: '管理员' }] }
  }
  const via: ResourceAccessInfo['via'] = []
  const channelSet = new Set<Channel>()
  const direct = all<{ channels: string }>(
    "SELECT channels FROM grants WHERE resource_id = ? AND subject_type = 'user' AND subject_id = ?",
    resource.id,
    user.id,
  )
  for (const g of direct) {
    const ch = parseJson<Channel[]>(g.channels, [])
    ch.forEach((c) => channelSet.add(c))
    via.push({ type: 'direct', name: '直接授权' })
  }
  const groupGrants = all<{ channels: string; name: string }>(
    `SELECT g.channels AS channels, gr.name AS name
     FROM grants g
     JOIN group_members gm ON gm.group_id = g.subject_id AND g.subject_type = 'group'
     JOIN groups gr ON gr.id = gm.group_id
     WHERE g.resource_id = ? AND gm.user_id = ?`,
    resource.id,
    user.id,
  )
  for (const g of groupGrants) {
    const ch = parseJson<Channel[]>(g.channels, [])
    ch.forEach((c) => channelSet.add(c))
    via.push({ type: 'group', name: g.name })
  }
  const channels = allChannels.filter((c) => channelSet.has(c))
  return { channels, via }
}

export function toResourceDTO(row: ResourceRow, user: SessionUser): ResourceDTO {
  const isAdmin = user.role === 'admin'
  const access = getEffectiveAccess(user, row)
  const cfg = parseResourceConfig(row)
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    description: row.description,
    tags: parseJson<string[]>(row.tags, []),
    status: row.status,
    isDemo: !!row.is_demo,
    config: isAdmin ? cfg : null,
    wolEnabled: row.type === 'server' && !!(cfg as ServerConfig).mac,
    sessions: describeSessions(row, !isAdmin),
    secretSlots: isAdmin ? listSecretSlots(row.id) : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastCheckedAt: row.last_checked_at,
    lastError: isAdmin ? row.last_error : null,
    access,
  }
}

export function userCanAccessChannel(user: SessionUser, row: ResourceRow, channel: Channel): boolean {
  return getEffectiveAccess(user, row).channels.includes(channel)
}

export function normalizeTags(input: unknown): string[] {
  if (Array.isArray(input)) {
    return [...new Set(input.map((t) => String(t).trim()).filter(Boolean))].slice(0, 8)
  }
  if (typeof input === 'string') {
    return [...new Set(input.split(/[,，]/).map((t) => t.trim()).filter(Boolean))].slice(0, 8)
  }
  return []
}

export function listAllResourceRows(): ResourceRow[] {
  return all<ResourceRow>('SELECT * FROM resources ORDER BY created_at DESC')
}
