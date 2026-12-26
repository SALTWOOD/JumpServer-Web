import { verifyHost } from './ssh-host.js'
import { Readable } from 'node:stream'
import { Client as SshClient } from 'ssh2'
import { DEMO_MODE } from '../config.js'
import { ApiError, badRequest, forbidden, notFound } from '../lib/http.js'
import { getResourceRow, parseResourceConfig } from '../lib/resources.js'
import { requireVaultSecret } from './vault.js'
import {
  baseName,
  childPath,
  demoDelete,
  demoList,
  demoMkdir,
  demoRead,
  demoRename,
  demoStat,
  demoWrite,
  normalizePath,
  parentPath,
  safeFileName,
} from './demo-fs.js'
import type { FileListing, ResourceFileEntry, ServerConfig, SessionUser } from '../../shared/types.js'
import type { ResourceRow } from '../lib/resources.js'
import { normalizeServerConfig } from './rustdesk/config.js'
import {
  type FileResource,
  listRustDeskFiles,
  downloadRustDeskFile,
  uploadRustDeskFile,
  mkdirRustDesk,
  deleteRustDeskPath,
  renameRustDeskPath,
  rdVirtualRoot,
} from './rustdesk-files.js'

function isDemo(row: ResourceRow): boolean {
  return !!row.is_demo && DEMO_MODE
}

function resolveSftpPath(rootPath: string, input?: string): string {
  const root = normalizePath(rootPath || '/', '/')
  const p = normalizePath(input || root, root)
  if (root !== '/' && !(p === root || p.startsWith(root + '/'))) throw forbidden('路径超出 SFTP 根目录范围')
  return p
}

function friendlySftpError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || '')
  const code = (err as any)?.code
  if (/authentication|All configured authentication methods failed/i.test(msg)) return '认证失败，请检查保险库中的 SFTP 凭据'
  if (/ECONNREFUSED/i.test(msg)) return '连接被拒绝，目标 SFTP 服务未启动或端口未开放'
  if (/ETIMEDOUT|Timed out/i.test(msg)) return '连接超时，目标主机不可达'
  if (/ENOTFOUND|EAI_AGAIN/i.test(msg)) return '无法解析目标主机'
  if (code === 2 || /No such file/i.test(msg)) return '文件或目录不存在'
  if (code === 4 || /Permission denied/i.test(msg)) return '远程服务器拒绝了该文件操作（权限不足）'
  return '远程文件操作失败'
}

function wrapSftpError(err: unknown): ApiError {
  if (err instanceof ApiError) return err
  const friendly = friendlySftpError(err)
  if (friendly === '文件或目录不存在') return new ApiError(404, friendly, 'sftp_not_found')
  return new ApiError(502, `SFTP 操作失败：${friendly}`, 'sftp_error')
}

// Check each component without following links, including a dangling destination.
// The remote server must also jail the account to prevent concurrent path swaps.
export async function checkSftpPath(sftp: Pick<import('ssh2').SFTPWrapper, 'lstat'>, path: string, creating = false) {
  let current = ''
  for (const part of path.split('/').filter(Boolean)) {
    current += '/' + part
    const stats = await new Promise<import('ssh2').Stats | undefined>((resolve, reject) => {
      sftp.lstat(current, (err, attrs) => {
        if (!err) return resolve(attrs)
        if (creating && current === path && Number((err as NodeJS.ErrnoException).code) === 2) return resolve(undefined)
        reject(err)
      })
    })
    if (stats && !stats.isDirectory() && !stats.isFile()) throw forbidden('不允许访问符号链接或特殊文件')
  }
}

async function withSftp<T>(row: ResourceRow, fn: (sftp: any) => Promise<T>): Promise<T> {
  const cfg = normalizeServerConfig(parseResourceConfig(row) as ServerConfig)
  const f = cfg.files
  if (!f || f.protocol !== 'sftp' || !f.host || !f.port) throw badRequest('该服务器的 SFTP 连接信息不完整，请联系管理员补全资源配置')
  const secret = requireVaultSecret(row.id, 'files')
  return await new Promise<T>((resolve, reject) => {
    const conn = new SshClient()
    let settled = false
    const done = (err: unknown, value?: T) => {
      if (settled) return
      settled = true
      try {
        conn.end()
      } catch {
        /* ignore */
      }
      err ? reject(wrapSftpError(err)) : resolve(value as T)
    }
    conn.on('ready', () => {
      conn.sftp((err, sftp) => {
        if (err) return done(err)
        fn(sftp).then((v) => done(null, v), (e) => done(e))
      })
    })
    conn.on('error', (err) => done(err))
    const connectConfig: any = {
      hostVerifier: verifyHost(f.hostFingerprint),
      host: f.host as string,
      port: f.port as number,
      username: f.username || '',
      readyTimeout: 15000,
      keepaliveInterval: 10000,
    }
    if (secret.kind === 'key' && secret.payload.privateKey) {
      connectConfig.privateKey = secret.payload.privateKey
      if (secret.payload.passphrase) connectConfig.passphrase = secret.payload.passphrase
    } else {
      connectConfig.password = secret.payload.password || ''
    }
    try {
      conn.connect(connectConfig)
    } catch (err) {
      done(err)
    }
  })
}

function formatMode(mode: number): string {
  const type = (mode & 0o170000) === 0o040000 ? 'd' : '-'
  const bits = ['r', 'w', 'x', 'r', 'w', 'x', 'r', 'w', 'x']
  let out = ''
  for (let i = 0; i < 9; i++) out += mode & (1 << (8 - i)) ? bits[i] : '-'
  return type + out
}

function sftpListDir(sftp: any, path: string): Promise<ResourceFileEntry[]> {
  return new Promise((resolve, reject) => {
    sftp.readdir(path, (err: any, list: any[]) => {
      if (err) return reject(err)
      const entries: ResourceFileEntry[] = (list || [])
        .filter((it) => it.filename !== '.' && it.filename !== '..')
        .map((it) => {
          const isDir = it.attrs?.isDirectory?.() ?? (it.longname?.startsWith('d') || false)
          return {
            name: it.filename,
            path: childPath(path, it.filename),
            type: isDir ? 'dir' : 'file',
            size: Number(it.attrs?.size || 0),
            modifiedAt: it.attrs?.mtime ? new Date(Number(it.attrs.mtime) * 1000).toISOString() : null,
            permissions: it.attrs?.mode ? formatMode(Number(it.attrs.mode)) : undefined,
          } as ResourceFileEntry
        })
      entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh-CN') : a.type === 'dir' ? -1 : 1))
      resolve(entries)
    })
  })
}

function sftpStat(sftp: any, path: string): Promise<any> {
  return new Promise((resolve, reject) => sftp.stat(path, (err: any, stats: any) => (err ? reject(err) : resolve(stats))))
}

function sftpMkdir(sftp: any, path: string): Promise<void> {
  return new Promise((resolve, reject) => sftp.mkdir(path, (err: any) => (err ? reject(err) : resolve())))
}

function sftpRename(sftp: any, from: string, to: string): Promise<void> {
  return new Promise((resolve, reject) => sftp.rename(from, to, (err: any) => (err ? reject(err) : resolve())))
}

function sftpUnlink(sftp: any, path: string): Promise<void> {
  return new Promise((resolve, reject) => sftp.unlink(path, (err: any) => (err ? reject(err) : resolve())))
}

function sftpRmdir(sftp: any, path: string): Promise<void> {
  return new Promise((resolve, reject) => sftp.rmdir(path, (err: any) => (err ? reject(err) : resolve())))
}

function sftpWriteFile(sftp: any, path: string, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = sftp.createWriteStream(path, { flags: 'w' })
    ws.on('error', reject)
    ws.on('close', () => resolve())
    ws.end(data)
  })
}

function sftpReadFile(sftp: any, path: string): Promise<Buffer> {
  return new Promise((resolve, reject) => sftp.readFile(path, (err: any, data: Buffer) => (err ? reject(err) : resolve(data))))
}

export function fileRootPath(row: ResourceRow): string {
  const cfg = normalizeServerConfig(parseResourceConfig(row) as ServerConfig)
  if (cfg.files?.protocol === 'rustdesk') return rdVirtualRoot(cfg)
  return resolveSftpPath(cfg.files?.rootPath || '/')
}

export async function listFiles(row: FileResource, rawPath?: string): Promise<FileListing> {
  const cfg = normalizeServerConfig(parseResourceConfig(row) as ServerConfig)
  const f = cfg.files
  if (!f) throw badRequest('该服务器未配置文件管理')
  if (!isDemo(row) && f.protocol === 'rustdesk') return listRustDeskFiles(row, cfg, rawPath)
  const path = resolveSftpPath(f.rootPath || '/', rawPath)
  if (isDemo(row)) {
    demoStat(row.id, path)
    return { path, entries: demoList(row.id, path), protocol: f.protocol, demo: true }
  }
  const entries = await withSftp(row, async (sftp) => {
    await checkSftpPath(sftp, path)
    const st = await sftpStat(sftp, path)
    if (!st.isDirectory()) throw badRequest('目标不是目录')
    return sftpListDir(sftp, path)
  })
  return { path, entries, protocol: 'sftp', demo: false }
}

export async function downloadFile(row: FileResource, rawPath: string): Promise<{ name: string; stream: Readable; size?: number }> {
  const cfg = normalizeServerConfig(parseResourceConfig(row) as ServerConfig)
  const f = cfg.files
  if (!f) throw badRequest('该服务器未配置文件管理')
  if (!isDemo(row) && f.protocol === 'rustdesk') {
    const file = await downloadRustDeskFile(row, cfg, rawPath)
    return { name: file.name, stream: Readable.from(file.data), size: file.data.length }
  }
  const path = resolveSftpPath(f.rootPath || '/', rawPath)
  if (isDemo(row)) {
    const file = demoRead(row.id, path)
    return { name: file.name, stream: Readable.from(file.content), size: file.size }
  }
  const file = await withSftp(row, async (sftp) => {
    await checkSftpPath(sftp, path)
    const st = await sftpStat(sftp, path)
    if (st.isDirectory()) throw badRequest('不能下载目录')
    const data = await sftpReadFile(sftp, path)
    return { name: baseName(path), data, size: data.length }
  })
  return { name: file.name, stream: Readable.from(file.data), size: file.size }
}

export async function uploadFileToDir(row: FileResource, rawDir: string, rawName: string, data: Buffer): Promise<ResourceFileEntry> {
  const cfg = normalizeServerConfig(parseResourceConfig(row) as ServerConfig)
  const f = cfg.files
  if (!f) throw badRequest('该服务器未配置文件管理')
  const name = safeFileName(rawName)
  if (!isDemo(row) && f.protocol === 'rustdesk') return uploadRustDeskFile(row, cfg, rawDir, name, data)
  const dir = resolveSftpPath(f.rootPath || '/', rawDir)
  const target = childPath(dir, name)
  if (isDemo(row)) {
    const st = demoStat(row.id, dir)
    if (st.type !== 'dir') throw badRequest('上传目标不是目录')
    return demoWrite(row.id, target, data)
  }
  await withSftp(row, async (sftp) => {
    await checkSftpPath(sftp, target, true)
    const st = await sftpStat(sftp, dir)
    if (!st.isDirectory()) throw badRequest('上传目标不是目录')
    await sftpWriteFile(sftp, target, data)
  })
  return { name, path: target, type: 'file', size: data.length, modifiedAt: new Date().toISOString() }
}

export async function makeDirectory(row: FileResource, rawPath: string): Promise<ResourceFileEntry> {
  const cfg = normalizeServerConfig(parseResourceConfig(row) as ServerConfig)
  const f = cfg.files
  if (!f) throw badRequest('该服务器未配置文件管理')
  if (!isDemo(row) && f.protocol === 'rustdesk') return mkdirRustDesk(row, cfg, rawPath)
  const path = resolveSftpPath(f.rootPath || '/', rawPath)
  const root = resolveSftpPath(f.rootPath || '/', f.rootPath || '/')
  if (path === root) throw badRequest('目录已存在')
  if (isDemo(row)) {
    demoMkdir(row.id, path)
    return { name: baseName(path), path, type: 'dir', size: 0, modifiedAt: new Date().toISOString() }
  }
  await withSftp(row, async (sftp) => {
    await checkSftpPath(sftp, path, true)
    try {
      await sftpStat(sftp, path)
      throw badRequest('目标位置已存在同名文件或目录')
    } catch (err) {
      if (err instanceof ApiError) throw err
    }
    await sftpMkdir(sftp, path)
  })
  return { name: baseName(path), path, type: 'dir', size: 0, modifiedAt: new Date().toISOString() }
}

export async function deletePath(row: FileResource, rawPath: string): Promise<void> {
  const cfg = normalizeServerConfig(parseResourceConfig(row) as ServerConfig)
  const f = cfg.files
  if (!f) throw badRequest('该服务器未配置文件管理')
  if (!isDemo(row) && f.protocol === 'rustdesk') return deleteRustDeskPath(row, cfg, rawPath)
  const root = resolveSftpPath(f.rootPath || '/', f.rootPath || '/')
  const path = resolveSftpPath(f.rootPath || '/', rawPath)
  if (path === root) throw forbidden('不能删除根目录')
  if (isDemo(row)) {
    demoDelete(row.id, path, root)
    return
  }
  await withSftp(row, async (sftp) => {
    await checkSftpPath(sftp, path)
    const st = await sftpStat(sftp, path)
    if (st.isDirectory()) await sftpRmdir(sftp, path)
    else await sftpUnlink(sftp, path)
  })
}

export async function renamePath(row: FileResource, rawFrom: string, rawTo: string): Promise<void> {
  const cfg = normalizeServerConfig(parseResourceConfig(row) as ServerConfig)
  const f = cfg.files
  if (!f) throw badRequest('该服务器未配置文件管理')
  if (!isDemo(row) && f.protocol === 'rustdesk') return renameRustDeskPath(row, cfg, rawFrom, rawTo)
  const root = resolveSftpPath(f.rootPath || '/', f.rootPath || '/')
  const from = resolveSftpPath(f.rootPath || '/', rawFrom)
  const to = resolveSftpPath(f.rootPath || '/', rawTo)
  if (from === root) throw forbidden('不能移动根目录')
  if (from === to) return
  if (isDemo(row)) {
    demoRename(row.id, from, to, root)
    return
  }
  await withSftp(row, async (sftp) => {
    await checkSftpPath(sftp, from)
    await checkSftpPath(sftp, to, true)
    let exists = true
    try {
      await sftpStat(sftp, to)
    } catch {
      exists = false
    }
    if (exists) throw badRequest('目标位置已存在同名项目')
    await sftpRename(sftp, from, to)
  })
}

export function resolveFilePathForRow(row: ResourceRow, input: string): string {
  const root = fileRootPath(row)
  return normalizePath(input || root, root)
}

export { parentPath, baseName, safeFileName }
export type { SessionUser }
