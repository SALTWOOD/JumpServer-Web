import { FileSessionPool, type FileResource } from '../services/rustdesk-files.js'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { requireUser } from '../lib/auth.js'
import { ApiError, badRequest, forbidden, replyError } from '../lib/http.js'
import { audit } from '../lib/audit.js'
import { getResourceRow, parseResourceConfig, userCanAccessChannel } from '../lib/resources.js'
import { startSession } from '../services/sessions.js'
import { fileRootPath, listFiles, downloadFile, uploadFileToDir, makeDirectory, deletePath, renamePath } from '../services/files.js'
import { storageRootPath, listStorage, storageDownload, storageUpload, storageMkdir, storageDelete, storageRename } from '../services/storage.js'
import { getDatabaseSchema, executeQuery, getTableRows, insertTableRow, updateTableRow, deleteTableRow } from '../services/database.js'
import { DEMO_MODE } from '../config.js'
import type { Channel, DatabaseConfig, DesktopLaunchResult, QueryResult, ServerConfig, SessionUser } from '../../shared/types.js'
import type { ResourceRow } from '../lib/resources.js'

function requireChannel(user: SessionUser, row: ResourceRow, channel: Channel): void {
  if (!userCanAccessChannel(user, row, channel)) {
    throw forbidden(`你没有被授权使用该资源的「${channel === 'desktop' ? '图形会话' : channel === 'shell' ? '命令行会话' : '文件管理'}」`, 'channel_forbidden')
  }
}

export function databaseScope(user: SessionUser, row: ResourceRow, requested?: string, write = false) {
  const cfg = parseResourceConfig(row) as DatabaseConfig
  if (user.role === 'admin' || cfg.memberFullAccess === true) return { readOnly: false, database: requested }
  if (write) throw forbidden('当前资源仅允许浏览表数据')
  if (!cfg.database || (requested && requested !== cfg.database)) throw forbidden('仅允许浏览管理员指定的数据库')
  return { readOnly: true, database: cfg.database }
}

// Members navigate a virtual filesystem rooted at the configured directory.
function filePaths(row: ResourceRow, user: SessionUser) {
  const root = user.role === 'admin' ? '/' : row.type === 'storage' ? storageRootPath(row) : fileRootPath(row)
  const prefix = root === '/' ? '' : root
  function remote(input = '') {
    if (!prefix) return input
    const segments = input.replace(/\\/g, '/').split('/')
    if (segments.some((segment) => segment.trim() === '..')) throw forbidden('路径超出根目录范围')
    return [prefix, ...segments.filter((part) => part && part !== '.')].join('/')
  }
  function visible(path: string) {
    if (!prefix) return path
    if (path === root) return '/'
    if (!path.startsWith(prefix + '/')) throw forbidden('路径超出根目录范围')
    return path.slice(prefix.length)
  }
  return { remote, visible, virtual: !!prefix }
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
    throw badRequest('上传请求无效')
  }
  if (!part) throw badRequest('未接收到上传文件')
  try {
    const buffer = await part.toBuffer()
    return { filename: String(part.filename || ''), buffer }
  } catch (err: any) {
    if (err?.code === 'FST_REQ_FILE_TOO_LARGE' || /File too large/i.test(String(err?.message))) {
      throw new ApiError(413, '文件超过单次上传大小限制（50MB）', 'file_too_large')
    }
    throw badRequest('读取上传文件失败')
  }
}

export async function connectorRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/connect/desktop/:id', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const row = getResourceRow(id, user)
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

  const pool = new FileSessionPool()
  app.addHook('onClose', async () => pool.shutdown())

  function fileResource(req: FastifyRequest, id: string, user: SessionUser): FileResource {
    const row = getResourceRow(id, user)
    requireChannel(user, row, 'files')
    const { view } = req.query as { view?: string }
    if (!view || !req.sessionTokenHash) return { ...row, operatorName: user.name }
    if (typeof view !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(view)) throw badRequest('无效的文件会话')
    return { ...row, operatorName: user.name, fileScope: { pool, hash: req.sessionTokenHash, view } }
  }

  app.post('/api/files/:id/disconnect', async (req, reply) => {
    requireUser(req)
    const { id } = req.params as { id: string }
    const { view } = req.query as { view?: string }
    if (req.sessionTokenHash && typeof view === 'string') pool.disconnect(req.sessionTokenHash, id, view)
    return reply.code(204).send()
  })

  app.get('/api/files/:id/list', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path } = req.query as { path?: string }
      const row = fileResource(req, id, user)
      const paths = filePaths(row, user)
      const listing = await listFiles(row, paths.remote(path))
      listing.path = paths.visible(listing.path)
      for (const entry of listing.entries) entry.path = paths.visible(entry.path)
      return reply.send(listing)
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/files/:id/upload', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path } = req.query as { path?: string }
      const row = fileResource(req, id, user)
      const { filename, buffer } = await readUpload(req)
      const paths = filePaths(row, user)
      const entry = await uploadFileToDir(row, paths.remote(path), filename, buffer)
      entry.path = paths.visible(entry.path)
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
      const row = fileResource(req, id, user)
      const file = await downloadFile(row, filePaths(row, user).remote(path))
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
      const row = fileResource(req, id, user)
      const paths = filePaths(row, user)
      const entry = await makeDirectory(row, paths.remote(path))
      entry.path = paths.visible(entry.path)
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
      const row = fileResource(req, id, user)
      await deletePath(row, filePaths(row, user).remote(path))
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
      const row = fileResource(req, id, user)
      const paths = filePaths(row, user)
      await renamePath(row, paths.remote(from), paths.remote(to))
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
      const row = getResourceRow(id, user)
      requireChannel(user, row, 'files')
      const paths = filePaths(row, user)
      const listing = await listStorage(row, paths.remote(path))
      listing.path = paths.visible(listing.path)
      if (paths.virtual) delete listing.buckets
      for (const entry of listing.entries) entry.path = paths.visible(entry.path)
      return reply.send(listing)
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/storage/:id/upload', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { path } = req.query as { path?: string }
      const row = getResourceRow(id, user)
      requireChannel(user, row, 'files')
      const { filename, buffer } = await readUpload(req)
      const paths = filePaths(row, user)
      const entry = await storageUpload(row, paths.remote(path), filename, buffer)
      entry.path = paths.visible(entry.path)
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
      const row = getResourceRow(id, user)
      requireChannel(user, row, 'files')
      const file = await storageDownload(row, filePaths(row, user).remote(path))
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
      const row = getResourceRow(id, user)
      requireChannel(user, row, 'files')
      const paths = filePaths(row, user)
      const entry = await storageMkdir(row, paths.remote(path))
      entry.path = paths.visible(entry.path)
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
      const row = getResourceRow(id, user)
      requireChannel(user, row, 'files')
      await storageDelete(row, filePaths(row, user).remote(path), type === 'dir')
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
      const row = getResourceRow(id, user)
      requireChannel(user, row, 'files')
      const paths = filePaths(row, user)
      await storageRename(row, paths.remote(from), paths.remote(to), type === 'dir')
      audit(req, { action: 'storage.rename', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `移动 ${from} → ${to}` })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // -------------------------------------------------------------------------
  // 数据库（MySQL · SQL 命令行 + 可视化编辑）
  // -------------------------------------------------------------------------
  const dbName = (value: unknown): string | undefined => {
    if (value === undefined || value === null || value === '') return undefined
    const name = String(value)
    if (!/^[\w$-]{1,64}$/.test(name)) throw badRequest('数据库名称不合法')
    return name
  }
  const tableName = (value: unknown): string => {
    const name = String(value || '').trim()
    if (!name || name.length > 128 || /[\u0000-\u001f]/.test(name)) throw badRequest('数据表名称无效')
    return name
  }
  const positiveInt = (value: unknown, fallback: number, max: number): number => {
    const n = Number(value)
    if (!Number.isFinite(n) || n < 0) return fallback
    return Math.min(max, Math.floor(n))
  }

  app.get('/api/db/:id/schema', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { database } = req.query as { database?: string }
      const row = getResourceRow(id, user)
      requireChannel(user, row, 'sql')
      const scope = databaseScope(user, row, dbName(database))
      const schema = await getDatabaseSchema(row, scope.database, scope.readOnly)
      return reply.send(scope.readOnly ? { ...schema, readOnly: true, databases: [scope.database] } : schema)
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/db/:id/query', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const { sql, database } = (req.body || {}) as { sql?: string; database?: string }
      if (!sql || !String(sql).trim()) throw badRequest('请输入 SQL 语句')
      const row = getResourceRow(id, user)
      requireChannel(user, row, 'sql')
      databaseScope(user, row, undefined, true)
      const results: QueryResult[] = await executeQuery(row, String(sql), dbName(database))
      const last = results[results.length - 1]
      const totalRows = results.reduce((a, r) => a + r.rowCount, 0)
      const totalMs = Math.round(results.reduce((a, r) => a + r.durationMs, 0))
      audit(req, {
        action: 'db.query',
        category: 'session',
        targetType: 'resource',
        targetId: row.id,
        targetName: row.name,
        detail: `执行 ${last?.command || 'SQL'} · ${totalRows > 0 ? `返回 ${totalRows} 行` : `影响 ${results.reduce((a, r) => a + (r.affectedRows || 0), 0)} 行`} · ${totalMs}ms`,
      })
      return reply.send({ results, database: database || (parseResourceConfig(row) as DatabaseConfig).database || '' })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.get('/api/db/:id/rows', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const q = req.query as { table?: string; database?: string; limit?: string; offset?: string }
      const row = getResourceRow(id, user)
      requireChannel(user, row, 'sql')
      const table = tableName(q.table)
      const data = await getTableRows(row, table, {
        database: databaseScope(user, row, dbName(q.database)).database,
        limit: positiveInt(q.limit, 50, 200) || 50,
        offset: positiveInt(q.offset, 0, 10_000_000),
      })
      return reply.send(data)
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/db/:id/rows', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const body = (req.body || {}) as { table?: string; database?: string; values?: Record<string, unknown> }
      const row = getResourceRow(id, user)
      requireChannel(user, row, 'sql')
      databaseScope(user, row, undefined, true)
      const table = tableName(body.table)
      const result = await insertTableRow(row, table, body.values, dbName(body.database))
      audit(req, { action: 'db.row.insert', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `新增数据行 · 表 ${table} · ${result.affectedRows} 行` })
      return reply.send(result)
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.patch('/api/db/:id/rows', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const body = (req.body || {}) as { table?: string; database?: string; pk?: Record<string, unknown>; values?: Record<string, unknown> }
      const row = getResourceRow(id, user)
      requireChannel(user, row, 'sql')
      databaseScope(user, row, undefined, true)
      const table = tableName(body.table)
      const result = await updateTableRow(row, table, body.pk, body.values, dbName(body.database))
      audit(req, { action: 'db.row.update', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `更新数据行 · 表 ${table} · ${result.affectedRows} 行` })
      return reply.send(result)
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/db/:id/rows/delete', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const body = (req.body || {}) as { table?: string; database?: string; pk?: Record<string, unknown> }
      const row = getResourceRow(id, user)
      requireChannel(user, row, 'sql')
      databaseScope(user, row, undefined, true)
      const table = tableName(body.table)
      const result = await deleteTableRow(row, table, body.pk, dbName(body.database))
      audit(req, { action: 'db.row.delete', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `删除数据行 · 表 ${table} · ${result.affectedRows} 行` })
      return reply.send(result)
    } catch (err) {
      return replyError(reply, err)
    }
  })
}
