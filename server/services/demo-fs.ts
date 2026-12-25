import { all, get, nowIso, run, tx } from '../lib/db.js'
import { badRequest, forbidden, notFound } from '../lib/http.js'
import type { ResourceFileEntry } from '../../shared/types.js'

export function normalizePath(input: string | undefined | null, base = '/'): string {
  let raw = (input || '').trim()
  if (!raw) return base || '/'
  if (raw.includes('\0')) throw badRequest('路径包含非法字符')
  if (!raw.startsWith('/')) raw = `${base.replace(/\/+$/, '')}/${raw}`
  const parts: string[] = []
  for (const seg of raw.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return '/' + parts.join('/')
}

export function parentPath(path: string): string {
  if (path === '/') return '/'
  const idx = path.lastIndexOf('/')
  return idx <= 0 ? '/' : path.slice(0, idx)
}

export function baseName(path: string): string {
  if (path === '/') return '/'
  return path.slice(path.lastIndexOf('/') + 1)
}

export function safeFileName(name: string): string {
  const clean = String(name || '').replace(/\\/g, '/').split('/').pop() || ''
  const sanitized = clean.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!sanitized || sanitized === '.' || sanitized === '..') throw badRequest('文件名无效')
  if (sanitized.length > 200) throw badRequest('文件名过长')
  return sanitized
}

export function childPath(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`
}

function rowToEntry(row: any): ResourceFileEntry {
  return {
    name: baseName(row.path),
    path: row.path,
    type: row.type,
    size: Number(row.size || 0),
    modifiedAt: row.modified_at,
  }
}

function ensureParents(resourceId: string, filePath: string, now: string): void {
  const parent = parentPath(filePath)
  if (parent === '/') return
  const parts = parent.split('/').filter(Boolean)
  let cur = ''
  for (const part of parts) {
    cur += '/' + part
    run("INSERT OR IGNORE INTO demo_fs (resource_id, path, type, size, content, modified_at) VALUES (?, ?, 'dir', 0, NULL, ?)", resourceId, cur, now)
  }
}

export function demoList(resourceId: string, path: string): ResourceFileEntry[] {
  const dir = normalizePath(path)
  const row = get<any>('SELECT * FROM demo_fs WHERE resource_id = ? AND path = ?', resourceId, dir)
  if (!row) throw notFound('目录不存在')
  if (row.type !== 'dir') throw badRequest('目标不是目录')
  const prefix = dir === '/' ? '/' : `${dir}/`
  const rows = all<any>("SELECT * FROM demo_fs WHERE resource_id = ? AND type IN ('dir', 'file') AND path LIKE ?", resourceId, `${prefix}%`)
  const entries = rows
    .filter((r) => r.path !== dir && !r.path.slice(prefix.length).includes('/'))
    .map(rowToEntry)
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh-CN') : a.type === 'dir' ? -1 : 1))
  return entries
}

export function demoDirectories(resourceId: string, parent = '/'): ResourceFileEntry[] {
  return demoList(resourceId, parent).filter((e) => e.type === 'dir')
}

export function demoStat(resourceId: string, path: string): any {
  const row = get<any>('SELECT * FROM demo_fs WHERE resource_id = ? AND path = ?', resourceId, normalizePath(path))
  if (!row) throw notFound('文件或目录不存在')
  return row
}

export function demoRead(resourceId: string, path: string): { name: string; size: number; content: Buffer; modifiedAt: string } {
  const row = demoStat(resourceId, path)
  if (row.type !== 'file') throw badRequest('目标不是文件')
  return { name: baseName(row.path), size: Number(row.size || 0), content: Buffer.from(row.content || []), modifiedAt: row.modified_at }
}

export function demoWrite(resourceId: string, filePath: string, content: Buffer): ResourceFileEntry {
  const path = normalizePath(filePath)
  if (path === '/') throw badRequest('不能覆盖根目录')
  const existing = get<any>('SELECT * FROM demo_fs WHERE resource_id = ? AND path = ?', resourceId, path)
  if (existing?.type === 'dir') throw badRequest('已存在同名目录')
  const now = nowIso()
  ensureParents(resourceId, path, now)
  run(
    `INSERT INTO demo_fs (resource_id, path, type, size, content, modified_at) VALUES (?, ?, 'file', ?, ?, ?)
     ON CONFLICT(resource_id, path) DO UPDATE SET size = excluded.size, content = excluded.content, modified_at = excluded.modified_at`,
    resourceId,
    path,
    content.length,
    content,
    now,
  )
  return rowToEntry(demoStat(resourceId, path))
}

export function demoMkdir(resourceId: string, dirPath: string): void {
  const path = normalizePath(dirPath)
  if (path === '/') return
  const existing = get<any>('SELECT * FROM demo_fs WHERE resource_id = ? AND path = ?', resourceId, path)
  if (existing) {
    if (existing.type !== 'dir') throw badRequest('已存在同名文件')
    return
  }
  const now = nowIso()
  ensureParents(resourceId, path, now)
  run("INSERT INTO demo_fs (resource_id, path, type, size, content, modified_at) VALUES (?, ?, 'dir', 0, NULL, ?)", resourceId, path, now)
}

export function demoDelete(resourceId: string, targetPath: string, rootPath: string): void {
  const path = normalizePath(targetPath)
  const root = normalizePath(rootPath)
  if (path === root || path === '/') throw forbidden('不能删除根目录')
  const row = get<any>('SELECT * FROM demo_fs WHERE resource_id = ? AND path = ?', resourceId, path)
  if (!row) throw notFound('文件或目录不存在')
  tx(() => {
    if (row.type === 'dir') {
      run("DELETE FROM demo_fs WHERE resource_id = ? AND (path = ? OR path LIKE ?)", resourceId, path, `${path}/%`)
    } else {
      run('DELETE FROM demo_fs WHERE resource_id = ? AND path = ?', resourceId, path)
    }
  })
}

export function demoRename(resourceId: string, fromPath: string, toPath: string, rootPath: string): void {
  const from = normalizePath(fromPath)
  const to = normalizePath(toPath)
  const root = normalizePath(rootPath)
  if (from === to) return
  if (from === root || from === '/') throw forbidden('不能移动根目录')
  const src = get<any>('SELECT * FROM demo_fs WHERE resource_id = ? AND path = ?', resourceId, from)
  if (!src) throw notFound('源文件或目录不存在')
  if (get('SELECT path FROM demo_fs WHERE resource_id = ? AND path = ?', resourceId, to)) throw badRequest('目标位置已存在同名项目')
  if (src.type === 'dir' && (to === from || to.startsWith(from + '/'))) throw badRequest('不能把目录移动到自身内部')
  const now = nowIso()
  ensureParents(resourceId, to, now)
  tx(() => {
    const rows = src.type === 'dir' ? all<any>('SELECT * FROM demo_fs WHERE resource_id = ? AND (path = ? OR path LIKE ?)', resourceId, from, `${from}/%`) : [src]
    for (const row of rows) {
      const newPath = row.path === from ? to : to + row.path.slice(from.length)
      run('DELETE FROM demo_fs WHERE resource_id = ? AND path = ?', resourceId, row.path)
      run(
        'INSERT INTO demo_fs (resource_id, path, type, size, content, modified_at) VALUES (?, ?, ?, ?, ?, ?)',
        resourceId,
        newPath,
        row.type,
        row.size,
        row.content ?? null,
        row.type === 'dir' ? row.modified_at : now,
      )
    }
  })
}
