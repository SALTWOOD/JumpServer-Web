import type { FastifyReply, FastifyRequest } from 'fastify'
import { all, get, nowIso, run } from './db.js'
import { randomToken, sha256hex } from './crypto.js'
import { clientIp, clientUa, forbidden, unauthorized } from './http.js'
import { DEMO_MODE, IS_PROD, SESSION_TTL_DAYS } from '../config.js'
import type { SessionUser } from '../../shared/types.js'

declare module 'fastify' {
  interface FastifyRequest {
    user?: SessionUser | null
    sessionTokenHash?: string | null
  }
}

export const SESSION_COOKIE = 'jump_session'

interface UserRow {
  id: string
  email: string
  name: string
  title: string
  role: 'admin' | 'member'
  status: 'active' | 'disabled'
  is_demo: number
}

interface SessionRow {
  id: string
  token_hash: string
  user_id: string
  expires_at: string
  email: string
  name: string
  title: string
  role: 'admin' | 'member'
  status: 'active' | 'disabled'
  is_demo: number
}

export function toSessionUser(row: { id: string; email: string; name: string; title: string; role: 'admin' | 'member'; is_demo: number }, hasPasskey: boolean): SessionUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    title: row.title || '',
    role: row.role,
    isDemo: !!row.is_demo,
    hasPasskey,
  }
}

export function userHasPasskey(userId: string): boolean {
  const row = get<{ c: number }>('SELECT COUNT(*) AS c FROM webauthn_credentials WHERE user_id = ?', userId)
  return Number(row?.c || 0) > 0
}

export function createAuthSession(userId: string, req: FastifyRequest, reply: FastifyReply): string {
  const token = randomToken(32)
  const now = new Date()
  const expires = new Date(now.getTime() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000)
  run(
    'INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
    sha256hex(token),
    userId,
    now.toISOString(),
    expires.toISOString(),
    clientIp(req),
    clientUa(req),
  )
  const secure = IS_PROD || process.env.JUMP_COOKIE_SECURE === '1' || req.protocol === 'https'
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: SESSION_TTL_DAYS * 24 * 60 * 60,
  })
  return token
}

export function destroyAuthSession(req: FastifyRequest, reply: FastifyReply): void {
  const token = req.cookies?.[SESSION_COOKIE]
  if (token) run('DELETE FROM auth_sessions WHERE token_hash = ?', sha256hex(token))
  reply.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax' })
}

export function resolveSession(req: FastifyRequest): SessionUser | null {
  const token = req.cookies?.[SESSION_COOKIE]
  if (!token) return null
  const hash = sha256hex(token)
  const user = resolveSessionHash(hash)
  if (user) req.sessionTokenHash = hash
  return user
}

export function resolveSessionHash(hash: string): SessionUser | null {
  const row = get<SessionRow>(
    `SELECT s.token_hash, s.user_id, u.id AS id, s.expires_at, u.email, u.name, u.title, u.role, u.status, u.is_demo
     FROM auth_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
    hash,
  )
  if (!row) return null
  if (new Date(row.expires_at).getTime() < Date.now() || row.status !== 'active' || (row.is_demo && !DEMO_MODE)) {
    run('DELETE FROM auth_sessions WHERE token_hash = ?', hash)
    return null
  }
  return toSessionUser(row, userHasPasskey(row.user_id))
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw unauthorized()
  return req.user
}

export function requireAdmin(req: FastifyRequest): SessionUser {
  const user = requireUser(req)
  if (user.role !== 'admin') throw forbidden('此操作需要管理员权限', 'admin_required')
  return user
}

export function getAuthSessionCount(userId: string): number {
  const row = get<{ c: number }>('SELECT COUNT(*) AS c FROM auth_sessions WHERE user_id = ?', userId)
  return Number(row?.c || 0)
}

export function revokeAllUserSessions(userId: string): void {
  run('DELETE FROM auth_sessions WHERE user_id = ?', userId)
}

export function listUserGroupIds(userId: string): string[] {
  return all<{ group_id: string }>('SELECT group_id FROM group_members WHERE user_id = ?', userId).map((r) => r.group_id)
}

export { nowIso }
