import type { FastifyReply, FastifyRequest } from 'fastify'
import { clientIp } from './http.js'

const WINDOW_MS = 60_000
const IP_LIMIT = 30
const GLOBAL_LIMIT = 600

export function createAuthLimit(now = () => performance.now()) {
  // Only accepted requests occupy the window, bounding both queues and IP keys.
  const recent: { ip: string; expires: number }[] = []
  const byIp = new Map<string, number[]>()

  return async (req: FastifyRequest, reply: FastifyReply) => {
    const time = now()
    while (recent.length && recent[0].expires <= time) {
      const expired = recent.shift()!
      const times = byIp.get(expired.ip)!
      times.shift()
      if (!times.length) byIp.delete(expired.ip)
    }

    const ip = clientIp(req)
    const times = byIp.get(ip) ?? []
    const retryAt = Math.max(
      times.length >= IP_LIMIT ? times[0] : 0,
      recent.length >= GLOBAL_LIMIT ? recent[0].expires : 0,
    )
    if (retryAt > time) {
      return reply.code(429).header('Retry-After', Math.ceil((retryAt - time) / 1000))
        .send({ code: 'rate_limited', error: '认证请求过于频繁，请稍后重试' })
    }

    const expires = time + WINDOW_MS
    recent.push({ ip, expires })
    times.push(expires)
    byIp.set(ip, times)
  }
}
