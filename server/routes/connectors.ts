import type { FastifyInstance } from 'fastify'
import { requireUser } from '../lib/auth.js'
import { ApiError, badRequest, forbidden, replyError } from '../lib/http.js'
import { audit, safeError } from '../lib/audit.js'
import { getResourceRow, parseResourceConfig, userCanAccessChannel } from '../lib/resources.js'
import { startSession } from '../services/sessions.js'
import { listFiles, downloadFile, uploadFileToDir, makeDirectory, deletePath, renamePath } from '../services/files.js'
import { listStorage, storageDownload, storageUpload, storageMkdir, storageDelete, storageRename } from '../services/storage.js'
import { DEMO_MODE } from '../config.js'
import type { Channel, DesktopLaunchResult, ServerConfig, SessionUser } from '../../shared/types.js'
import type { ResourceRow } from '../lib/resources.js'

function requireChannel(user: SessionUser, row: ResourceRow, channel: Channel): void {
  if (!userCanAccessChannel(user, row, channel)) {
    throw forbidden(`你没有被授权使用该资源的「${channel === 'desktop' ? '图形会话' : channel === 'shell' ? '命令行会话' : '文件管理'}」`, 'channel_forbidden')
  }
}

function contentDisposition(name: string, inline: boolean): string {
  const ascii = name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_')
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

async function readUpload(req: any): Promise<{ filename: string; buffer: Buffer }> {
  let part: any
  try {
    part = await req.file()
  } catch (err: any) {
    if (err?.code === 'FST_REQ_FILE_TOO_LARGE') throw new ApiError(413, '文件超过单次上传大小限制（50MB）', 'file_too_large')
    throw badRequest(`上传请求无效：${safeError(err)}`)
  }
  if (!part) throw badRequest('未接收到上传文件')
  try {
    const buffer = await part.toBuffer()
    return { filename: String(part.filename || ''), buffer }
  } catch (err: any) {
    if (err?.code === 'FST_REQ_FILE_TOO_LARGE' || /File too large/i.test(String(err?.message))) {
      throw new ApiError(413, '文件超过单次上传大小限制（50MB）', 'file_too_large')
    }
    throw badRequest(`读取上传文件失败：${safeError(err)}`)
  }
}

export async function connectorRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/connect/desktop/:id', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const row = getResourceRow(id)
      requireChannel(user, row, 'desktop')
      const cfg = parseResourceConfig(row) as ServerConfig
      if (!cfg.desktop || cfg.desktop.protocol !== 'rustdesk') throw badRequest('该服务器未配置图形会话', 'channel_missing')
      if (!(!!row.is_demo && DEMO_MODE)) {
        throw badRequest('真实主机的 RustDesk 图形会话由跳板服务器桥接，请通过网页查看器发起', 'desktop_use_websocket')
      }
      const sessionId = startSession({
        userId: user.id,
        userName: user.name,
        resourceId: row.id,
        channel: 'desktop',
        protocol: 'rustdesk',
        req,
        demo: true,
        metadata: { note: 'RustDesk 图形会话（演示桌面）', protocolLabel: 'RustDesk' },
      })
      audit(req, {
        action: 'session.desktop.start',
        category: 'session',
        targetType: 'resource',
        targetId: row.id,
        targetName: row.name,
        detail: '打开 RustDesk 图形会话 · 演示桌面',
      })
      const os = `${cfg.os || ''}`.toLowerCase()
      const profile: DesktopLaunchResult['demoProfile'] = os.includes('windows') ? 'windows' : (row.tags || '').includes('GPU') || (row.tags || '').includes('设计') ? 'design' : 'ubuntu'
      const result: DesktopLaunchResult = {
        sessionId,
        mode: 'demo',
        resourceName: row.name,
        protocol: 'rustdesk',
        protocolLabel: 'RustDesk',
        demoProfile: profile,
      }
      return reply.send(result)
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.get('/api/files/:id/list', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path } = req.query as { path?: string }
      const row = getResourceRow(id)
      requireChannel(user, row, 'files')
      return reply.send(await listFiles(row, path))
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/files/:id/upload', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path } = req.query as { path?: string }
      const row = getResourceRow(id)
      requireChannel(user, row, 'files')
      const { filename, buffer } = await readUpload(req)
      const entry = await uploadFileToDir(row, path || '', filename, buffer)
      audit(req, { action: 'files.upload', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `上传文件 ${entry.path}（${entry.size} 字节）` })
      return reply.send({ entry })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.get('/api/files/:id/download', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path, inline } = req.query as { path?: string; inline?: string }
      if (!path) throw badRequest('缺少 path 参数')
      const row = getResourceRow(id)
      requireChannel(user, row, 'files')
      const file = await downloadFile(row, path)
      audit(req, { action: 'files.download', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `下载文件 ${path}` })
      reply.header('Content-Type', 'application/octet-stream')
      reply.header('Content-Disposition', contentDisposition(file.name, inline === '1'))
      reply.header('Cache-Control', 'no-store')
      if (file.size !== undefined) reply.header('Content-Length', String(file.size))
      return reply.send(file.stream)
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/files/:id/mkdir', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path } = (req.body || {}) as { path?: string }
      if (!path) throw badRequest('缺少目录路径')
      const row = getResourceRow(id)
      requireChannel(user, row, 'files')
      const entry = await makeDirectory(row, path)
      audit(req, { action: 'files.mkdir', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `新建目录 ${entry.path}` })
      return reply.send({ entry })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.delete('/api/files/:id', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path } = req.query as { path?: string }
      if (!path) throw badRequest('缺少 path 参数')
      const row = getResourceRow(id)
      requireChannel(user, row, 'files')
      await deletePath(row, path)
      audit(req, { action: 'files.delete', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `删除 ${path}` })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/files/:id/rename', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { from, to } = (req.body || {}) as { from?: string; to?: string }
      if (!from || !to) throw badRequest('缺少源路径或目标路径')
      const row = getResourceRow(id)
      requireChannel(user, row, 'files')
      await renamePath(row, from, to)
      audit(req, { action: 'files.rename', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `重命名 ${from} → ${to}` })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // -------------------------------------------------------------------------
  // 存储池（S3 / WebDAV）
  // -------------------------------------------------------------------------
  app.get('/api/storage/:id/list', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path } = req.query as { path?: string }
      const row = getResourceRow(id)
      requireChannel(user, row, 'files')
      return reply.send(await listStorage(row, path))
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/storage/:id/upload', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path } = req.query as { path?: string }
      const row = getResourceRow(id)
      requireChannel(user, row, 'files')
      const { filename, buffer } = await readUpload(req)
      const entry = await storageUpload(row, path || '', filename, buffer)
      audit(req, { action: 'storage.upload', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `上传对象 ${entry.path}（${entry.size} 字节）` })
      return reply.send({ entry })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.get('/api/storage/:id/download', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path, inline } = req.query as { path?: string; inline?: string }
      if (!path) throw badRequest('缺少 path 参数')
      const row = getResourceRow(id)
      requireChannel(user, row, 'files')
      const file = await storageDownload(row, path)
      audit(req, { action: 'storage.download', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `下载对象 ${path}` })
      reply.header('Content-Type', 'application/octet-stream')
      reply.header('Content-Disposition', contentDisposition(file.name, inline === '1'))
      reply.header('Cache-Control', 'no-store')
      if (file.size !== undefined) reply.header('Content-Length', String(file.size))
      return reply.send(file.stream)
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/storage/:id/mkdir', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path } = (req.body || {}) as { path?: string }
      if (!path) throw badRequest('缺少目录路径')
      const row = getResourceRow(id)
      requireChannel(user, row, 'files')
      const entry = await storageMkdir(row, path)
      audit(req, { action: 'storage.mkdir', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `创建目录 ${entry.path}` })
      return reply.send({ entry })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.delete('/api/storage/:id', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path, type } = req.query as { path?: string; type?: string }
      if (!path) throw badRequest('缺少 path 参数')
      const row = getResourceRow(id)
      requireChannel(user, row, 'files')
      await storageDelete(row, path, type === 'dir')
      audit(req, { action: 'storage.delete', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `删除 ${type === 'dir' ? '目录' : '对象'} ${path}` })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/storage/:id/rename', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { from, to, type } = (req.body || {}) as { from?: string; to?: string; type?: string }
      if (!from || !to) throw badRequest('缺少源路径或目标路径')
      const row = getResourceRow(id)
      requireChannel(user, row, 'files')
      await storageRename(row, from, to, type === 'dir')
      audit(req, { action: 'storage.rename', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `移动 ${from} → ${to}` })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })
}
