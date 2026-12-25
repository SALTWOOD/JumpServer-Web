import type { FastifyRequest } from 'fastify'
import { randomId } from './crypto.js'
import { nowIso, run } from './db.js'
import { clientIp } from './http.js'
import type { AuditCategory, AuditStatus } from '../../shared/types.js'

export interface AuditInput {
  action: string
  category: AuditCategory
  targetType?: string
  targetId?: string | null
  targetName?: string
  detail?: string
  status?: AuditStatus
  actorId?: string | null
  actorName?: string
  ip?: string
}

export function audit(req: FastifyRequest | null, input: AuditInput): void {
  const actor = req?.user
  run(
    `INSERT INTO audit_logs (id, actor_id, actor_name, action, category, target_type, target_id, target_name, detail, status, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    randomId('aud'),
    input.actorId !== undefined ? input.actorId : actor?.id ?? null,
    input.actorName || actor?.name || '系统',
    input.action,
    input.category,
    input.targetType || '',
    input.targetId || null,
    input.targetName || '',
    input.detail || '',
    input.status || 'success',
    input.ip || (req ? clientIp(req) : ''),
    nowIso(),
  )
}

export function safeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || '未知错误')
  return msg.replace(/\s+/g, ' ').slice(0, 240)
}
