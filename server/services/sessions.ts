import type { FastifyRequest } from 'fastify'
import { all, get, nowIso, run } from '../lib/db.js'
import { randomId } from '../lib/crypto.js'
import { clientIp } from '../lib/http.js'
import { audit } from '../lib/audit.js'
import type { Channel, ResourceType, SessionDTO, SessionUser } from '../../shared/types.js'
import { resolveSession } from '../lib/auth.js'
import { getResourceRow, userCanAccessChannel } from '../lib/resources.js'

const connections = new Map<string, { valid: () => boolean; disconnect: () => void }>()

export function bindConnection(id: string, req: FastifyRequest, resourceId: string, channel: Channel, disconnect: () => void) {
  const valid = () => {
    const user = resolveSession(req)
    if (!user || user.id !== req.user?.id) return false
    const session = get<{ status: string }>('SELECT status FROM active_sessions WHERE id = ?', id)
    return session?.status === 'active' && userCanAccessChannel(user, getResourceRow(resourceId), channel)
  }
  connections.set(id, { valid, disconnect })
  return () => { connections.delete(id) }
}

export function revalidateConnections(): void {
  for (const [id, connection] of connections) {
    try {
      if (connection.valid()) continue
    } catch {
      // Missing resources and failed authorization checks both close the transport.
    }
    endSession(id, null, '登录或授权已失效')
  }
}

export function startSession(input: {
  userId: string
  userName: string
  resourceId: string
  channel: Channel
  protocol: string
  req?: FastifyRequest | null
  demo?: boolean
  metadata?: Record<string, unknown>
}): string {
  const id = randomId('ses')
  run(
    `INSERT INTO active_sessions (id, user_id, resource_id, channel, protocol, status, started_at, client_ip, demo, metadata)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
    id,
    input.userId,
    input.resourceId,
    input.channel,
    input.protocol,
    nowIso(),
    input.req ? clientIp(input.req) : '',
    input.demo ? 1 : 0,
    JSON.stringify(input.metadata || {}),
  )
  return id
}

export function endSession(id: string, req?: FastifyRequest | null, detail?: string): void {
  const connection = connections.get(id)
  connections.delete(id)
  connection?.disconnect()
  const row = get<any>('SELECT * FROM active_sessions WHERE id = ?', id)
  if (!row || row.status === 'ended') return
  const endedAt = nowIso()
  const durationSeconds = Math.max(0, Math.round((new Date(endedAt).getTime() - new Date(row.started_at).getTime()) / 1000))
  const metadata = { ...(JSON.parse(row.metadata || '{}') as Record<string, unknown>), durationSeconds }
  run("UPDATE active_sessions SET status = 'ended', ended_at = ?, metadata = ? WHERE id = ?", endedAt, JSON.stringify(metadata), id)
  const resource = get<{ name: string }>('SELECT name FROM resources WHERE id = ?', row.resource_id)
  const actor = req?.user
  audit(req || null, {
    actorId: actor?.id || row.user_id,
    actorName: actor?.name || get<{ name: string }>('SELECT name FROM users WHERE id = ?', row.user_id)?.name || '成员',
    action: `session.${row.channel}.end`,
    category: 'session',
    targetType: 'resource',
    targetId: row.resource_id,
    targetName: resource?.name || '已删除资源',
    detail: detail || `会话结束 · 持续 ${durationSeconds} 秒`,
  })
}

export function toSessionDTO(row: any): SessionDTO {
  const meta = JSON.parse(row.metadata || '{}')
  return {
    id: row.id,
    userId: row.user_id,
    userName: row.user_name || '成员',
    resourceId: row.resource_id,
    resourceName: row.resource_name || '已删除资源',
    resourceType: (row.resource_type || 'server') as ResourceType,
    channel: row.channel,
    protocol: row.protocol,
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    durationSeconds: meta.durationSeconds ?? (row.status === 'ended' && row.ended_at ? Math.max(0, Math.round((new Date(row.ended_at).getTime() - new Date(row.started_at).getTime()) / 1000)) : null),
    demo: !!row.demo,
    clientIp: row.client_ip,
    metadata: meta,
  }
}

const SESSION_SELECT = `
  SELECT s.*, u.name AS user_name, r.name AS resource_name, r.type AS resource_type
  FROM active_sessions s
  LEFT JOIN users u ON u.id = s.user_id
  LEFT JOIN resources r ON r.id = s.resource_id
`

export function getSessionDTO(id: string): SessionDTO | null {
  const row = get<any>(SESSION_SELECT + ' WHERE s.id = ?', id)
  return row ? toSessionDTO(row) : null
}

export function listSessions(filter: { userId?: string; status?: string; limit?: number } = {}): SessionDTO[] {
  let sql = SESSION_SELECT + " WHERE s.channel IN ('desktop','shell','files','sql')"
  const params: any[] = []
  if (filter.userId) {
    sql += ` AND s.user_id = ? AND EXISTS (
      SELECT 1 FROM grants g JOIN json_each(g.channels) c ON c.value = s.channel
      WHERE g.resource_id = s.resource_id AND (
        (g.subject_type = 'user' AND g.subject_id = s.user_id) OR
        (g.subject_type = 'group' AND g.subject_id IN (SELECT group_id FROM group_members WHERE user_id = s.user_id))
      )
    )`
    params.push(filter.userId)
  }
  if (filter.status === 'active' || filter.status === 'ended') {
    sql += ' AND s.status = ?'
    params.push(filter.status)
  }
  sql += ' ORDER BY CASE s.status WHEN \'active\' THEN 0 ELSE 1 END, s.started_at DESC LIMIT ?'
  params.push(Math.min(300, filter.limit || 150))
  return all<any>(sql, ...params).map((row) => {
    const dto = toSessionDTO(row)
    if (filter.userId) dto.metadata = {}
    return dto
  })
}

export function endAllUserSessions(userId: string): number {
  const rows = all<{ id: string }>("SELECT id FROM active_sessions WHERE user_id = ? AND status = 'active'", userId)
  for (const r of rows) endSession(r.id, null, '管理员或用户主动结束了会话')
  return rows.length
}

export function assertSessionOwnerOrAdmin(user: SessionUser, session: SessionDTO): void {
  if (user.role === 'admin') return
  if (session.userId !== user.id) throw Object.assign(new Error('只能操作自己的会话'), { status: 403 })
}
