import fs from 'node:fs'
import path from 'node:path'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import cookie from '@fastify/cookie'
import multipart from '@fastify/multipart'
import websocket from '@fastify/websocket'
import fastifyStatic from '@fastify/static'
import { DEMO_MODE, DIST_DIR, IS_PROD } from './config.js'
import { seedDemoWorkspace } from './lib/seed.js'
import { resolveSession } from './lib/auth.js'
import { ApiError, isSameOrigin } from './lib/http.js'
import { authRoutes } from './routes/auth.js'
import { peopleRoutes } from './routes/people.js'
import { resourcesRoutes } from './routes/resources.js'
import { workspaceRoutes } from './routes/workspace.js'
import { connectorRoutes } from './routes/connectors.js'
import { handleTerminalSocket } from './services/terminal.js'
import { handleDesktopSocket } from './services/rustdesk/desktop.js'
import { handleSiteRequest, siteProxyRoutes } from './services/site-proxy.js'

export async function buildApp(): Promise<FastifyInstance> {
  // 演示模式写入示例数据；生产模式空库进入 /setup。
  if (DEMO_MODE) {
    seedDemoWorkspace()
  }

  const app = Fastify({
    logger: false,
    trustProxy: process.env.JUMP_TRUST_PROXY === '1' ? (process.env.JUMP_PROXY_CIDR || '127.0.0.1,::1') : false,
    bodyLimit: 2 * 1024 * 1024,
  })

  if (IS_PROD) {
    app.addHook('onRequest', async (req, reply) => {
      if (req.protocol !== 'https') {
        return reply.code(403).send({ code: 'https_required', error: '请使用 HTTPS' })
      }
    })
  }

  await app.register(cookie)
  await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024, files: 1, fields: 4 } })
  await app.register(websocket, { options: { maxPayload: 4 * 1024 * 1024 } })

  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))

  app.addHook('onSend', async (req, reply, payload) => {
    // 代理的内网站点需要能被 iframe 嵌入并按自身策略运行脚本，不套用 Jump 页面安全头。
    if ((req.raw.url || '').startsWith('/gateway/')) return payload
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('X-Frame-Options', 'DENY')
    reply.header('Referrer-Policy', 'no-referrer')
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    )
    return payload
  })

  app.addHook('onRequest', async (req, reply) => {
    const method = req.method.toUpperCase()
    const url = req.raw.url || ''
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && url.startsWith('/api/')) {
      if (!isSameOrigin(req)) {
        return reply.code(403).send({ error: '跨站请求被拒绝（Origin 校验失败）', code: 'csrf_origin_mismatch' })
      }
    }
  })

  app.addHook('preHandler', async (req) => {
    if (req.user === undefined) {
      req.user = resolveSession(req)
    }
  })

  app.setErrorHandler((err: any, req, reply) => {
    if (err?.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || err?.statusCode === 413) {
      return reply.code(413).send({ error: '请求体过大', code: 'payload_too_large' })
    }
    if (err?.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      return reply.code(415).send({ error: '不支持的请求内容类型', code: 'unsupported_media_type' })
    }
    if (err instanceof ApiError || err?.statusCode) {
      return reply.code(err.statusCode || err.status || 500).send({ error: err.message || '请求失败', code: err.code || 'error' })
    }
    console.error('[jump] unhandled error:', err)
    return reply.code(500).send({ error: '服务器内部错误，请稍后重试', code: 'internal_error' })
  })

  await app.register(authRoutes)
  await app.register(peopleRoutes)
  await app.register(resourcesRoutes)
  await app.register(workspaceRoutes)
  await app.register(connectorRoutes)
  await app.register(siteProxyRoutes)

  // 网站代理网关：/gateway/site/:resourceId[/...]
  const gatewayHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const { resourceId } = req.params as { resourceId: string }
    return handleSiteRequest(req, reply, resourceId)
  }
  app.all('/gateway/site/:resourceId', gatewayHandler)
  app.all('/gateway/site/:resourceId/*', gatewayHandler)

  const guardWsOrigin = (socket: any, req: FastifyRequest): boolean => {
    if (isSameOrigin(req)) return true
    socket.close(4403, 'forbidden')
    return false
  }

  app.get('/ws/terminal/:id', { websocket: true }, (socket, req) => {
    if (!guardWsOrigin(socket, req)) return
    const { id } = req.params as { id: string }
    void handleTerminalSocket(socket, req, id)
  })

  app.get('/ws/desktop/:id', { websocket: true }, (socket, req) => {
    if (!guardWsOrigin(socket, req)) return
    const { id } = req.params as { id: string }
    void handleDesktopSocket(socket, req, id)
  })

  app.get('/api/health', async (_req, reply) => reply.send({ ok: true, time: new Date().toISOString() }))

  // Production static assets + SPA fallback
  const hasDist = fs.existsSync(path.join(DIST_DIR, 'index.html'))
  if (hasDist && (IS_PROD || process.env.NODE_ENV === 'preview')) {
    const assetsDir = `${path.sep}assets${path.sep}`
    await app.register(fastifyStatic, {
      root: DIST_DIR,
      prefix: '/',
      index: ['index.html'],
      cacheControl: false,
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache')
        else if (filePath.includes(assetsDir)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        else res.setHeader('Cache-Control', 'public, max-age=3600')
      },
    })
  }

  app.setNotFoundHandler((req, reply) => {
    const url = req.raw.url || ''
    if (req.method !== 'GET' || url.startsWith('/api') || url.startsWith('/ws') || url.startsWith('/gateway')) {
      return reply.code(404).send({ error: '接口或页面不存在', code: 'not_found' })
    }
    if (hasDist && (IS_PROD || process.env.NODE_ENV === 'preview')) {
      return reply.header('Cache-Control', 'no-cache').type('text/html; charset=utf-8').sendFile('index.html')
    }
    return reply.code(404).send({ error: '前端尚未构建，请先运行 pnpm build', code: 'frontend_not_built' })
  })

  return app
}
