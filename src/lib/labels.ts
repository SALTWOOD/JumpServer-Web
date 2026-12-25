import type { Channel, ResourceStatus, ResourceType } from '@shared/types'

export type Tone = 'neutral' | 'lime' | 'cyan' | 'amber' | 'red' | 'violet' | 'blue' | 'green'

export const TYPE_META: Record<ResourceType, { label: string; tone: Tone; color: string }> = {
  server: { label: '服务器', tone: 'lime', color: 'var(--accent)' },
  storage: { label: '存储池', tone: 'amber', color: 'var(--amber)' },
  database: { label: '数据库', tone: 'blue', color: 'var(--blue)' },
  website: { label: '网站', tone: 'cyan', color: 'var(--cyan)' },
}

export const CHANNEL_META: Record<Channel, { label: string; short: string; tone: Tone }> = {
  desktop: { label: '图形会话', short: '图形', tone: 'violet' },
  shell: { label: '命令行', short: '终端', tone: 'lime' },
  files: { label: '文件管理', short: '文件', tone: 'cyan' },
  sql: { label: 'SQL 控制台', short: 'SQL', tone: 'blue' },
  web: { label: '网站会话', short: '网站', tone: 'cyan' },
}

export const STATUS_META: Record<ResourceStatus, { label: string; tone: Tone }> = {
  online: { label: '在线', tone: 'green' },
  maintenance: { label: '维护中', tone: 'amber' },
  offline: { label: '离线', tone: 'red' },
  unknown: { label: '待检测', tone: 'neutral' },
}

export const AUDIT_CATEGORY: Record<string, { label: string; tone: Tone }> = {
  auth: { label: '认证', tone: 'lime' },
  resource: { label: '资源', tone: 'cyan' },
  access: { label: '权限', tone: 'violet' },
  session: { label: '会话', tone: 'blue' },
  vault: { label: '保险库', tone: 'amber' },
  system: { label: '系统', tone: 'neutral' },
}

export const AUDIT_STATUS: Record<string, { label: string; tone: Tone }> = {
  success: { label: '成功', tone: 'green' },
  failed: { label: '失败', tone: 'red' },
  denied: { label: '已拦截', tone: 'amber' },
}

export const AUDIT_ACTION_LABEL: Record<string, string> = {
  'auth.login': 'Passkey 登录',
  'auth.logout': '退出登录',
  'auth.register': '注册 Passkey',
  'auth.invite.accepted': '接受邀请',
  'auth.passkey.added': '新增 Passkey',
  'auth.passkey.removed': '移除 Passkey',
  'auth.demo_login': '演示预览登录',
  'workspace.initialized': '初始化工作空间',
  'user.updated': '更新成员',
  'user.sessions.revoked': '撤销登录会话',
  'invite.created': '创建邀请',
  'invite.revoked': '撤销邀请',
  'group.created': '创建分组',
  'group.updated': '更新分组',
  'group.deleted': '删除分组',
  'group.members.updated': '调整分组成员',
  'resource.created': '创建资源',
  'resource.updated': '更新资源',
  'resource.deleted': '删除资源',
  'resource.tested': '资源健康检查',
  'resource.wol': '远程唤醒资源',
  'access.grant.created': '授予资源权限',
  'access.grant.updated': '调整资源权限',
  'access.grant.revoked': '收回资源权限',
  'access.denied': '越权访问已拦截',
  'vault.secret.created': '托管资源凭据',
  'vault.secret.updated': '轮换资源凭据',
  'session.desktop.start': '发起图形会话',
  'session.desktop.end': '结束图形会话',
  'session.shell.start': '发起命令行会话',
  'session.shell.end': '结束命令行会话',
  'files.upload': '上传文件',
  'files.download': '下载文件',
  'files.delete': '删除文件',
  'files.mkdir': '新建目录',
  'files.rename': '重命名文件',
  'db.query': '执行 SQL',
  'db.row.insert': '新增数据行',
  'db.row.update': '更新数据行',
  'db.row.delete': '删除数据行',
  'session.web.open': '打开网站会话',
  'session.web.reset': '清空网站会话数据',
  'system.settings.updated': '更新系统设置',
}

export function actionLabel(action: string): string {
  if (AUDIT_ACTION_LABEL[action]) return AUDIT_ACTION_LABEL[action]
  const m = action.match(/^session\.(desktop|shell|files|sql|web)\.(start|end)$/)
  if (m) return `${m[2] === 'start' ? '发起' : '结束'}${CHANNEL_META[m[1] as Channel].label}`
  return action
}

export function protocolTone(protocol: string): Tone {
  switch (protocol) {
    case 'rustdesk':
      return 'violet'
    case 'ssh':
      return 'lime'
    case 'sftp':
      return 'cyan'
    case 's3':
      return 'amber'
    case 'webdav':
      return 'cyan'
    case 'mysql':
      return 'blue'
    case 'http-proxy':
      return 'cyan'
    default:
      return 'neutral'
  }
}

export const GROUP_COLORS: Record<string, string> = {
  lime: 'var(--accent)',
  cyan: 'var(--cyan)',
  amber: 'var(--amber)',
  violet: 'var(--violet)',
  rose: 'var(--red)',
  blue: 'var(--blue)',
  orange: 'var(--amber)',
  teal: 'var(--green)',
}
