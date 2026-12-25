import type { FastifyInstance } from 'fastify'
import { all, get, nowIso, run, tx } from '../lib/db.js'
import { getAuthSessionCount, requireAdmin, revokeAllUserSessions } from '../lib/auth.js'
import { badRequest, conflict, forbidden, notFound, replyError, reqOrigin } from '../lib/http.js'
import { audit } from '../lib/audit.js'
import { randomId, randomToken } from '../lib/crypto.js'
import { getResourceRow } from '../lib/resources.js'
import {
  PERMISSIONS_BY_TYPE,
  type GrantPermission,
  type GrantDTO,
  type GroupDTO,
  type InviteDTO,
  type ResourceType,
  type UserDTO,
  type UserRole,
} from '../../shared/types.js'

const COLORS = ['lime', 'cyan', 'amber', 'violet', 'rose', 'blue', 'orange', 'teal']

function userDTO(row: any): UserDTO {
  const groups = all<{ id: string; name: string; color: string }>(
    'SELECT gr.id, gr.name, gr.color FROM group_members gm JOIN groups gr ON gr.id = gm.group_id WHERE gm.user_id = ? ORDER BY gr.name',
    row.id,
  )
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    title: row.title || '',
    role: row.role,
    status: row.status,
    isDemo: !!row.is_demo,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
    groups,
    passkeyCount: Number(row.passkey_count || get<{ c: number }>('SELECT COUNT(*) AS c FROM webauthn_credentials WHERE user_id = ?', row.id)?.c || 0),
    directGrantCount: Number(row.direct_grant_count || get<{ c: number }>("SELECT COUNT(*) AS c FROM grants WHERE subject_type = 'user' AND subject_id = ?", row.id)?.c || 0),
  }
}

function groupDTO(row: any): GroupDTO {
  const members = all<{ id: string; name: string; email: string; title: string }>(
    'SELECT u.id, u.name, u.email, u.title FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = ? ORDER BY u.name',
    row.id,
  )
  const grantCount = Number(get<{ c: number }>("SELECT COUNT(*) AS c FROM grants WHERE subject_type = 'group' AND subject_id = ?", row.id)?.c || 0)
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    color: row.color || 'lime',
    memberCount: members.length,
    grantCount,
    members,
    createdAt: row.created_at,
  }
}

function inviteDTO(row: any): InviteDTO {
  const now = Date.now()
  const status: InviteDTO['status'] = row.used_at ? 'accepted' : new Date(row.expires_at).getTime() < now ? 'expired' : 'pending'
  return {
    id: row.id,
    token: row.token,
    email: row.email,
    name: row.name,
    role: row.role,
    groupIds: JSON.parse(row.group_ids || '[]'),
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    createdByName: row.created_by_name || '管理员',
    createdAt: row.created_at,
    status,
  }
}

const GRANT_SELECT = `
  SELECT g.*, r.name AS resource_name, r.type AS resource_type,
         CASE WHEN g.subject_type = 'group' THEN gr.name ELSE u.name END AS subject_name,
         CASE WHEN g.subject_type = 'group' THEN COALESCE(gr.description, '') ELSE COALESCE(u.email, '') END AS subject_meta,
         COALESCE(c.name, '系统') AS created_by_name
  FROM grants g
  JOIN resources r ON r.id = g.resource_id AND r.type IN ('server', 'storage', 'database')
  LEFT JOIN groups gr ON g.subject_type = 'group' AND gr.id = g.subject_id
  LEFT JOIN users u ON g.subject_type = 'user' AND u.id = g.subject_id
  LEFT JOIN users c ON c.id = g.created_by
`

function grantDTO(row: any): GrantDTO {
  return {
    id: row.id,
    resourceId: row.resource_id,
    resourceName: row.resource_name,
    resourceType: row.resource_type as ResourceType,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    subjectName: row.subject_name || '（已删除）',
    subjectMeta: row.subject_meta || '',
    channels: JSON.parse(row.channels || '[]'),
    createdAt: row.created_at,
    createdByName: row.created_by_name,
  }
}

function validateChannels(resourceId: string, channels: unknown): GrantPermission[] {
  const row = getResourceRow(resourceId)
  const allowed = PERMISSIONS_BY_TYPE[row.type]
  if (!Array.isArray(channels) || channels.length === 0) throw badRequest('请至少选择一种资源权限')
  const requested = [...new Set(channels.map(String))] as GrantPermission[]
  if (requested.some((c) => !allowed.includes(c))) throw badRequest('包含该资源类型不支持的资源权限')
  return allowed.filter((c) => requested.includes(c))
}

export async function peopleRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- Users ----------------
  app.get('/api/users', async (req, reply) => {
    try {
      requireAdmin(req)
      const rows = all<any>(
        `SELECT u.*,
           (SELECT COUNT(*) FROM webauthn_credentials c WHERE c.user_id = u.id) AS passkey_count,
           (SELECT COUNT(*) FROM grants g WHERE g.subject_type = 'user' AND g.subject_id = u.id) AS direct_grant_count
         FROM users u ORDER BY CASE u.role WHEN 'admin' THEN 0 ELSE 1 END, u.created_at`,
      )
      return reply.send({ users: rows.map(userDTO) })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.patch('/api/users/:id', async (req, reply) => {
    try {
      const admin = requireAdmin(req)
      const { id } = req.params as { id: string }
      const body = (req.body || {}) as { name?: string; title?: string; role?: UserRole; status?: 'active' | 'disabled' }
      const row = get<any>('SELECT * FROM users WHERE id = ?', id)
      if (!row) throw notFound('成员不存在')
      const patches: string[] = []
      const values: any[] = []
      const changes: string[] = []
      if (body.name !== undefined) {
        const name = String(body.name).trim()
        if (!name) throw badRequest('姓名不能为空')
        patches.push('name = ?')
        values.push(name)
        changes.push(`姓名 → ${name}`)
      }
      if (body.title !== undefined) {
        patches.push('title = ?')
        values.push(String(body.title).trim().slice(0, 60))
        changes.push('职位信息')
      }
      if (body.role !== undefined) {
        if (!['admin', 'member'].includes(body.role)) throw badRequest('无效的角色')
        if (row.id === admin.id && body.role !== 'admin') throw badRequest('不能移除自己的管理员角色，请先让另一位管理员操作')
        if (row.role !== body.role) {
          patches.push('role = ?')
          values.push(body.role)
          changes.push(`角色 ${row.role} → ${body.role}`)
        }
      }
      if (body.status !== undefined) {
        if (!['active', 'disabled'].includes(body.status)) throw badRequest('无效的状态')
        if (row.id === admin.id && body.status === 'disabled') throw badRequest('不能停用自己的账号')
        if (row.status !== body.status) {
          patches.push('status = ?')
          values.push(body.status)
          changes.push(`状态 ${row.status} → ${body.status}`)
        }
      }
      if (patches.length === 0) return reply.send({ user: userDTO({ ...row, passkey_count: 0, direct_grant_count: 0 }) })
      values.push(id)
      run(`UPDATE users SET ${patches.join(', ')} WHERE id = ?`, ...values)
      if (body.status === 'disabled') {
        revokeAllUserSessions(id)
        run('DELETE FROM auth_sessions WHERE user_id = ?', id)
      }
      audit(req, { action: 'user.updated', category: 'access', targetType: 'user', targetId: id, targetName: body.name || row.name, detail: `更新成员：${changes.join('；') || '无变更'}` })
      const fresh = get<any>(
        `SELECT u.*,
           (SELECT COUNT(*) FROM webauthn_credentials c WHERE c.user_id = u.id) AS passkey_count,
           (SELECT COUNT(*) FROM grants g WHERE g.subject_type = 'user' AND g.subject_id = u.id) AS direct_grant_count
         FROM users u WHERE u.id = ?`,
        id,
      )
      return reply.send({ user: userDTO(fresh) })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/users/:id/revoke-sessions', async (req, reply) => {
    try {
      const admin = requireAdmin(req)
      const { id } = req.params as { id: string }
      const row = get<any>('SELECT * FROM users WHERE id = ?', id)
      if (!row) throw notFound('成员不存在')
      if (row.id === admin.id) throw badRequest('不能在当前会话中强制注销自己')
      revokeAllUserSessions(id)
      run("UPDATE active_sessions SET status = 'ended', ended_at = ? WHERE user_id = ? AND status = 'active'", nowIso(), id)
      audit(req, { action: 'user.sessions.revoked', category: 'access', targetType: 'user', targetId: id, targetName: row.name, detail: '管理员撤销了该成员的全部登录会话' })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // ---------------- Invites ----------------
  app.get('/api/invites', async (req, reply) => {
    try {
      requireAdmin(req)
      const rows = all<any>(
        `SELECT i.*, u.name AS created_by_name FROM invites i LEFT JOIN users u ON u.id = i.created_by ORDER BY i.created_at DESC`,
      )
      return reply.send({ invites: rows.map(inviteDTO), baseUrl: reqOrigin(req) })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/invites', async (req, reply) => {
    try {
      const admin = requireAdmin(req)
      const body = (req.body || {}) as { email?: string; name?: string; title?: string; role?: UserRole; groupIds?: string[] }
      const email = String(body.email || '').trim().toLowerCase()
      const name = String(body.name || '').trim()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('请输入有效的邮箱地址')
      if (!name) throw badRequest('请输入受邀人姓名')
      if (get('SELECT id FROM users WHERE email = ?', email)) throw conflict('该邮箱已注册，无需重复邀请')
      const existing = get<any>("SELECT id FROM invites WHERE email = ? AND used_at IS NULL AND expires_at > ?", email, nowIso())
      if (existing) throw conflict('该邮箱已有待接受的邀请，请先撤销旧邀请')
      const role: UserRole = body.role === 'admin' ? 'admin' : 'member'
      const groupIds = Array.isArray(body.groupIds) ? body.groupIds.filter((g) => typeof g === 'string' && get('SELECT id FROM groups WHERE id = ?', g)) : []
      const days = Math.min(14, Math.max(1, Number((body as any).expiresInDays || 7)))
      const now = nowIso()
      const id = randomId('inv')
      const token = randomToken(24)
      run(
        `INSERT INTO invites (id, token, email, name, title, role, group_ids, created_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        token,
        email,
        name,
        String(body.title || '').trim().slice(0, 60),
        role,
        JSON.stringify(groupIds),
        admin.id,
        now,
        new Date(Date.now() + days * 24 * 3600 * 1000).toISOString(),
      )
      audit(req, { action: 'invite.created', category: 'access', targetType: 'invite', targetId: id, targetName: name, detail: `创建邀请链接（${email}，${role === 'admin' ? '管理员' : '成员'}，${days} 天内有效）` })
      const row = get<any>('SELECT i.*, ? AS created_by_name FROM invites i WHERE i.id = ?', admin.name, id)
      return reply.send({ invite: inviteDTO(row), url: `${reqOrigin(req)}/invite/${token}` })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.delete('/api/invites/:id', async (req, reply) => {
    try {
      requireAdmin(req)
      const { id } = req.params as { id: string }
      const row = get<any>('SELECT * FROM invites WHERE id = ?', id)
      if (!row) throw notFound('邀请不存在')
      if (row.used_at) throw badRequest('已接受的邀请不能撤销')
      run('DELETE FROM invites WHERE id = ?', id)
      audit(req, { action: 'invite.revoked', category: 'access', targetType: 'invite', targetId: id, targetName: row.name, detail: `撤销对 ${row.email} 的邀请` })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // ---------------- Groups ----------------
  app.get('/api/groups', async (req, reply) => {
    try {
      requireAdmin(req)
      const rows = all<any>('SELECT * FROM groups ORDER BY created_at')
      return reply.send({ groups: rows.map(groupDTO) })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/groups', async (req, reply) => {
    try {
      const admin = requireAdmin(req)
      const body = (req.body || {}) as { name?: string; description?: string; color?: string }
      const name = String(body.name || '').trim()
      if (!name) throw badRequest('请输入分组名称')
      if (name.length > 30) throw badRequest('分组名称不能超过 30 个字符')
      if (get('SELECT id FROM groups WHERE name = ?', name)) throw conflict('已存在同名分组')
      const id = randomId('grp')
      const color = COLORS.includes(String(body.color)) ? String(body.color) : 'lime'
      run('INSERT INTO groups (id, name, description, color, created_at) VALUES (?, ?, ?, ?, ?)', id, name, String(body.description || '').trim().slice(0, 200), color, nowIso())
      audit(req, { action: 'group.created', category: 'access', targetType: 'group', targetId: id, targetName: name, detail: '创建成员分组' })
      return reply.send({ group: groupDTO(get<any>('SELECT * FROM groups WHERE id = ?', id)) })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.patch('/api/groups/:id', async (req, reply) => {
    try {
      requireAdmin(req)
      const { id } = req.params as { id: string }
      const row = get<any>('SELECT * FROM groups WHERE id = ?', id)
      if (!row) throw notFound('分组不存在')
      const body = (req.body || {}) as { name?: string; description?: string; color?: string }
      const name = body.name !== undefined ? String(body.name).trim() : row.name
      if (!name) throw badRequest('分组名称不能为空')
      if (name !== row.name && get('SELECT id FROM groups WHERE name = ? AND id != ?', name, id)) throw conflict('已存在同名分组')
      const description = body.description !== undefined ? String(body.description).trim().slice(0, 200) : row.description
      const color = body.color && COLORS.includes(body.color) ? body.color : row.color
      run('UPDATE groups SET name = ?, description = ?, color = ? WHERE id = ?', name, description, color, id)
      audit(req, { action: 'group.updated', category: 'access', targetType: 'group', targetId: id, targetName: name, detail: '更新分组信息' })
      return reply.send({ group: groupDTO(get<any>('SELECT * FROM groups WHERE id = ?', id)) })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.delete('/api/groups/:id', async (req, reply) => {
    try {
      requireAdmin(req)
      const { id } = req.params as { id: string }
      const row = get<any>('SELECT * FROM groups WHERE id = ?', id)
      if (!row) throw notFound('分组不存在')
      tx(() => {
        run("DELETE FROM grants WHERE subject_type = 'group' AND subject_id = ?", id)
        run('DELETE FROM groups WHERE id = ?', id)
      })
      audit(req, { action: 'group.deleted', category: 'access', targetType: 'group', targetId: id, targetName: row.name, detail: '删除分组及其关联的全部资源授权' })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.put('/api/groups/:id/members', async (req, reply) => {
    try {
      requireAdmin(req)
      const { id } = req.params as { id: string }
      const row = get<any>('SELECT * FROM groups WHERE id = ?', id)
      if (!row) throw notFound('分组不存在')
      const body = (req.body || {}) as { userIds?: string[] }
      const before = all<{ user_id: string }>('SELECT user_id FROM group_members WHERE group_id = ?', id).map((r) => r.user_id)
      const wanted = [...new Set((body.userIds || []).filter((uid) => typeof uid === 'string' && get('SELECT id FROM users WHERE id = ?', uid)))]
      tx(() => {
        run('DELETE FROM group_members WHERE group_id = ?', id)
        for (const uid of wanted) run('INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)', id, uid)
      })
      const added = wanted.filter((u) => !before.includes(u)).length
      const removed = before.filter((u) => !wanted.includes(u)).length
      audit(req, { action: 'group.members.updated', category: 'access', targetType: 'group', targetId: id, targetName: row.name, detail: `调整分组成员：新增 ${added} 人，移除 ${removed} 人` })
      return reply.send({ group: groupDTO(get<any>('SELECT * FROM groups WHERE id = ?', id)) })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // ---------------- Grants ----------------
  app.get('/api/access/grants', async (req, reply) => {
    try {
      requireAdmin(req)
      const { resourceId, subjectType, subjectId } = req.query as { resourceId?: string; subjectType?: string; subjectId?: string }
      let sql = GRANT_SELECT + ' WHERE 1=1'
      const params: any[] = []
      if (resourceId) {
        sql += ' AND g.resource_id = ?'
        params.push(resourceId)
      }
      if (subjectType && subjectId) {
        sql += ' AND g.subject_type = ? AND g.subject_id = ?'
        params.push(subjectType, subjectId)
      }
      sql += ' ORDER BY r.name, g.subject_type, subject_name'
      return reply.send({ grants: all<any>(sql, ...params).map(grantDTO) })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/access/grants', async (req, reply) => {
    try {
      const admin = requireAdmin(req)
      const body = (req.body || {}) as { resourceId?: string; subjectType?: 'user' | 'group'; subjectId?: string; channels?: string[] }
      const resourceId = String(body.resourceId || '')
      const resource = getResourceRow(resourceId)
      const subjectType = body.subjectType
      if (subjectType !== 'user' && subjectType !== 'group') throw badRequest('授权对象类型无效')
      const subjectId = String(body.subjectId || '')
      const subjectRow =
        subjectType === 'group'
          ? get<any>('SELECT id, name FROM groups WHERE id = ?', subjectId)
          : get<any>('SELECT id, name FROM users WHERE id = ?', subjectId)
      if (!subjectRow) throw notFound(subjectType === 'group' ? '分组不存在' : '成员不存在')
      const channels = validateChannels(resourceId, body.channels)
      const existing = get<any>('SELECT * FROM grants WHERE resource_id = ? AND subject_type = ? AND subject_id = ?', resourceId, subjectType, subjectId)
      let id: string
      if (existing) {
        id = existing.id
        run('UPDATE grants SET channels = ?, created_by = ?, created_at = ? WHERE id = ?', JSON.stringify(channels), admin.id, nowIso(), id)
        audit(req, { action: 'access.grant.updated', category: 'access', targetType: 'resource', targetId: resourceId, targetName: resource.name, detail: `更新「${subjectRow.name}」的资源权限：${channels.join(', ')}` })
      } else {
        id = randomId('grt')
        run('INSERT INTO grants (id, resource_id, subject_type, subject_id, channels, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, resourceId, subjectType, subjectId, JSON.stringify(channels), admin.id, nowIso())
        audit(req, { action: 'access.grant.created', category: 'access', targetType: 'resource', targetId: resourceId, targetName: resource.name, detail: `向${subjectType === 'group' ? '分组' : '成员'}「${subjectRow.name}」开放权限：${channels.join(', ')}` })
      }
      const dto = grantDTO(get<any>(GRANT_SELECT + ' WHERE g.id = ?', id))
      return reply.send({ grant: dto })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.patch('/api/access/grants/:id', async (req, reply) => {
    try {
      const admin = requireAdmin(req)
      const { id } = req.params as { id: string }
      const existing = get<any>('SELECT * FROM grants WHERE id = ?', id)
      if (!existing) throw notFound('授权记录不存在')
      const channels = validateChannels(existing.resource_id, (req.body as any)?.channels)
      const resource = getResourceRow(existing.resource_id)
      run('UPDATE grants SET channels = ?, created_by = ?, created_at = ? WHERE id = ?', JSON.stringify(channels), admin.id, nowIso(), id)
      audit(req, { action: 'access.grant.updated', category: 'access', targetType: 'resource', targetId: existing.resource_id, targetName: resource.name, detail: `更新资源权限为：${channels.join(', ')}` })
      return reply.send({ grant: grantDTO(get<any>(GRANT_SELECT + ' WHERE g.id = ?', id)) })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.delete('/api/access/grants/:id', async (req, reply) => {
    try {
      const admin = requireAdmin(req)
      const { id } = req.params as { id: string }
      const existing = get<any>(GRANT_SELECT + ' WHERE g.id = ?', id)
      if (!existing) throw notFound('授权记录不存在')
      run('DELETE FROM grants WHERE id = ?', id)
      audit(req, { action: 'access.grant.revoked', category: 'access', targetType: 'resource', targetId: existing.resource_id, targetName: existing.resource_name, detail: `收回「${existing.subject_name}」的资源访问权限` })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })
}
