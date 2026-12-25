import type { FastifyInstance } from 'fastify'
import { all, get, getSetting, nowIso, parseJson, run, setSetting } from '../lib/db.js'
import { requireAdmin, requireUser } from '../lib/auth.js'
import { badRequest, notFound, replyError } from '../lib/http.js'
import { audit } from '../lib/audit.js'
import { APP_VERSION, DEMO_MODE } from '../config.js'
import { getEffectiveAccess, toResourceDTO } from '../lib/resources.js'
import { endSession, listSessions, toSessionDTO } from '../services/sessions.js'
import { getSessionDTO } from '../services/sessions.js'
import type { AuditDTO, Channel, DashboardData, ResourceAccessInfo, ResourceDTO, ResourceType, SessionDTO } from '../../shared/types.js'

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

const DAY = 24 * 3600 * 1000

export async function workspaceRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- Dashboard ----------------
  app.get('/api/dashboard', async (req, reply) => {
    try {
      const user = requireUser(req)
      const isAdmin = user.role === 'admin'
      const rows = all<any>('SELECT * FROM resources ORDER BY updated_at DESC')
      const accessibleRows = rows.filter((r) => getEffectiveAccess(user, r).channels.length > 0)
      const byType: Record<ResourceType, number> = { server: 0, storage: 0, database: 0 }
      const visibleIds = new Set(accessibleRows.map((r) => r.id))
      for (const r of accessibleRows) byType[r.type as ResourceType] = (byType[r.type as ResourceType] || 0) + 1
      const countStatus = (list: any[], s: string) => list.filter((r) => r.status === s).length
      const scopeRows = accessibleRows

      const now = new Date()
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
      const trend: DashboardData['sessions']['trend'] = []
      const start7 = startOfToday - 6 * DAY
      const sessionPool = all<any>(
        'SELECT * FROM active_sessions WHERE started_at >= ?' + (isAdmin ? '' : ' AND user_id = ?'),
        new Date(start7).toISOString(), ...(isAdmin ? [] : [user.id]),
      ).filter((s) => visibleIds.has(s.resource_id))
      for (let i = 6; i >= 0; i--) {
        const dayStart = startOfToday - i * DAY
        const dayEnd = dayStart + DAY
        const d = new Date(dayStart)
        const label = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
        const daySessions = sessionPool.filter((s) => {
          const t = new Date(s.started_at).getTime()
          return t >= dayStart && t < dayEnd
        })
        const count = (chs: Channel[]) => daySessions.filter((s) => chs.includes(s.channel)).length
        trend.push({
          date: new Date(dayStart).toISOString(),
          label,
          desktop: count(['desktop']),
          terminal: count(['shell']),
          data: count(['files', 'sql']),
        })
      }
      const byChannel: Record<string, number> = { desktop: 0, shell: 0, files: 0, sql: 0 }
      for (const s of sessionPool) byChannel[s.channel] = (byChannel[s.channel] || 0) + 1
      const ended = sessionPool.filter((s) => s.status === 'ended' && s.ended_at)
      const avgDurationSeconds = ended.length
        ? Math.round(ended.reduce((acc, s) => acc + (new Date(s.ended_at).getTime() - new Date(s.started_at).getTime()) / 1000, 0) / ended.length)
        : 0

      const activeSessions = (isAdmin ? listSessions({ status: 'active', limit: 8 }) : listSessions({ status: 'active', userId: user.id, limit: 8 }))
      const recentAudit = (isAdmin
        ? all<any>('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 7')
        : all<any>(`SELECT * FROM audit_logs WHERE actor_id = ? AND target_type = 'resource'
            AND target_id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC LIMIT 7`,
            user.id, JSON.stringify([...visibleIds]))
      ).map((row) => isAdmin ? auditDTO(row) : { ...auditDTO(row), detail: '' })

      const members = isAdmin
        ? {
            total: Number(get<{ c: number }>('SELECT COUNT(*) AS c FROM users')?.c || 0),
            admins: Number(get<{ c: number }>("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'")?.c || 0),
            groups: Number(get<{ c: number }>('SELECT COUNT(*) AS c FROM groups')?.c || 0),
            passkeys: Number(get<{ c: number }>('SELECT COUNT(*) AS c FROM webauthn_credentials')?.c || 0),
          }
        : { total: 0, admins: 0, groups: 0, passkeys: 0 }

      const data: DashboardData = {
        greetingName: user.name,
        workspaceName: getSetting('workspace.name', '工作空间'),
        resources: {
          total: scopeRows.length,
          online: countStatus(scopeRows, 'online'),
          maintenance: countStatus(scopeRows, 'maintenance'),
          offline: countStatus(scopeRows, 'offline'),
          unknown: countStatus(scopeRows, 'unknown'),
          accessible: accessibleRows.length,
          byType,
        },
        sessions: {
          active: activeSessions.length,
          last7Days: sessionPool.length,
          avgDurationSeconds,
          byChannel,
          trend,
        },
        members,
        recentAudit,
        activeSessions,
        recentResources: accessibleRows.slice(0, 4).map((r) => toResourceDTO(r, user)),
      }
      return reply.send(data)
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // ---------------- Audit ----------------
  app.get('/api/audit', async (req, reply) => {
    try {
      requireAdmin(req)
      const q = req.query as { category?: string; status?: string; search?: string; limit?: string; offset?: string; actor?: string }
      let where = ' WHERE 1=1'
      const params: any[] = []
      if (q.category) {
        where += ' AND category = ?'
        params.push(q.category)
      }
      if (q.status) {
        where += ' AND status = ?'
        params.push(q.status)
      }
      if (q.actor) {
        where += ' AND actor_id = ?'
        params.push(q.actor)
      }
      if (q.search) {
        where += ' AND (actor_name LIKE ? OR action LIKE ? OR target_name LIKE ? OR detail LIKE ?)'
        const like = `%${q.search.slice(0, 80)}%`
        params.push(like, like, like, like)
      }
      const limit = Math.min(200, Math.max(1, Number(q.limit) || 60))
      const offset = Math.max(0, Number(q.offset) || 0)
      const total = Number(get<{ c: number }>(`SELECT COUNT(*) AS c FROM audit_logs${where}`, ...params)?.c || 0)
      const rows = all<any>(`SELECT * FROM audit_logs${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`, ...params, limit, offset)
      return reply.send({ items: rows.map(auditDTO), total, limit, offset })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // ---------------- Sessions ----------------
  app.get('/api/sessions', async (req, reply) => {
    try {
      const user = requireUser(req)
      const q = req.query as { status?: string; scope?: string; limit?: string }
      const list = listSessions({
        userId: user.role === 'admin' ? undefined : user.id,
        status: q.status,
        limit: Number(q.limit) || 120,
      })
      return reply.send({ sessions: list })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/sessions/:id/end', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const session = getSessionDTO(id)
      if (!session) throw notFound('会话不存在')
      if (user.role !== 'admin' && session.userId !== user.id) throw notFound('会话不存在')
      if (session.status === 'ended') return reply.send({ ok: true })
      endSession(id, req, user.role === 'admin' && session.userId !== user.id ? `管理员 ${user.name} 终止了会话` : '用户主动结束会话')
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // ---------------- Settings ----------------
  app.get('/api/settings', async (req, reply) => {
    try {
      const admin = requireAdmin(req)
      return reply.send({
        workspaceName: getSetting('workspace.name', '工作空间'),
        demoMode: DEMO_MODE,
        version: APP_VERSION,
        passkeyOnly: true,
        sessionTtlDays: Number(process.env.JUMP_SESSION_TTL_DAYS || 14),
        vault: await (async () => {
          const total = Number(get<{ c: number }>('SELECT COUNT(*) AS c FROM vault_secrets')?.c || 0)
          const enc = all<{ k: string }>('SELECT DISTINCT ciphertext AS k FROM vault_secrets').slice(0, 1)
          return { secrets: total, encrypted: enc.every((e) => e.k.startsWith('v1.')), algorithm: 'AES-256-GCM' }
        })(),
        rustdeskBridge: {
          transport: 'JUMP_RELAY',
          videoCodecs: ['VP9', 'VP8', 'AV1', 'H.264'],
          note: 'RustDesk 连接由后端桥接，浏览器不接触 ID、中继地址、公钥与凭据。',
        },
        adminName: admin.name,
      })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.patch('/api/settings', async (req, reply) => {
    try {
      requireAdmin(req)
      const body = (req.body || {}) as { workspaceName?: string }
      const changes: string[] = []
      if (body.workspaceName !== undefined) {
        const name = String(body.workspaceName).trim()
        if (!name) throw badRequest('工作空间名称不能为空')
        if (name.length > 40) throw badRequest('工作空间名称不能超过 40 个字符')
        setSetting('workspace.name', name)
        changes.push(`工作空间名称 → ${name}`)
      }
      if (changes.length) audit(req, { action: 'system.settings.updated', category: 'system', targetType: 'system', targetName: '系统设置', detail: changes.join('；') })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })
}

export { toSessionDTO }
export type { ResourceDTO, SessionDTO, ResourceAccessInfo }
