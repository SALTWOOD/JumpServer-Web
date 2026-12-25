import type { FastifyReply, FastifyRequest } from 'fastify'

export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, message: string, code = 'request_failed') {
    super(message)
    this.status = status
    this.code = code
  }
}

export const badRequest = (message: string, code = 'bad_request') => new ApiError(400, message, code)
export const unauthorized = (message = '请先使用 Passkey 登录', code = 'unauthorized') => new ApiError(401, message, code)
export const forbidden = (message = '没有访问该资源的权限', code = 'forbidden') => new ApiError(403, message, code)
export const notFound = (message = '资源不存在', code = 'not_found') => new ApiError(404, message, code)
export const conflict = (message: string, code = 'conflict') => new ApiError(409, message, code)

export function clientIp(req: FastifyRequest): string {
  const fwd = req.headers['x-forwarded-for']
  const raw = Array.isArray(fwd) ? fwd[0] : fwd || req.ip || ''
  return String(raw).split(',')[0].trim().replace(/^::ffff:/, '')
}

export function clientUa(req: FastifyRequest): string {
  return String(req.headers['user-agent'] || '').slice(0, 300)
}

export function reqOrigin(req: FastifyRequest): string {
  const configured = process.env.JUMP_PUBLIC_ORIGIN || process.env.PUBLIC_ORIGIN
  if (configured) return configured.replace(/\/+$/, '')
  const origin = req.headers.origin
  if (origin && origin !== 'null') return origin
  return requestBaseUrl(req)
}

export function requestBaseUrl(req: FastifyRequest): string {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim()
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim()
  return `${proto}://${host}`
}

export function rpFromRequest(req: FastifyRequest): { origin: string; rpID: string } {
  const origin = reqOrigin(req)
  let rpID = 'localhost'
  try {
    rpID = new URL(origin).hostname
  } catch {
    /* keep localhost */
  }
  return { origin, rpID }
}

export function ok<T>(data: T) {
  return { ok: true, data }
}

export function errorPayload(err: unknown): { status: number; body: { error: string; code: string } } {
  if (err instanceof ApiError) {
    return { status: err.status, body: { error: err.message, code: err.code } }
  }
  console.error('[jump] request failed:', err)
  return { status: 500, body: { error: '服务器内部错误，请稍后重试', code: 'internal_error' } }
}

/** Same-origin check for state-changing API requests and WebSocket upgrades. */
export function isSameOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin
  if (!origin || origin === 'null') return true
  const configured = process.env.JUMP_PUBLIC_ORIGIN || process.env.PUBLIC_ORIGIN
  if (configured && origin.replace(/\/+$/, '') === configured.replace(/\/+$/, '')) return true
  try {
    const o = new URL(origin)
    const base = new URL(requestBaseUrl(req))
    return o.host === base.host && o.protocol === base.protocol
  } catch {
    return false
  }
}

export function replyError(reply: FastifyReply, err: unknown) {
  const payload = errorPayload(err)
  return reply.code(payload.status).send(payload.body)
}
