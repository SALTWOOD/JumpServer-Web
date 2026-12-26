import { zstdDecompressSync } from 'node:zlib'
import { ApiError, badRequest, forbidden } from '../lib/http.js'
import type { ResourceRow } from '../lib/resources.js'
import { resolveSessionHash } from '../lib/auth.js'
import { getResourceRow, userCanAccessChannel, getEffectiveAccess } from '../lib/resources.js'
import type { FileListing, ResourceFileEntry, ServerConfig } from '../../shared/types.js'
import { DEMO_MODE } from '../config.js'
import { resolveRustDeskEndpoint, resolveRustDeskPassword, rustDeskDebugLogger } from './rustdesk/config.js'
import { connectRustDesk, type RdMessage, type RustDeskSession } from './rustdesk/session.js'

const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
const UPLOAD_BLOCK = 64 * 1024

let jobSeq = Math.floor(Math.random() * 100000) + 1
function nextJobId(): number {
  jobSeq = jobSeq >= 2000000000 ? 1 : jobSeq + 1
  return jobSeq
}

// 虚拟路径：Windows 盘符映射为 /C:，发送给对端时转回 C:/。

export function rdVirtualRoot(cfg: ServerConfig): string {
  let raw = String(cfg.files?.rootPath || '').trim().replace(/\\/g, '/')
  if (!raw) return '/'
  if (/^[A-Za-z]:(?:\/|$)/.test(raw)) {
    raw = '/' + raw
  }
  if (!raw.startsWith('/')) raw = '/' + raw
  raw = raw.replace(/\/+/g, '/')
  if (raw.length > 1) raw = raw.replace(/\/+$/, '')
  return raw
}

function normalizeVirtual(root: string, input?: string): string {
  const raw = String(input || root || '/').replace(/\\/g, '/').trim()
  if (raw.includes('\0')) throw badRequest('路径包含非法字符')
  const parts: string[] = []
  for (const seg of raw.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length) parts.pop()
      continue
    }
    parts.push(seg)
  }
  let p = '/' + parts.join('/')
  if (p.length > 1) p = p.replace(/\/+$/, '')
  if (root !== '/' && p !== root && !p.startsWith(root + '/')) {
    throw forbidden('路径超出文件管理根目录范围')
  }
  return p
}

/** Translate a virtual path to the path string sent to the RustDesk peer. */
function toRemotePath(vpath: string): string {
  if (/^\/[A-Za-z]:$/.test(vpath)) return vpath.slice(1) + '/'
  if (/^\/[A-Za-z]:\//.test(vpath)) return vpath.slice(1)
  return vpath || '/'
}

function virtualJoin(base: string, name: string, isDrive: boolean): string {
  if (isDrive) return '/' + name.replace(/^\/+/, '').replace(/\/+$/, '')
  const b = base === '/' ? '' : base.replace(/\/+$/, '')
  return `${b}/${name}`
}

// ---------------------------------------------------------------------- error mapping

function mapPeerFileError(err: any): ApiError {
  const raw = String(err?.error || err?.message || err || '未知错误')
  const low = raw.toLowerCase()
  let message = raw
  if (/no such file|not found|os error 2|does not exist/.test(low)) message = '文件或目录不存在'
  else if (/permission denied|access is denied|os error 5|os error 13|not permitted|operation not permitted/.test(low)) message = '目标主机拒绝了该文件操作（权限不足）'
  else if (/already exists|os error 17/.test(low)) message = '目标位置已存在同名文件或目录'
  else if (/directory not empty|os error 39/.test(low)) message = '目录不为空，无法删除'
  else if (/not a directory|os error 20/.test(low)) message = '目标不是目录'
  else if (/is a directory|os error 21/.test(low)) message = '目标是一个目录，不能按文件处理'
  else message = '远程文件操作失败'
  if (message === '文件或目录不存在') return new ApiError(404, message, 'files_not_found')
  if (message.includes('权限')) return new ApiError(403, message, 'files_forbidden')
  if (message.includes('已存在') || message.includes('不为空') || message.includes('不是目录') || message.includes('是一个目录')) {
    return new ApiError(400, message, 'files_invalid')
  }
  return new ApiError(502, `RustDesk 文件操作失败：${message}`, 'files_bridge_error')
}

// ---------------------------------------------------------------------- low-level file-response client

class RdFileClient {
  client: RustDeskSession
  private queue: RdMessage[] = []
  private receiving = false
  private waiters: { resolve: (m: RdMessage) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }[] = []
  private closedReason = ''
  private unsubMessage: () => void
  private unsubClose: () => void

  constructor(session: RustDeskSession) {
    this.client = session
    this.unsubMessage = session.onMessage((m) => this.onMessage(m))
    this.unsubClose = session.onClose((reason) => this.failAll(reason || 'RustDesk 连接已断开'))
  }

  dispose(): void {
    this.failAll('文件会话已关闭')
    this.queue.length = 0
    try {
      this.unsubMessage()
      this.unsubClose()
    } catch {
      /* ignore */
    }
    this.client.close('文件操作结束')
  }

  private failAll(reason: string): void {
    if (!this.closedReason) this.closedReason = reason || 'RustDesk 连接已断开'
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer)
      w.reject(new ApiError(502, `RustDesk 文件传输连接已中断`, 'files_bridge_closed'))
    }
  }

  private onMessage(m: RdMessage): void {
    if (m.misc?.close_reason) {
      this.failAll(String(m.misc.close_reason))
      return
    }
    if (!this.receiving || (!m.file_response && !m.file_action)) return
    const w = this.waiters.shift()
    if (w) {
      clearTimeout(w.timer)
      w.resolve(m)
    } else {
      this.queue.push(m)
      if (this.queue.length > 4000) this.queue.shift()
    }
  }

  next(timeoutMs: number, label: string): Promise<RdMessage> {
    const queued = this.queue.shift()
    if (queued) return Promise.resolve(queued)
    if (this.closedReason) return Promise.reject(new ApiError(502, `RustDesk 文件传输连接已中断`, 'files_bridge_closed'))
    return new Promise<RdMessage>((resolve, reject) => {
      const w = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const idx = this.waiters.indexOf(w)
          if (idx >= 0) this.waiters.splice(idx, 1)
          reject(new ApiError(504, label || '等待 RustDesk 主机响应超时', 'files_bridge_timeout'))
        }, Math.max(50, timeoutMs)),
      }
      this.waiters.push(w)
    })
  }

  endOperation() {
    this.receiving = false
    this.queue.length = 0
  }

  send(action: Record<string, any>): void {
    this.receiving = true
    this.client.send({ file_action: action })
  }

  async waitDoneOrError(id: number, timeoutMs: number, label: string): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const m = await this.next(deadline - Date.now(), label)
      if (m.file_response?.error) {
        const e = m.file_response.error
        if (e.id !== undefined && Number(e.id) !== id && Number(e.id) !== -1) continue
        throw mapPeerFileError(e)
      }
      if (m.file_response?.done && Number(m.file_response.done.id) === id) return
    }
    throw new ApiError(504, label, 'files_bridge_timeout')
  }
}

// ---------------------------------------------------------------------- session plumbing

function isDemoRow(row: ResourceRow): boolean {
  return !!row.is_demo && DEMO_MODE
}

type FileScope = { pool: FileSessionPool; hash: string; view: string }
export type FileResource = ResourceRow & { operatorName?: string; fileScope?: FileScope }
type Operation<T> = (client: RdFileClient, peerPlatform: string) => Promise<T>

class FileLease {
  private client?: RdFileClient
  private abort = new AbortController()
  private tail = Promise.resolve()
  private pending = 0
  private lastUsed = Date.now()

  constructor(readonly hash: string, readonly resourceId: string, readonly version: string) {}

  valid() {
    if (this.abort.signal.aborted || this.client?.client.isClosed) return false
    if (!this.pending && Date.now() - this.lastUsed >= 5 * 60_000) return false
    try {
      const user = resolveSessionHash(this.hash)
      const row = getResourceRow(this.resourceId)
      return !!user && row.updated_at === this.version && userCanAccessChannel(user, row, 'files')
    } catch {
      return false
    }
  }

  close() {
    this.abort.abort()
    this.client?.dispose()
    this.client = undefined
  }

  async run<T>(row: FileResource, cfg: ServerConfig, fn: Operation<T>): Promise<T> {
    // ReadDir replies have no unique job ID. Serialize commands, including the first login.
    if (this.pending >= 16) throw new ApiError(429, '文件操作过多，请稍后重试', 'files_busy')
    this.pending++
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise<void>(resolve => { release = resolve })
    await previous
    try {
      if (!this.valid()) throw forbidden('文件会话已失效')
      if (!this.client) {
        this.client = await openClient(row, cfg, this.abort.signal)
        if (!this.valid()) throw forbidden('文件会话已失效')
      }
      return await fn(this.client, this.client.client.peerInfo.platform || '')
    } catch (err) {
      // Never replay a command whose completion is uncertain.
      this.close()
      throw err
    } finally {
      this.client?.endOperation()
      this.pending--
      this.lastUsed = Date.now()
      release()
    }
  }
}

export class FileSessionPool {
  private leases = new Map<string, FileLease>()
  private timer = setInterval(() => {
    for (const [key, lease] of this.leases) {
      if (!lease.valid()) this.release(key)
    }
  }, 15_000).unref()

  private release(key: string) {
    this.leases.get(key)?.close()
    this.leases.delete(key)
  }

  disconnect(hash: string, id: string, view: string) {
    this.release(JSON.stringify([hash, id, view]))
  }

  shutdown() {
    clearInterval(this.timer)
    for (const key of this.leases.keys()) this.release(key)
  }

  acquire(hash: string, row: ResourceRow, view: string) {
    const key = JSON.stringify([hash, row.id, view])
    const existing = this.leases.get(key)
    if (existing && existing.version === row.updated_at && existing.valid()) return existing
    this.release(key)
    const owned = [...this.leases.values()].filter(item => item.hash === hash)
    if (owned.length >= 8 || this.leases.size >= 256) {
      throw new ApiError(429, '文件会话过多，请关闭闲置页面', 'files_busy')
    }
    const lease = new FileLease(hash, row.id, row.updated_at)
    this.leases.set(key, lease)
    return lease
  }
}

async function withRdFiles<T>(row: FileResource, cfg: ServerConfig, fn: Operation<T>): Promise<T> {
  const scope = row.fileScope
  if (scope) return scope.pool.acquire(scope.hash, row, scope.view).run(row, cfg, fn)
  const client = await openClient(row, cfg)
  try {
    return await fn(client, client.client.peerInfo.platform || '')
  } finally {
    client.dispose()
  }
}

async function openClient(row: FileResource, cfg: ServerConfig, signal?: AbortSignal): Promise<RdFileClient> {
  if (isDemoRow(row)) throw badRequest('演示资源使用内置演示文件系统')
  if (cfg.files?.protocol !== 'rustdesk') throw badRequest('该资源未启用 RustDesk 文件传输')
  const endpoint = resolveRustDeskEndpoint(cfg, 'files')
  const password = resolveRustDeskPassword(row.id, cfg, 'files')
  if (!password) {
    throw badRequest(
      'RustDesk 文件传输需要在资源中托管访问密码（图形会话或文件通道密码），无法使用需要人工点击接受的免密模式',
      'files_password_required',
    )
  }
  const log = rustDeskDebugLogger(row.id, 'rustdesk-files')
  let session: RustDeskSession
  try {
    session = await connectRustDesk({
      endpoint,
      password,
      channel: 'files',
      operatorName: row.operatorName,
      signal,
      log,
    })
  } catch (err: any) {
    log(`[files] 连接失败：${err?.message || err}${err?.stack ? `\n${err.stack}` : ''}`)
    const code = err?.code || 'bridge_error'
    const message = 'RustDesk 文件传输连接失败'
    throw new ApiError(502, message, code)
  }
  return new RdFileClient(session)
}

// ---------------------------------------------------------------------- operations

export async function listRustDeskFiles(row: FileResource, cfg: ServerConfig, rawPath?: string): Promise<FileListing> {
  const root = rdVirtualRoot(cfg)
  const vpath = normalizeVirtual(root, rawPath)
  return withRdFiles(row, cfg, async (client, platform) => {
    const windows = /^windows/i.test(platform)
    const id = nextJobId()
    client.send({ read_dir: { path: toRemotePath(vpath), include_hidden: true } })
    const deadline = Date.now() + 20000
    while (Date.now() < deadline) {
      const m = await client.next(deadline - Date.now(), '读取远程目录超时')
      if (m.file_response?.error) throw mapPeerFileError(m.file_response.error)
      const dir = m.file_response?.dir
      if (!dir) continue
      // The response id for a plain ReadDir is normally 0; skip stale replies for other jobs.
      if (dir.id !== undefined && Number(dir.id) !== 0 && Number(dir.id) !== id) continue
      // Login can push an unsolicited home directory before our ReadDir response.
      const returned = String(dir.path || '').replace(/\\/g, '/').replace(/\/+$/, '')
      const actual = returned.startsWith('/') ? returned : '/' + returned
      const drives = windows && vpath === '/' && dir.entries?.some((entry: any) => entry.entry_type === 3)
      if (returned && !drives && (windows ? actual.toLowerCase() !== vpath.toLowerCase() : actual !== vpath)) continue
      const entries: ResourceFileEntry[] = []
      for (const e of Array.isArray(dir.entries) ? dir.entries : []) {
        let name = String(e.name || '').replace(/\\/g, '/')
        if (e.entry_type === 3) {
          if (vpath !== '/' || !/^[a-z]:\/?$/i.test(name)) continue
          name = name.slice(0, 2)
        } else if (windows && vpath === '/') continue
        if (!name || name === '.' || name === '..') continue
        if (name.includes('/')) continue // defensive: regular entries should not contain separators
        const t = Number(e.entry_type ?? 0)
        const isDir = t === 0 || t === 2 || t === 3
        const isDrive = t === 3
        entries.push({
          name,
          path: virtualJoin(vpath, name, isDrive),
          type: isDir ? 'dir' : 'file',
          size: isDir ? 0 : Number(e.size || 0),
          modifiedAt: e.modified_time ? new Date(Number(e.modified_time) * 1000).toISOString() : null,
        })
      }
      entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh-CN') : a.type === 'dir' ? -1 : 1))
      return { path: vpath, entries, protocol: 'rustdesk', demo: false }
    }
    throw new ApiError(504, '读取远程目录超时', 'files_bridge_timeout')
  })
}

export async function downloadRustDeskFile(
  row: FileResource,
  cfg: ServerConfig,
  rawPath: string,
): Promise<{ name: string; data: Buffer }> {
  const root = rdVirtualRoot(cfg)
  const vpath = normalizeVirtual(root, rawPath)
  if (vpath === root) throw badRequest('不能下载目录')
  const remotePath = toRemotePath(vpath)
  const name = vpath.split('/').filter(Boolean).pop() || 'download'
  return withRdFiles(row, cfg, async (client) => {
    const id = nextJobId()
    client.send({ send: { id, path: remotePath, include_hidden: false, file_num: 0, file_type: 0 } })
    const chunks: Buffer[] = []
    let total = 0
    while (true) {
      const m = await client.next(30000, '等待 RustDesk 主机传输文件超时')
      if (m.file_response?.error) {
        const e = m.file_response.error
        if (e.id !== undefined && Number(e.id) !== id && Number(e.id) !== -1) continue
        throw mapPeerFileError(e)
      }
      if (m.file_response?.dir) continue // initial file list notification
      if (m.file_response?.digest) {
        const d = m.file_response.digest
        if (d.id !== undefined && Number(d.id) !== id) continue
        if (d.is_upload) continue
        // Confirm overwrite from offset 0; we always build a fresh buffer.
        client.send({ send_confirm: { id, file_num: Number(d.file_num || 0), offset_blk: 0 } })
        continue
      }
      if (m.file_response?.block) {
        const b = m.file_response.block
        if (b.id !== undefined && Number(b.id) !== id) continue
        if (Number(b.file_num || 0) !== 0) continue
        let data = Buffer.from(b.data || [])
        if (b.compressed) {
          try {
            data = zstdDecompressSync(data)
          } catch {
            throw new ApiError(502, 'RustDesk 文件块解压失败', 'files_bridge_error')
          }
        }
        total += data.length
        if (total > MAX_DOWNLOAD_BYTES) throw new ApiError(413, '文件过大，网页中继单次下载上限为 256MB', 'file_too_large')
        chunks.push(data)
        continue
      }
      if (m.file_response?.done) {
        const d = m.file_response.done
        if (d.id !== undefined && Number(d.id) !== id) continue
        break
      }
    }
    return { name, data: Buffer.concat(chunks, total) }
  })
}

export async function uploadRustDeskFile(
  row: FileResource,
  cfg: ServerConfig,
  rawDir: string,
  rawName: string,
  data: Buffer,
): Promise<ResourceFileEntry> {
  if (data.length > MAX_UPLOAD_BYTES) throw new ApiError(413, '文件超过单次上传大小限制（50MB）', 'file_too_large')
  const root = rdVirtualRoot(cfg)
  const vdir = normalizeVirtual(root, rawDir)
  const name = rawName.replace(/[\\/]/g, '').replace(/^\s+|\s+$/g, '')
  if (!name || name === '.' || name === '..' || name.includes('\0')) throw badRequest('文件名无效')
  const remoteDir = toRemotePath(vdir)
  const vpath = virtualJoin(vdir, name, false)
  const nowSec = Math.floor(Date.now() / 1000)
  return withRdFiles(row, cfg, async (client) => {
    const id = nextJobId()
    const files = [{ entry_type: 4, name, is_hidden: false, size: data.length, modified_time: nowSec }]
    client.send({ receive: { id, path: remoteDir, files, file_num: 0, total_size: data.length } })
    // Sender-side overwrite detection handshake (controller sends the first digest).
    client.client.send({
      file_response: { digest: { id, file_num: 0, last_modified: nowSec, file_size: data.length, is_upload: false } },
    })

    let offset = 0
    let skipToDone = false
    // Peers with overwrite detection answer immediately; older peers stay silent and accept blocks directly.
    const probeDeadline = Date.now() + 1500
    while (Date.now() < probeDeadline) {
      let m: RdMessage
      try {
        m = await client.next(probeDeadline - Date.now(), '')
      } catch {
        break // timeout -> legacy peer, proceed
      }
      if (m.file_response?.error) {
        const e = m.file_response.error
        if (e.id !== undefined && Number(e.id) !== id && Number(e.id) !== -1) continue
        throw mapPeerFileError(e)
      }
      if (m.file_action?.send_confirm && Number(m.file_action.send_confirm.id) === id) {
        const sc = m.file_action.send_confirm
        if (sc.skip) {
          skipToDone = true
          break
        }
        offset = Math.max(0, Number(sc.offset_blk || 0))
        break
      }
      if (m.file_response?.digest && Number(m.file_response.digest.id) === id) {
        client.send({ send_confirm: { id, file_num: 0, offset_blk: 0 } })
        offset = 0
        break
      }
    }
    if (skipToDone) {
      // The peer reports an identical file; nothing to transfer.
      return { name, path: vpath, type: 'file', size: data.length, modifiedAt: new Date(nowSec * 1000).toISOString() }
    }
    if (offset > data.length) offset = data.length
    for (let pos = offset, n = 0; pos < data.length; pos += UPLOAD_BLOCK, n++) {
      const chunk = data.subarray(pos, Math.min(data.length, pos + UPLOAD_BLOCK))
      client.client.send({ file_response: { block: { id, file_num: 0, data: chunk, compressed: false } } })
      if (n % 8 === 7) await new Promise<void>((r) => setImmediate(r))
    }
    client.client.send({ file_response: { done: { id, file_num: 0 } } })
    await client.waitDoneOrError(id, 20000, '等待 RustDesk 主机确认文件上传超时')
    return { name, path: vpath, type: 'file', size: data.length, modifiedAt: new Date(nowSec * 1000).toISOString() }
  })
}

export async function mkdirRustDesk(row: FileResource, cfg: ServerConfig, rawPath: string): Promise<ResourceFileEntry> {
  const root = rdVirtualRoot(cfg)
  const vpath = normalizeVirtual(root, rawPath)
  if (vpath === root) throw badRequest('目录已存在')
  return withRdFiles(row, cfg, async (client) => {
    const id = nextJobId()
    client.send({ create: { id, path: toRemotePath(vpath) } })
    await client.waitDoneOrError(id, 15000, '创建远程目录超时')
    return { name: vpath.split('/').filter(Boolean).pop() || '/', path: vpath, type: 'dir', size: 0, modifiedAt: new Date().toISOString() }
  })
}

export async function deleteRustDeskPath(row: FileResource, cfg: ServerConfig, rawPath: string): Promise<void> {
  const root = rdVirtualRoot(cfg)
  const vpath = normalizeVirtual(root, rawPath)
  if (vpath === root || /^\/[a-z]:$/i.test(vpath)) throw forbidden('不能删除根目录')
  const remote = toRemotePath(vpath)
  return withRdFiles(row, cfg, async (client) => {
    // Determine whether the target is a directory (FileAction has distinct remove_dir/remove_file).
    client.send({ read_dir: { path: remote, include_hidden: true } })
    let isDir: boolean | null = null
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      const m = await client.next(deadline - Date.now(), '读取待删除目标超时')
      if (m.file_response?.error) {
        const raw = String(m.file_response.error.error || '').toLowerCase()
        if (/not a directory|directory name is invalid|os error 20|os error 267|os error 123/.test(raw)) {
          isDir = false
          break
        }
        throw mapPeerFileError(m.file_response.error)
      }
      if (m.file_response?.dir) {
        isDir = true
        break
      }
    }
    if (isDir === null) throw new ApiError(404, '文件或目录不存在', 'files_not_found')
    if (isDir) {
      const id = nextJobId()
      client.send({ remove_dir: { id, path: remote, recursive: false } })
      await client.waitDoneOrError(id, 15000, '删除远程目录超时')
    } else {
      const id = nextJobId()
      client.send({ remove_file: { id, path: remote, file_num: 0 } })
      await client.waitDoneOrError(id, 15000, '删除远程文件超时')
    }
  })
}

export async function renameRustDeskPath(
  row: FileResource,
  cfg: ServerConfig,
  rawFrom: string,
  rawTo: string,
): Promise<void> {
  const root = rdVirtualRoot(cfg)
  const from = normalizeVirtual(root, rawFrom)
  const to = normalizeVirtual(root, rawTo)
  if (from === root || /^\/[a-z]:$/i.test(from) || /^\/[a-z]:$/i.test(to)) throw forbidden('不能移动根目录')
  if (from === to) return
  const fromName = from.split('/').filter(Boolean).pop() || ''
  const toName = to.split('/').filter(Boolean).pop() || ''
  const fromDir = from.slice(0, from.length - fromName.length - 1) || '/'
  const toDir = to.slice(0, to.length - toName.length - 1) || '/'
  if (fromDir !== toDir) {
    throw badRequest('RustDesk 文件传输协议仅支持在同目录内重命名，暂不支持跨目录移动', 'files_move_unsupported')
  }
  if (!toName || toName === '.' || toName === '..' || /[\\/]/.test(toName)) throw badRequest('目标名称无效')
  return withRdFiles(row, cfg, async (client) => {
    const id = nextJobId()
    client.send({ rename: { id, path: toRemotePath(from), new_name: toName } })
    await client.waitDoneOrError(id, 15000, '重命名超时')
  })
}

/** Determine whether the current user may use the channel (kept here to avoid accidental misuse). */
export function assertFilesAccess(user: Parameters<typeof getEffectiveAccess>[0], row: ResourceRow): void {
  if (!getEffectiveAccess(user, row).channels.includes('files')) throw forbidden('未授权使用文件管理')
}
