export type ResourceType = 'server' | 'storage' | 'database' | 'website'
export type ResourceStatus = 'online' | 'offline' | 'maintenance' | 'unknown'
export type Channel = 'desktop' | 'shell' | 'files' | 'sql' | 'web'
export type UserRole = 'admin' | 'member'
export type UserStatus = 'active' | 'disabled'
export type AuditCategory = 'auth' | 'resource' | 'access' | 'session' | 'vault' | 'system'
export type AuditStatus = 'success' | 'failed' | 'denied'

export const CHANNELS_BY_TYPE: Record<ResourceType, Channel[]> = {
  server: ['desktop', 'shell', 'files'],
  storage: ['files'],
  database: ['sql'],
  website: ['web'],
}

export const RESOURCE_TYPE_LABEL: Record<ResourceType, string> = {
  server: '服务器',
  storage: '存储池',
  database: '数据库',
  website: '网站',
}

export const CHANNEL_LABEL: Record<Channel, string> = {
  desktop: '图形会话',
  shell: '命令行',
  files: '文件管理',
  sql: 'SQL 控制台',
  web: '网站会话',
}

export const CHANNEL_DESCRIPTION: Record<Channel, string> = {
  desktop: 'RustDesk 远程桌面',
  shell: 'SSH 或 RustDesk 终端',
  files: 'SFTP 或 RustDesk 文件传输',
  sql: '可视化编辑数据表与 SQL 命令行',
  web: '经 Jump 后端访问内网站点，Cookie 与 LocalStorage 留在服务端',
}

/** 官方公共服务器 / 自建 hbbs / 明文直连。 */
export type RustDeskMode = 'public' | 'self' | 'direct'

export const RUSTDESK_DIRECT_PORT = 21118

/** 仅后端使用，不返回给普通成员。 */
export interface RustDeskEndpoint {
  id?: string
  mode?: RustDeskMode
  server?: string
  relay?: string
  publicKey?: string
  directHost?: string
  directPort?: number
}

/** 终端 / 文件通道可选覆盖；留空字段复用图形会话配置。 */
export interface RustDeskOverride {
  id?: string
  mode?: RustDeskMode
  server?: string
  relay?: string
  publicKey?: string
  directHost?: string
  directPort?: number
}

export interface DesktopConfig {
  protocol: 'rustdesk'
  rustdesk: RustDeskEndpoint
}

export interface ShellConfig {
  protocol: 'ssh' | 'rustdesk'
  host?: string
  port?: number
  username?: string
  authType?: 'password' | 'key'
  term?: string
  rustdesk?: RustDeskOverride
}

export interface FilesConfig {
  protocol: 'sftp' | 'rustdesk'
  host?: string
  port?: number
  username?: string
  rootPath?: string
  authType?: 'password' | 'key'
  rustdesk?: RustDeskOverride
}

/** 三个通道均可选，至少启用一个。 */
export interface ServerConfig {
  os?: string
  address?: string
  /** 主机网卡 MAC 地址，用于远程 WOL 唤醒。 */
  mac?: string
  desktop?: DesktopConfig
  shell?: ShellConfig
  files?: FilesConfig
}

/** 存储池：S3 与 WebDAV 二选一。 */
export interface StorageConfig {
  protocol: 's3' | 'webdav'
  endpoint: string
  /** S3 区域，默认 us-east-1。 */
  region?: string
  /** S3 默认/唯一 Bucket；留空为多桶模式。 */
  bucket?: string
  /** WebDAV 根路径前缀。 */
  basePath?: string
  /** WebDAV 登录用户名（密码存保险库）。 */
  username?: string
}

/** 数据库：MySQL 协议。 */
export interface DatabaseConfig {
  protocol: 'mysql'
  host: string
  port: number
  username: string
  database?: string
  ssl?: boolean
}

/** 网站：经 Jump 后端代理访问，仅允许白名单内的目标域名。 */
export interface WebsiteConfig {
  /** 入口 URL（http/https）；演示种子使用 demo://<slug>。 */
  url: string
  /** 可用域白名单：精确主机名或 *.suffix 通配，默认拒绝未列出的主机。 */
  allowedHosts: string[]
  /** 内置演示站点标识。 */
  demoSlug?: string
}

export type ResourceConfig = ServerConfig | StorageConfig | DatabaseConfig | WebsiteConfig

export type SecretSlot = 'desktop' | 'shell' | 'files' | 'storage' | 'database' | 'website'

export interface SecretInput {
  slot: SecretSlot
  kind?: 'password' | 'key' | 's3' | 'basic'
  value?: string
  password?: string
  privateKey?: string
  passphrase?: string
  accessKeyId?: string
  secretAccessKey?: string
  sessionToken?: string
  username?: string
}

export type SecretsPayload = Partial<Record<SecretSlot, SecretInput>>

export interface SecretSlotDTO {
  slot: SecretSlot
  configured: boolean
  kind?: string
  updatedAt?: string
}

export interface SessionDescriptor {
  channel: Channel
  protocol: string
  protocolLabel: string
  title: string
  summary: string
  detail?: string
}

export interface ResourceAccessInfo {
  channels: Channel[]
  via: { type: 'direct' | 'group' | 'admin'; name: string }[]
}

export interface ResourceDTO {
  id: string
  type: ResourceType
  name: string
  description: string
  tags: string[]
  status: ResourceStatus
  isDemo: boolean
  config: ResourceConfig | null
  /** 是否已配置 MAC 地址、可进行 WOL 唤醒。 */
  wolEnabled: boolean
  sessions: SessionDescriptor[]
  secretSlots: SecretSlotDTO[]
  createdAt: string
  updatedAt: string
  lastCheckedAt?: string | null
  lastError?: string | null
  access: ResourceAccessInfo
}

export interface ResourceSummary {
  id: string
  name: string
  type: ResourceType
  status: ResourceStatus
  tags: string[]
  protocol: string
  isDemo: boolean
  channels: Channel[]
}

export interface ResourceFormValues {
  type: ResourceType
  name: string
  description: string
  tags: string[]
  config: ResourceConfig
  secrets?: SecretsPayload
}

export interface GroupChip {
  id: string
  name: string
  color: string
}

export interface UserDTO {
  id: string
  name: string
  email: string
  title: string
  role: UserRole
  status: UserStatus
  isDemo: boolean
  createdAt: string
  lastLoginAt?: string | null
  groups: GroupChip[]
  passkeyCount: number
  directGrantCount: number
}

export interface SessionUser {
  id: string
  name: string
  email: string
  title: string
  role: UserRole
  isDemo: boolean
  hasPasskey: boolean
}

export interface GroupDTO {
  id: string
  name: string
  description: string
  color: string
  memberCount: number
  grantCount: number
  members: { id: string; name: string; email: string; title: string }[]
  createdAt: string
}

export interface PasskeyDTO {
  id: string
  name: string
  deviceType: string
  backedUp: boolean
  transports: string[]
  createdAt: string
  lastUsedAt?: string | null
}

export interface InviteDTO {
  id: string
  token: string
  email: string
  name: string
  role: UserRole
  groupIds: string[]
  expiresAt: string
  usedAt?: string | null
  createdByName: string
  createdAt: string
  status: 'pending' | 'accepted' | 'expired'
}

export interface GrantDTO {
  id: string
  resourceId: string
  resourceName: string
  resourceType: ResourceType
  subjectType: 'user' | 'group'
  subjectId: string
  subjectName: string
  subjectMeta: string
  channels: Channel[]
  createdAt: string
  createdByName: string
}

export interface AuditDTO {
  id: string
  actorId?: string | null
  actorName: string
  action: string
  category: AuditCategory
  targetType: string
  targetId?: string | null
  targetName: string
  detail: string
  status: AuditStatus
  ip: string
  createdAt: string
}

export interface SessionDTO {
  id: string
  userId: string
  userName: string
  resourceId: string
  resourceName: string
  resourceType: ResourceType
  channel: Channel
  protocol: string
  status: 'active' | 'ended'
  startedAt: string
  endedAt?: string | null
  durationSeconds?: number | null
  demo: boolean
  clientIp?: string
  metadata?: Record<string, unknown>
}

export interface DashboardData {
  greetingName: string
  workspaceName: string
  resources: {
    total: number
    online: number
    maintenance: number
    offline: number
    unknown: number
    accessible: number
    byType: Record<ResourceType, number>
  }
  sessions: {
    active: number
    last7Days: number
    avgDurationSeconds: number
    byChannel: Record<string, number>
    trend: { date: string; label: string; desktop: number; terminal: number; data: number }[]
  }
  members: { total: number; admins: number; groups: number; passkeys: number }
  recentAudit: AuditDTO[]
  activeSessions: SessionDTO[]
  recentResources: ResourceDTO[]
}

export interface ResourceFileEntry {
  name: string
  path: string
  type: 'dir' | 'file'
  size: number
  modifiedAt?: string | null
  permissions?: string
  etag?: string
  storageClass?: string
}

export interface FileListing {
  path: string
  entries: ResourceFileEntry[]
  buckets?: { name: string; createdAt?: string }[]
  protocol: string
  demo: boolean
}

export interface DatabaseColumn {
  name: string
  type: string
  nullable: boolean
  key?: string
  defaultValue?: string | null
  extra?: string
}

export interface DatabaseTable {
  name: string
  columns: DatabaseColumn[]
  rowEstimate?: number
}

export interface DatabaseSchema {
  database: string
  tables: DatabaseTable[]
  databases?: string[]
}

export interface QueryResult {
  columns: string[]
  rows: (string | number | null)[][]
  rowCount: number
  affectedRows?: number
  insertId?: number | null
  durationMs: number
  command: string
  message?: string
}

/** 可视化编辑：分页查询到的数据表内容。 */
export interface TableRows {
  database: string
  table: string
  columns: DatabaseColumn[]
  primaryKey: string[]
  rows: (string | number | null)[][]
  total: number
  limit: number
  offset: number
}

export interface RowMutationResult {
  affectedRows: number
  insertId?: number | null
  message?: string
}

export interface SiteCookieInfo {
  name: string
  domain: string
  path: string
  expiresAt?: string | null
  httpOnly: boolean
  secure: boolean
  size: number
  updatedAt: string
  valuePreview?: string
}

export interface SiteStorageInfo {
  key: string
  value: string
  updatedAt: string
}

export interface SiteSessionDTO {
  resourceId: string
  url: string
  allowedHosts: string[]
  cookies: SiteCookieInfo[]
  storage: SiteStorageInfo[]
}

export interface ApiErrorShape {
  error: string
  code?: string
  message?: string
}

/** 演示资源启动信息。 */
export interface DesktopLaunchResult {
  sessionId: string
  mode: 'demo'
  resourceName: string
  protocol: 'rustdesk'
  protocolLabel: string
  demoProfile?: 'ubuntu' | 'windows' | 'design'
}

/** 浏览器渲染所需的远端信息，不含后端连接信息。 */
export interface RustDeskPeerDisplay {
  x: number
  y: number
  width: number
  height: number
  name?: string
  scale?: number
  online?: boolean
}

export interface RustDeskPeerInfo {
  hostname: string
  username?: string
  platform?: string
  version?: string
  currentDisplay?: number
  displays: RustDeskPeerDisplay[]
}
