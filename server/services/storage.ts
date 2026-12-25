import { Readable } from 'node:stream'
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { XMLParser } from 'fast-xml-parser'
import { DEMO_MODE } from '../config.js'
import { ApiError, badRequest, forbidden, notFound } from '../lib/http.js'
import { parseResourceConfig } from '../lib/resources.js'
import { getVaultSecret, requireVaultSecret } from './vault.js'
import { baseName, childPath, demoDelete, demoDirectories, demoList, demoMkdir, demoRead, demoRename, demoStat, demoWrite, normalizePath, safeFileName } from './demo-fs.js'
import type { FileListing, ResourceFileEntry, StorageConfig } from '../../shared/types.js'
import type { ResourceRow } from '../lib/resources.js'

function isDemo(row: ResourceRow): boolean {
  return !!row.is_demo && DEMO_MODE
}

function friendlyStorageError(provider: string, err: unknown): ApiError {
  if (err instanceof ApiError) return err
  const anyErr = err as any
  const name = anyErr?.name || anyErr?.Code || ''
  const msg = err instanceof Error ? err.message : String(err || '')
  if (name === 'NoSuchKey' || name === 'NotFound' || /NoSuchKey|404/.test(msg)) return new ApiError(404, '对象或路径不存在', 'storage_not_found')
  if (name === 'InvalidAccessKeyId' || name === 'SignatureDoesNotMatch' || /credential|signature/i.test(msg)) return new ApiError(502, `${provider} 认证失败，请检查存储池密钥`, 'storage_auth_failed')
  if (name === 'AccessDenied' || /AccessDenied|403/.test(msg)) return new ApiError(502, `${provider} 拒绝访问：凭据权限不足`, 'storage_access_denied')
  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|network/i.test(msg)) return new ApiError(502, `${provider} 无法连接`, 'storage_network_error')
  return new ApiError(502, `${provider} 操作失败`, 'storage_error')
}

// ---------------------------------------------------------------------------
// S3
// ---------------------------------------------------------------------------
interface S3Ctx {
  client: S3Client
  cfg: StorageConfig
}

function s3Context(row: ResourceRow): S3Ctx {
  const cfg = parseResourceConfig(row) as StorageConfig
  const secret = requireVaultSecret(row.id, 'storage')
  const creds = secret.payload || {}
  const client = new S3Client({
    region: cfg.region || 'us-east-1',
    endpoint: cfg.endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: String(creds.accessKeyId || ''),
      secretAccessKey: String(creds.secretAccessKey || ''),
      sessionToken: creds.sessionToken ? String(creds.sessionToken) : undefined,
    },
    maxAttempts: 2,
  })
  return { client, cfg }
}

function splitS3Path(path: string): { bucket: string; key: string } {
  const parts = path.split('/').filter(Boolean)
  const bucket = parts.shift() || ''
  return { bucket, key: parts.join('/') }
}

function encodeCopySource(bucket: string, key: string): string {
  return `${encodeURIComponent(bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`
}

async function s3Buckets(ctx: S3Ctx): Promise<{ name: string; createdAt?: string }[]> {
  try {
    const res = await ctx.client.send(new ListBucketsCommand({}))
    let buckets = (res.Buckets || []).map((b) => ({ name: b.Name || '', createdAt: b.CreationDate?.toISOString() })).filter((b) => b.name)
    if (ctx.cfg.bucket) buckets = buckets.filter((b) => b.name === ctx.cfg.bucket)
    return buckets
  } catch (err) {
    // 部分 S3 兼容服务禁止 ListBuckets，配置了默认 Bucket 时直接使用它。
    if (ctx.cfg.bucket) return [{ name: ctx.cfg.bucket }]
    throw friendlyStorageError('S3', err)
  }
}

async function s3ListObjectsAll(ctx: S3Ctx, bucket: string, prefix: string) {
  const dirs: string[] = []
  const files: any[] = []
  let token: string | undefined
  for (let page = 0; page < 8; page++) {
    const res = await ctx.client.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, Delimiter: '/', ContinuationToken: token, MaxKeys: 1000 }),
    )
    for (const cp of res.CommonPrefixes || []) if (cp.Prefix) dirs.push(cp.Prefix)
    for (const obj of res.Contents || []) if (obj.Key && obj.Key !== prefix) files.push(obj)
    if (!res.IsTruncated || !res.NextContinuationToken) break
    token = res.NextContinuationToken
  }
  return { dirs, files }
}

async function s3List(ctx: S3Ctx, path: string): Promise<FileListing> {
  if (path === '/') return { path: '/', entries: [], buckets: await s3Buckets(ctx), protocol: 's3', demo: false }
  const { bucket, key } = splitS3Path(path)
  const prefix = key ? (key.endsWith('/') ? key : key + '/') : ''
  const { dirs, files } = await s3ListObjectsAll(ctx, bucket, prefix)
  const entries: ResourceFileEntry[] = []
  for (const d of dirs) entries.push({ name: baseName(d.replace(/\/+$/, '')), path: `/${bucket}/${d.replace(/\/+$/, '')}`, type: 'dir', size: 0 })
  for (const obj of files) {
    const objKey = String(obj.Key)
    if (objKey.endsWith('/')) continue
    entries.push({
      name: baseName('/' + objKey),
      path: `/${bucket}/${objKey}`,
      type: 'file',
      size: Number(obj.Size || 0),
      modifiedAt: obj.LastModified ? new Date(obj.LastModified).toISOString() : null,
      etag: obj.ETag,
      storageClass: obj.StorageClass,
    })
  }
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh-CN') : a.type === 'dir' ? -1 : 1))
  return { path: `/${bucket}${key ? '/' + key : ''}`, entries, protocol: 's3', demo: false }
}

// ---------------------------------------------------------------------------
// WebDAV
// ---------------------------------------------------------------------------
interface DavCtx {
  endpoint: URL
  endpointPath: string
  cfg: StorageConfig
  headers: Record<string, string>
}

function davContext(row: ResourceRow): DavCtx {
  const cfg = parseResourceConfig(row) as StorageConfig
  const endpoint = new URL(cfg.endpoint)
  const endpointPath = endpoint.pathname.replace(/\/+$/, '')
  const headers: Record<string, string> = { 'User-Agent': 'Jump-WebDAV/1.0' }
  const secret = getVaultSecret(row.id, 'storage')
  if (secret?.kind === 'basic' && secret.payload.username) {
    headers.Authorization = 'Basic ' + Buffer.from(`${secret.payload.username}:${secret.payload.password || ''}`).toString('base64')
  }
  return { endpoint, endpointPath, cfg, headers }
}

function davRoot(cfg: StorageConfig): string {
  const bp = (cfg.basePath || '').replace(/\/+$/, '')
  return normalizePath(bp || '/', '/')
}

function davPath(cfg: StorageConfig, input?: string): string {
  const root = davRoot(cfg)
  const p = normalizePath(input || root, root)
  if (root !== '/' && !(p === root || p.startsWith(root + '/'))) throw forbidden('路径超出存储池根目录范围')
  return p
}

function davUrl(ctx: DavCtx, path: string, trailingSlash = false): URL {
  const u = new URL(ctx.endpoint.toString())
  u.pathname = ctx.endpointPath + '/' + path.split('/').filter(Boolean).map(encodeURIComponent).join('/') + (trailingSlash ? '/' : '')
  if (u.pathname === '') u.pathname = '/'
  u.search = ''
  return u
}

async function davRequest(ctx: DavCtx, method: string, path: string, init: { headers?: Record<string, string>; body?: any; trailingSlash?: boolean } = {}): Promise<Response> {
  try {
    return await fetch(davUrl(ctx, path, init.trailingSlash).toString(), {
      method,
      headers: { ...ctx.headers, ...(init.headers || {}) },
      body: init.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    })
  } catch (err) {
    throw friendlyStorageError('WebDAV', err)
  }
}

function davAssert(res: Response, action: string): void {
  if (res.status === 401 || res.status === 403) throw new ApiError(502, `WebDAV ${action}被拒绝：认证失败或权限不足`, 'webdav_auth_failed')
  if (res.status === 404) throw new ApiError(404, 'WebDAV 路径不存在', 'storage_not_found')
}

async function davList(ctx: DavCtx, path: string): Promise<FileListing> {
  const res = await davRequest(ctx, 'PROPFIND', path, {
    headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
    body: `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getetag/></d:prop></d:propfind>`,
  })
  if (res.status === 404) throw new ApiError(404, 'WebDAV 根目录不存在，请检查基础路径配置', 'storage_not_found')
  if (!res.ok && res.status !== 207) {
    davAssert(res, '目录读取')
    throw new ApiError(502, `WebDAV 返回 HTTP ${res.status}`, 'webdav_error')
  }
  const xml = await res.text()
  const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false })
  const doc: any = parser.parse(xml)
  const rawResponses = doc?.multistatus?.response
  const responses: any[] = Array.isArray(rawResponses) ? rawResponses : rawResponses ? [rawResponses] : []
  const entries: ResourceFileEntry[] = []
  const selfNorm = path.replace(/\/+$/, '') || '/'
  for (const r of responses) {
    const hrefRaw = String(typeof r.href === 'object' ? r.href?.['#text'] || '' : r.href || '')
    if (!hrefRaw) continue
    let hrefPath = hrefRaw
    try {
      hrefPath = decodeURIComponent(new URL(hrefRaw, ctx.endpoint).pathname)
    } catch {
      /* keep raw */
    }
    if (hrefPath.length > 1) hrefPath = hrefPath.replace(/\/+$/, '')
    let virtualPath = hrefPath
    if (ctx.endpointPath && hrefPath.startsWith(ctx.endpointPath)) virtualPath = hrefPath.slice(ctx.endpointPath.length) || '/'
    virtualPath = normalizePath(virtualPath, '/')
    if (virtualPath === selfNorm) continue
    const propstats: any[] = Array.isArray(r.propstat) ? r.propstat : r.propstat ? [r.propstat] : []
    const okPs = propstats.find((p) => String(p.status || '').includes('200')) || propstats[0]
    const prop = okPs?.prop || {}
    const rt = prop.resourcetype
    const isDir = !!rt && typeof rt === 'object' && 'collection' in rt
    const name = baseName(virtualPath)
    if (!name || name === '/') continue
    const modified = prop.getlastmodified ? new Date(String(prop.getlastmodified)) : null
    entries.push({
      name,
      path: childPath(path, name),
      type: isDir ? 'dir' : 'file',
      size: isDir ? 0 : Number(prop.getcontentlength || 0),
      modifiedAt: modified && !Number.isNaN(modified.getTime()) ? modified.toISOString() : null,
      etag: prop.getetag ? String(prop.getetag) : undefined,
    })
  }
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh-CN') : a.type === 'dir' ? -1 : 1))
  return { path, entries, protocol: 'webdav', demo: false }
}

// ---------------------------------------------------------------------------
// Shared storage operations
// ---------------------------------------------------------------------------
export function storageRootPath(row: ResourceRow): string {
  if (row.type !== 'storage') throw badRequest('该资源不是存储池')
  return resolveStoragePath(parseResourceConfig(row) as StorageConfig)
}

function resolveStoragePath(cfg: StorageConfig, rawPath?: string): string {
  if (cfg.protocol === 'webdav') return davPath(cfg, rawPath)
  if (!rawPath) return cfg.bucket ? `/${cfg.bucket}` : '/'
  const p = normalizePath(rawPath, '/')
  if (p === '/') return '/'
  if (cfg.bucket) {
    const root = `/${cfg.bucket}`
    if (!(p === root || p.startsWith(root + '/'))) throw forbidden('该存储池仅允许访问配置的 Bucket')
  }
  return p
}

function s3Target(path: string): { bucket: string; key: string } {
  const parts = path.split('/').filter(Boolean)
  if (parts.length < 1) throw badRequest('缺少 Bucket 或对象路径')
  return { bucket: parts[0], key: parts.slice(1).join('/') }
}

async function demoBuckets(row: ResourceRow, cfg: StorageConfig): Promise<{ name: string }[]> {
  try {
    return demoDirectories(row.id, '/')
      .map((d) => ({ name: d.name }))
      .filter((b) => !cfg.bucket || b.name === cfg.bucket)
  } catch {
    return []
  }
}

export async function listStorage(row: ResourceRow, rawPath?: string): Promise<FileListing> {
  if (row.type !== 'storage') throw badRequest('该资源不是存储池')
  const cfg = parseResourceConfig(row) as StorageConfig
  const path = resolveStoragePath(cfg, rawPath)
  if (isDemo(row)) {
    if (cfg.protocol === 's3') {
      const buckets = await demoBuckets(row, cfg)
      if (path === '/') return { path: '/', entries: [], buckets, protocol: 's3', demo: true }
      return { path, entries: demoList(row.id, path), buckets, protocol: 's3', demo: true }
    }
    return { path, entries: demoList(row.id, path), protocol: 'webdav', demo: true }
  }
  if (cfg.protocol === 's3') {
    if (path === '/') return { path: '/', entries: [], buckets: await s3Buckets(s3Context(row)), protocol: 's3', demo: false }
    return await s3List(s3Context(row), path)
  }
  return await davList(davContext(row), path)
}

export async function storageDownload(row: ResourceRow, rawPath: string): Promise<{ name: string; stream: Readable; size?: number }> {
  if (row.type !== 'storage') throw badRequest('该资源不是存储池')
  const cfg = parseResourceConfig(row) as StorageConfig
  const path = resolveStoragePath(cfg, rawPath)
  if (path === '/') throw badRequest('无效的文件路径')
  if (isDemo(row)) {
    const file = demoRead(row.id, path)
    return { name: file.name, stream: Readable.from(file.content), size: file.size }
  }
  if (cfg.protocol === 's3') {
    const ctx = s3Context(row)
    const { bucket, key } = s3Target(path)
    if (!key) throw badRequest('无效的对象路径')
    try {
      const res = await ctx.client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
      const data = Buffer.from(await (res.Body as any).transformToByteArray())
      return { name: baseName(key), stream: Readable.from(data), size: data.length }
    } catch (err) {
      throw friendlyStorageError('S3', err)
    }
  }
  const ctx = davContext(row)
  const res = await davRequest(ctx, 'GET', path)
  if (res.status === 404) throw new ApiError(404, '对象不存在', 'storage_not_found')
  if (!res.ok) {
    davAssert(res, '下载')
    throw new ApiError(502, `WebDAV 下载失败（HTTP ${res.status}）`, 'webdav_error')
  }
  const data = Buffer.from(await res.arrayBuffer())
  return { name: baseName(path), stream: Readable.from(data), size: data.length }
}

export async function storageUpload(row: ResourceRow, rawDir: string, rawName: string, data: Buffer): Promise<ResourceFileEntry> {
  if (row.type !== 'storage') throw badRequest('该资源不是存储池')
  const cfg = parseResourceConfig(row) as StorageConfig
  const dir = resolveStoragePath(cfg, rawDir || undefined)
  const name = safeFileName(rawName)
  if (cfg.protocol === 's3' && dir === '/') throw badRequest('请先进入一个 Bucket 再上传')
  const target = childPath(dir, name)
  if (isDemo(row)) {
    const st = demoStat(row.id, dir)
    if (st.type !== 'dir') throw badRequest('上传目标不是目录')
    return demoWrite(row.id, target, data)
  }
  if (cfg.protocol === 's3') {
    const ctx = s3Context(row)
    const { bucket, key } = s3Target(dir)
    const objectKey = key ? key.replace(/\/+$/, '') + '/' + name : name
    try {
      await ctx.client.send(new PutObjectCommand({ Bucket: bucket, Key: objectKey, Body: data }))
    } catch (err) {
      throw friendlyStorageError('S3', err)
    }
    return { name, path: `/${bucket}/${objectKey}`, type: 'file', size: data.length, modifiedAt: new Date().toISOString() }
  }
  const ctx = davContext(row)
  const res = await davRequest(ctx, 'PUT', target, { body: data, headers: { 'Content-Type': 'application/octet-stream' } })
  if (!res.ok && res.status !== 201 && res.status !== 204) {
    davAssert(res, '上传')
    throw new ApiError(502, `WebDAV 上传失败（HTTP ${res.status}）`, 'webdav_error')
  }
  return { name, path: target, type: 'file', size: data.length, modifiedAt: new Date().toISOString() }
}

export async function storageMkdir(row: ResourceRow, rawPath: string): Promise<ResourceFileEntry> {
  if (row.type !== 'storage') throw badRequest('该资源不是存储池')
  const cfg = parseResourceConfig(row) as StorageConfig
  const path = resolveStoragePath(cfg, rawPath)
  if (path === resolveStoragePath(cfg)) throw badRequest('该目录已存在')
  if (cfg.protocol === 's3' && s3Target(path).key === '') throw badRequest('请先进入一个 Bucket 再创建目录')
  if (isDemo(row)) {
    demoMkdir(row.id, path)
    return { name: baseName(path), path, type: 'dir', size: 0, modifiedAt: new Date().toISOString() }
  }
  if (cfg.protocol === 's3') {
    const { bucket, key } = s3Target(path)
    try {
      await s3Context(row).client.send(new PutObjectCommand({ Bucket: bucket, Key: key.replace(/\/+$/, '') + '/', Body: Buffer.alloc(0) }))
    } catch (err) {
      throw friendlyStorageError('S3', err)
    }
    return { name: baseName(path), path, type: 'dir', size: 0, modifiedAt: new Date().toISOString() }
  }
  const res = await davRequest(davContext(row), 'MKCOL', path)
  if (![201, 204, 405].includes(res.status)) {
    davAssert(res, '创建目录')
    throw new ApiError(502, `WebDAV 创建目录失败（HTTP ${res.status}）`, 'webdav_error')
  }
  return { name: baseName(path), path, type: 'dir', size: 0, modifiedAt: new Date().toISOString() }
}

export async function storageDelete(row: ResourceRow, rawPath: string, isDir?: boolean): Promise<void> {
  if (row.type !== 'storage') throw badRequest('该资源不是存储池')
  const cfg = parseResourceConfig(row) as StorageConfig
  const root = resolveStoragePath(cfg)
  const path = resolveStoragePath(cfg, rawPath)
  if (path === root || path === '/') throw forbidden('不能删除存储池根目录')
  if (cfg.protocol === 's3' && s3Target(path).key === '') throw forbidden('不能删除 Bucket')
  if (isDemo(row)) {
    demoDelete(row.id, path, cfg.protocol === 's3' ? '/' : root)
    return
  }
  if (cfg.protocol === 's3') {
    const ctx = s3Context(row)
    const { bucket, key } = s3Target(path)
    try {
      if (isDir) {
        const keys: { Key: string }[] = []
        let token: string | undefined
        for (let page = 0; page < 8; page++) {
          const res = await ctx.client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: key.replace(/\/+$/, '') + '/', ContinuationToken: token }))
          for (const obj of res.Contents || []) if (obj.Key) keys.push({ Key: obj.Key })
          if (!res.IsTruncated || !res.NextContinuationToken) break
          token = res.NextContinuationToken
        }
        for (let i = 0; i < keys.length; i += 1000) {
          await ctx.client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.slice(i, i + 1000), Quiet: true } }))
        }
      } else {
        await ctx.client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
      }
    } catch (err) {
      throw friendlyStorageError('S3', err)
    }
    return
  }
  const res = await davRequest(davContext(row), 'DELETE', path, { trailingSlash: !!isDir })
  if (!res.ok && res.status !== 204) {
    davAssert(res, '删除')
    throw new ApiError(502, `WebDAV 删除失败（HTTP ${res.status}）`, 'webdav_error')
  }
}

export async function storageRename(row: ResourceRow, rawFrom: string, rawTo: string, isDir?: boolean): Promise<void> {
  if (row.type !== 'storage') throw badRequest('该资源不是存储池')
  const cfg = parseResourceConfig(row) as StorageConfig
  const root = resolveStoragePath(cfg)
  const from = resolveStoragePath(cfg, rawFrom)
  const to = resolveStoragePath(cfg, rawTo)
  if (from === root || from === '/') throw forbidden('不能移动存储池根目录')
  if (from === to) return
  if (cfg.protocol === 's3' && (s3Target(from).key === '' || s3Target(to).key === '')) throw forbidden('不能移动 Bucket')
  if (isDemo(row)) {
    demoRename(row.id, from, to, cfg.protocol === 's3' ? '/' : root)
    return
  }
  if (cfg.protocol === 's3') {
    const ctx = s3Context(row)
    const src = s3Target(from)
    const dst = s3Target(to)
    if (src.bucket !== dst.bucket) throw badRequest('不支持跨 Bucket 移动对象')
    const copyOne = async (fromKey: string, toKey: string) => {
      await ctx.client.send(new CopyObjectCommand({ Bucket: src.bucket, Key: toKey, CopySource: encodeCopySource(src.bucket, fromKey) }))
      await ctx.client.send(new DeleteObjectCommand({ Bucket: src.bucket, Key: fromKey }))
    }
    try {
      if (isDir) {
        const prefix = src.key.replace(/\/+$/, '') + '/'
        const dstKey = dst.key.replace(/\/+$/, '') + '/'
        const keys: string[] = []
        let token: string | undefined
        for (let page = 0; page < 8; page++) {
          const res = await ctx.client.send(new ListObjectsV2Command({ Bucket: src.bucket, Prefix: prefix, ContinuationToken: token }))
          for (const obj of res.Contents || []) if (obj.Key) keys.push(obj.Key)
          if (!res.IsTruncated || !res.NextContinuationToken) break
          token = res.NextContinuationToken
        }
        for (const k of keys) await copyOne(k, dstKey + k.slice(prefix.length))
      } else {
        await copyOne(src.key, dst.key)
      }
    } catch (err) {
      throw friendlyStorageError('S3', err)
    }
    return
  }
  const ctx = davContext(row)
  const destination = davUrl(ctx, to, !!isDir).toString()
  const res = await davRequest(ctx, 'MOVE', from, { headers: { Destination: destination, Overwrite: 'F' }, trailingSlash: !!isDir })
  if (!res.ok && res.status !== 201 && res.status !== 204) {
    davAssert(res, '移动')
    throw new ApiError(502, `WebDAV 移动失败（HTTP ${res.status}）`, 'webdav_error')
  }
}
