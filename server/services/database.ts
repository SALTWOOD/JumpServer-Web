import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import mysql from 'mysql2/promise'
import { DATA_DIR, DEMO_MODE } from '../config.js'
import { ApiError, badRequest } from '../lib/http.js'
import { parseResourceConfig } from '../lib/resources.js'
import { requireVaultSecret } from './vault.js'
import type {
  DatabaseColumn,
  DatabaseConfig,
  DatabaseSchema,
  DatabaseTable,
  QueryResult,
  RowMutationResult,
  TableRows,
} from '../../shared/types.js'
import type { ResourceRow } from '../lib/resources.js'

function isDemo(row: ResourceRow): boolean {
  return !!row.is_demo && DEMO_MODE
}

function normalizeCell(value: unknown): string | number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value instanceof Date) return value.toISOString().replace('T', ' ').slice(0, 19)
  if (Buffer.isBuffer(value)) {
    if (value.length <= 64) return '0x' + value.toString('hex')
    return `<binary ${value.length} bytes>`
  }
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function sqlCommand(sql: string): string {
  const m = sql.trim().match(/^([a-zA-Z]+)/)
  return (m ? m[1] : 'SQL').toUpperCase()
}

function demoDbFile(row: ResourceRow): string {
  return path.join(DATA_DIR, `demo-db-${row.id}.sqlite`)
}

function quoteIdent(name: string): string {
  return '`' + name.replace(/`/g, '``') + '`'
}

function splitStatements(sql: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: string | null = null
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]
    if (quote) {
      cur += ch
      if (ch === '\\' && i + 1 < sql.length) {
        cur += sql[++i]
        continue
      }
      if (ch === quote) {
        if (sql[i + 1] === quote) {
          cur += sql[++i]
          continue
        }
        quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++
      cur += '\n'
      continue
    }
    if (ch === ';') {
      if (cur.trim()) out.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

function demoTableType(decl: string): string {
  const t = decl.toUpperCase()
  if (t.includes('INT')) return 'bigint'
  if (t.includes('REAL') || t.includes('FLOA') || t.includes('DOUB') || t.includes('DEC')) return 'decimal(12,2)'
  if (t.includes('DATE') || t.includes('TIME')) return 'datetime'
  return 'varchar(255)'
}

function demoDbOrFail(row: ResourceRow): DatabaseSync {
  const file = demoDbFile(row)
  if (!fs.existsSync(file)) throw new ApiError(503, '演示数据库尚未初始化', 'demo_db_missing')
  return new DatabaseSync(file)
}

function mysqlError(err: any): ApiError {
  if (err instanceof ApiError) return err
  const code = err?.code || ''
  if (['ER_ACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ACCESS_DENIED'].includes(code)) return new ApiError(502, `MySQL 认证失败`, 'mysql_auth_failed')
  if (['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'PROTOCOL_CONNECTION_LOST', 'ECONNRESET'].includes(code)) return new ApiError(502, `无法连接 MySQL`, 'mysql_unreachable')
  if (code.startsWith('ER_')) return new ApiError(400, `SQL 执行失败`, 'sql_error')
  return new ApiError(502, `MySQL 操作失败`, 'mysql_error')
}

// mysql2's promise query buffers the entire result. Consume the underlying
// driver's row events and close this single-use connection on overflow.
export function boundedQuery(conn: mysql.Connection, sql: string, values: unknown[] = [], consoleQuery = false) {
  const raw = (conn as unknown as { connection: import('mysql2').Connection & { stream: import('node:stream').Duplex } }).connection
  return new Promise<[unknown, mysql.FieldPacket[], boolean]>((resolve, reject) => {
    const rows: unknown[] = []
    let fields: mysql.FieldPacket[] | undefined
    let header: unknown
    let bytes = 0
    let done = false
    const finish = (error?: unknown, truncated = false) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (error || truncated) {
        conn.destroy()
        raw.stream.destroy()
      }
      if (error) reject(error)
      else resolve([header ?? rows, fields || [], truncated])
    }
    const timer = setTimeout(() => finish(badRequest('数据库操作超时', 'query_timeout')), 20_000)
    let query: ReturnType<typeof raw.query>
    try {
      query = raw.query(sql, values)
    } catch (err) {
      return finish(err)
    }
    query.on('error', finish)
    query.on('fields', (packet) => {
      if (fields || header) return finish(badRequest('不支持多个结果集'))
      if (Array.isArray(packet)) fields = packet
    })
    query.on('result', (row) => {
      if (done) return
      if (!fields) {
        header = row
        return
      }
      if (consoleQuery && rows.length >= 1000) return finish(undefined, true)
      try {
        for (const value of Object.values(row)) {
          bytes += 8 + (Buffer.isBuffer(value) ? value.length : Buffer.byteLength(JSON.stringify(value) ?? ''))
          if (bytes > 8 * 1024 * 1024) break
        }
      } catch {
        return finish(badRequest('结果无法序列化'))
      }
      if (rows.length >= 20_000 || bytes > 8 * 1024 * 1024) {
        return finish(badRequest('结果集过大，请缩小查询范围', 'result_too_large'))
      }
      rows.push(row)
    })
    query.on('end', () => finish())
  })
}

async function openMysql(row: ResourceRow, database?: string): Promise<mysql.Connection> {
  const cfg = parseResourceConfig(row) as DatabaseConfig
  const secret = requireVaultSecret(row.id, 'database')
  return mysql.createConnection({
    host: cfg.host,
    port: cfg.port || 3306,
    user: cfg.username,
    password: secret.payload.password || '',
    database: database || cfg.database || undefined,
    ssl: cfg.ssl ? { rejectUnauthorized: true, verifyIdentity: true } : undefined,
    connectTimeout: 8000,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    multipleStatements: false,
  })
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------
export async function getDatabaseSchema(row: ResourceRow, requestedDatabase?: string, singleDatabase = false): Promise<DatabaseSchema> {
  if (row.type !== 'database') throw badRequest('该资源不是数据库')
  const cfg = parseResourceConfig(row) as DatabaseConfig
  if (isDemo(row)) {
    const db = demoDbOrFail(row)
    try {
      const dbName = requestedDatabase || cfg.database || 'jump_demo'
      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as any[]).map((t) => String(t.name))
      const result: DatabaseTable[] = []
      for (const table of tables) {
        const cols = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as any[]
        let rowEstimate = 0
        try {
          rowEstimate = Number((db.prepare(`SELECT COUNT(*) AS c FROM ${quoteIdent(table)}`).get() as any)?.c || 0)
        } catch {
          /* ignore */
        }
        result.push({
          name: table,
          rowEstimate,
          columns: cols.map((c) => ({
            name: String(c.name),
            type: demoTableType(String(c.type || '')),
            nullable: !c.notnull && !c.pk,
            key: c.pk ? 'PRI' : '',
            defaultValue: c.dflt_value ?? null,
            extra: c.pk ? 'primary key' : '',
          })),
        })
      }
      return { database: dbName, tables: result, databases: [dbName] }
    } finally {
      db.close()
    }
  }

  const cfgDb = requestedDatabase || cfg.database
  let conn: mysql.Connection | null = null
  try {
    conn = await openMysql(row, requestedDatabase)
    const [dbRows] = singleDatabase && cfgDb ? [[{ Database: cfgDb }]] : await boundedQuery(conn, 'SHOW DATABASES')
    const databases = (dbRows as any[])
      .map((r) => String(Object.values(r)[0]))
      .filter((d) => !['information_schema', 'performance_schema', 'mysql', 'sys'].includes(d))
    const database = cfgDb || databases[0] || ''
    if (!database) return { database: '', tables: [], databases }
    const [tableRows] = await boundedQuery(conn, `SHOW TABLES FROM ${quoteIdent(database)}`)
    const tableNames = (tableRows as any[]).map((r) => String(Object.values(r)[0]))
    const [colRows] = await boundedQuery(conn,
      `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT, EXTRA
       FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION`,
      [database],
    )
    const [estRows] = await boundedQuery(conn,
      'SELECT TABLE_NAME, TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',
      [database],
    )
    const estimates = new Map<string, number>((estRows as any[]).map((r) => [String(r.TABLE_NAME), Number(r.TABLE_ROWS || 0)]))
    const byTable = new Map<string, DatabaseTable>()
    for (const name of tableNames) byTable.set(name, { name, columns: [], rowEstimate: estimates.get(name) || 0 })
    for (const c of colRows as any[]) {
      const t = byTable.get(String(c.TABLE_NAME))
      if (!t) continue
      t.columns.push({
        name: String(c.COLUMN_NAME),
        type: String(c.COLUMN_TYPE || c.DATA_TYPE || ''),
        nullable: c.IS_NULLABLE === 'YES',
        key: c.COLUMN_KEY || '',
        defaultValue: c.COLUMN_DEFAULT ?? null,
        extra: c.EXTRA || '',
      })
    }
    return { database, tables: [...byTable.values()], databases }
  } catch (err: any) {
    throw mysqlError(err)
  } finally {
    if (conn) await conn.end().catch(() => undefined)
  }
}

// ---------------------------------------------------------------------------
// SQL console
// ---------------------------------------------------------------------------
function executeDemoStatement(db: DatabaseSync, rawStmt: string, dbName: string): QueryResult {
  const started = performance.now()
  let stmt = rawStmt.trim().replace(/;\s*$/, '')
  if (!stmt) throw badRequest('SQL 语句为空')
  const command = sqlCommand(stmt)

  if (/^(ATTACH|DETACH|PRAGMA|VACUUM|REINDEX)\b/i.test(stmt)) {
    throw badRequest('演示沙箱不允许执行该语句（ATTACH / PRAGMA / VACUUM）')
  }
  const showDb = stmt.match(/^SHOW\s+DATABASES$/i)
  if (showDb) {
    return { columns: ['Database'], rows: [[dbName]], rowCount: 1, durationMs: performance.now() - started, command: 'SHOW', message: '演示数据库 · 1 个逻辑库' }
  }
  const showTables = stmt.match(/^SHOW\s+(?:FULL\s+)?TABLES(?:\s+FROM\s+`?([\w]+)`?)?$/i)
  if (showTables) {
    const rows = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as any[]).map((r) => [String(r.name)])
    return { columns: [`Tables_in_${dbName}`], rows, rowCount: rows.length, durationMs: performance.now() - started, command: 'SHOW' }
  }
  const desc = stmt.match(/^(?:DESCRIBE|DESC|SHOW\s+COLUMNS\s+FROM)\s+`?([\w]+)`?$/i)
  if (desc) {
    const table = desc[1]
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table)
    if (!exists) throw badRequest(`表 '${table}' 不存在`)
    const cols = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as any[]
    const rows = cols.map((c) => [String(c.name), demoTableType(String(c.type || '')), c.notnull || c.pk ? 'NO' : 'YES', c.pk ? 'PRI' : '', c.dflt_value === null ? null : String(c.dflt_value), c.pk ? 'primary key' : ''])
    return { columns: ['Field', 'Type', 'Null', 'Key', 'Default', 'Extra'], rows, rowCount: rows.length, durationMs: performance.now() - started, command: 'DESCRIBE' }
  }
  const useDb = stmt.match(/^USE\s+`?([\w]+)`?$/i)
  if (useDb) {
    if (useDb[1] !== dbName) throw badRequest(`Unknown database '${useDb[1]}'（演示环境仅提供 ${dbName}）`)
    return { columns: [], rows: [], rowCount: 0, durationMs: performance.now() - started, command: 'USE', message: '数据库已切换' }
  }
  if (/^SELECT\s+VERSION\(\)$/i.test(stmt)) {
    return { columns: ['VERSION()'], rows: [['8.0.36-jump-demo']], rowCount: 1, durationMs: performance.now() - started, command: 'SELECT' }
  }
  // Common MySQL-isms that SQLite can approximate in the sandbox.
  stmt = stmt.replace(/\bNOW\(\)/gi, "datetime('now','localtime')").replace(/\bCURDATE\(\)/gi, "date('now','localtime')")

  const readonly = /^(SELECT|WITH|EXPLAIN|VALUES)\b/i.test(stmt)
  if (readonly) {
    const prepared = db.prepare(stmt)
    const metaCols = typeof (prepared as any).columns === 'function' ? (prepared as any).columns().map((c: any) => String(c.name)) : []
    const rawRows = prepared.all() as any[]
    const columns = metaCols.length ? metaCols : rawRows.length ? Object.keys(rawRows[0]) : []
    const rows = rawRows.slice(0, 500).map((r) => columns.map((c: string) => normalizeCell(r[c])))
    return {
      columns,
      rows,
      rowCount: rawRows.length,
      durationMs: performance.now() - started,
      command: command === 'WITH' ? 'SELECT' : command,
      message: rawRows.length > 500 ? `结果已截断为前 500 行（共 ${rawRows.length} 行）` : undefined,
    }
  }
  const info = db.prepare(stmt).run()
  const affected = Number(info.changes || 0)
  return {
    columns: [],
    rows: [],
    rowCount: 0,
    affectedRows: affected,
    insertId: info.lastInsertRowid !== undefined ? Number(info.lastInsertRowid) : null,
    durationMs: performance.now() - started,
    command,
    message: `执行成功 · 影响 ${affected} 行`,
  }
}

export async function executeQuery(row: ResourceRow, sql: string, database?: string): Promise<QueryResult[]> {
  if (row.type !== 'database') throw badRequest('该资源不是数据库')
  const text = String(sql || '').trim()
  if (!text) throw badRequest('请输入 SQL 语句')
  if (text.length > 100_000) throw badRequest('SQL 语句过长')
  const cfg = parseResourceConfig(row) as DatabaseConfig

  if (isDemo(row)) {
    const dbName = database || cfg.database || 'jump_demo'
    const statements = splitStatements(text)
    if (statements.length === 0) throw badRequest('请输入 SQL 语句')
    if (statements.length > 12) throw badRequest('一次最多执行 12 条语句')
    const db = demoDbOrFail(row)
    try {
      const results: QueryResult[] = []
      for (const stmt of statements) {
        try {
          results.push(executeDemoStatement(db, stmt, dbName))
        } catch (err: any) {
          if (err instanceof ApiError) throw err
          throw badRequest(`SQL 执行失败：${String(err?.message || err).replace(/^.*?:\s*/, '')}`, 'sql_error')
        }
      }
      return results
    } finally {
      db.close()
    }
  }

  let conn: mysql.Connection | null = null
  try {
    conn = await openMysql(row, database)
    const started = performance.now()
    const [result, fields, truncated] = await boundedQuery(conn, text, [], true)
    const durationMs = performance.now() - started
    const command = sqlCommand(text)
    if (Array.isArray(result)) {
      const cols = (fields || []).map((f: any) => String(f.name))
      const allRows = (result as any[]).map((r) => cols.map((c) => normalizeCell(r[c])))
      return [
        {
          columns: cols,
          rows: allRows,
          rowCount: allRows.length,
          durationMs,
          command: command === 'WITH' ? 'SELECT' : command,
          message: truncated ? '结果已截断为前 1000 行' : undefined,
        },
      ]
    }
    const header = result as any
    return [
      {
        columns: [],
        rows: [],
        rowCount: 0,
        affectedRows: Number(header.affectedRows || 0),
        insertId: header.insertId ?? null,
        durationMs,
        command,
        message: `执行成功 · 影响 ${Number(header.affectedRows || 0)} 行`,
      },
    ]
  } catch (err) {
    throw mysqlError(err)
  } finally {
    if (conn) await conn.end().catch(() => undefined)
  }
}

// ---------------------------------------------------------------------------
// Visual table editor
// ---------------------------------------------------------------------------
const NUMERIC_TYPE = /int|decimal|numeric|float|double|real|year|bit/i

function coerceCell(col: DatabaseColumn, raw: unknown): string | number | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : String(raw)
  if (typeof raw === 'boolean') return raw ? 1 : 0
  const str = String(raw)
  if (str === '') {
    if (col.nullable) return null
    return NUMERIC_TYPE.test(col.type) ? null : ''
  }
  if (NUMERIC_TYPE.test(col.type) && !Number.isNaN(Number(str))) return Number(str)
  return str
}

function findTable(schema: DatabaseSchema, tableName: string): DatabaseTable {
  const table = schema.tables.find((t) => t.name === tableName)
  if (!table) throw badRequest(`数据表「${tableName}」不存在`, 'table_not_found')
  return table
}

function pkColumns(table: DatabaseTable): string[] {
  return table.columns.filter((c) => c.key === 'PRI').map((c) => c.name)
}

function pickValues(table: DatabaseTable, input: unknown, mode: 'insert' | 'update'): { columns: DatabaseColumn[]; values: Array<string | number | null> } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest('缺少字段数据')
  const raw = input as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (!table.columns.some((c) => c.name === key)) throw badRequest(`字段「${key}」不存在`)
  }
  const cols: DatabaseColumn[] = []
  const values: Array<string | number | null> = []
  for (const col of table.columns) {
    if (!(col.name in raw)) continue
    const extra = (col.extra || '').toLowerCase()
    const auto = extra.includes('auto_increment')
    if (mode === 'update' && col.key === 'PRI') continue
    if (mode === 'insert' && auto && (raw[col.name] === '' || raw[col.name] === null || raw[col.name] === undefined)) continue
    if (extra.includes('generated') && raw[col.name] === undefined) continue
    cols.push(col)
    values.push(coerceCell(col, raw[col.name]))
  }
  if (!cols.length) throw badRequest(mode === 'insert' ? '请填写至少一个字段' : '没有可更新的字段')
  return { columns: cols, values }
}

function pickPk(table: DatabaseTable, input: unknown): { columns: DatabaseColumn[]; values: Array<string | number | null> } {
  const pks = table.columns.filter((c) => c.key === 'PRI')
  if (!pks.length) throw badRequest('该数据表没有主键，无法进行可视化编辑', 'no_primary_key')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest('缺少主键值', 'pk_missing')
  const raw = input as Record<string, unknown>
  const values: Array<string | number | null> = []
  for (const col of pks) {
    if (!(col.name in raw) || raw[col.name] === null || raw[col.name] === undefined || raw[col.name] === '') {
      throw badRequest(`缺少主键字段「${col.name}」的值`, 'pk_missing')
    }
    const v = coerceCell(col, raw[col.name])
    if (v === null) throw badRequest(`主键字段「${col.name}」的值无效`, 'pk_invalid')
    values.push(v)
  }
  return { columns: pks, values }
}

function rowValues(table: DatabaseTable, row: Record<string, unknown>): Array<string | number | null> {
  return table.columns.map((c) => normalizeCell(row[c.name]))
}

export async function getTableRows(
  row: ResourceRow,
  tableName: string,
  opts: { database?: string; limit?: number; offset?: number } = {},
): Promise<TableRows> {
  if (row.type !== 'database') throw badRequest('该资源不是数据库')
  const limit = Math.min(200, Math.max(1, Math.floor(Number(opts.limit) || 50)))
  const offset = Math.max(0, Math.floor(Number(opts.offset) || 0))
  const schema = await getDatabaseSchema(row, opts.database, true)
  const table = findTable(schema, tableName)
  const pks = pkColumns(table)
  const order = pks.length ? ` ORDER BY ${pks.map(quoteIdent).join(', ')}` : ''
  const sql = `SELECT * FROM ${quoteIdent(table.name)}${order} LIMIT ? OFFSET ?`

  if (isDemo(row)) {
    const db = demoDbOrFail(row)
    try {
      const total = Number((db.prepare(`SELECT COUNT(*) AS c FROM ${quoteIdent(table.name)}`).get() as any)?.c || 0)
      let rows: Record<string, unknown>[]
      try {
        rows = db.prepare(sql).all(limit, offset) as any[]
      } catch (err: any) {
        throw badRequest(`读取数据失败：${String(err?.message || err)}`, 'sql_error')
      }
      return {
        database: schema.database,
        table: table.name,
        columns: table.columns,
        primaryKey: pks,
        rows: rows.map((r) => rowValues(table, r)),
        total,
        limit,
        offset,
      }
    } finally {
      db.close()
    }
  }

  let conn: mysql.Connection | null = null
  try {
    conn = await openMysql(row, opts.database)
    const [countRows] = await boundedQuery(conn, `SELECT COUNT(*) AS c FROM ${quoteIdent(table.name)}`)
    const total = Number((countRows as any[])?.[0]?.c || 0)
    const [rows] = await boundedQuery(conn, sql, [limit, offset])
    return {
      database: schema.database,
      table: table.name,
      columns: table.columns,
      primaryKey: pks,
      rows: (rows as any[]).map((r) => rowValues(table, r)),
      total,
      limit,
      offset,
    }
  } catch (err) {
    throw mysqlError(err)
  } finally {
    if (conn) await conn.end().catch(() => undefined)
  }
}

export async function insertTableRow(
  row: ResourceRow,
  tableName: string,
  valuesInput: unknown,
  database?: string,
): Promise<RowMutationResult> {
  if (row.type !== 'database') throw badRequest('该资源不是数据库')
  const schema = await getDatabaseSchema(row, database)
  const table = findTable(schema, tableName)
  const picked = pickValues(table, valuesInput, 'insert')
  const sql = `INSERT INTO ${quoteIdent(table.name)} (${picked.columns.map((c) => quoteIdent(c.name)).join(', ')}) VALUES (${picked.columns.map(() => '?').join(', ')})`

  if (isDemo(row)) {
    const db = demoDbOrFail(row)
    try {
      const info = db.prepare(sql).run(...picked.values)
      const affected = Number(info.changes || 0)
      return { affectedRows: affected, insertId: info.lastInsertRowid !== undefined ? Number(info.lastInsertRowid) : null, message: `已新增 ${affected} 行` }
    } catch (err: any) {
      throw badRequest(`新增数据失败：${String(err?.message || err)}`, 'sql_error')
    } finally {
      db.close()
    }
  }
  let conn: mysql.Connection | null = null
  try {
    conn = await openMysql(row, database)
    const [res] = await boundedQuery(conn, sql, picked.values)
    const header = res as any
    return { affectedRows: Number(header.affectedRows || 0), insertId: header.insertId ?? null, message: `已新增 ${Number(header.affectedRows || 0)} 行` }
  } catch (err) {
    throw mysqlError(err)
  } finally {
    if (conn) await conn.end().catch(() => undefined)
  }
}

export async function updateTableRow(
  row: ResourceRow,
  tableName: string,
  pkInput: unknown,
  valuesInput: unknown,
  database?: string,
): Promise<RowMutationResult> {
  if (row.type !== 'database') throw badRequest('该资源不是数据库')
  const schema = await getDatabaseSchema(row, database)
  const table = findTable(schema, tableName)
  const pk = pickPk(table, pkInput)
  const picked = pickValues(table, valuesInput, 'update')
  const sql = `UPDATE ${quoteIdent(table.name)} SET ${picked.columns.map((c) => `${quoteIdent(c.name)} = ?`).join(', ')} WHERE ${pk.columns.map((c) => `${quoteIdent(c.name)} = ?`).join(' AND ')}`
  const params = [...picked.values, ...pk.values]

  if (isDemo(row)) {
    const db = demoDbOrFail(row)
    try {
      const info = db.prepare(sql).run(...params)
      return { affectedRows: Number(info.changes || 0), message: `已更新 ${Number(info.changes || 0)} 行` }
    } catch (err: any) {
      throw badRequest(`更新数据失败：${String(err?.message || err)}`, 'sql_error')
    } finally {
      db.close()
    }
  }
  let conn: mysql.Connection | null = null
  try {
    conn = await openMysql(row, database)
    const [res] = await boundedQuery(conn, sql, params)
    const header = res as any
    return { affectedRows: Number(header.affectedRows || 0), message: `已更新 ${Number(header.affectedRows || 0)} 行` }
  } catch (err) {
    throw mysqlError(err)
  } finally {
    if (conn) await conn.end().catch(() => undefined)
  }
}

export async function deleteTableRow(
  row: ResourceRow,
  tableName: string,
  pkInput: unknown,
  database?: string,
): Promise<RowMutationResult> {
  if (row.type !== 'database') throw badRequest('该资源不是数据库')
  const schema = await getDatabaseSchema(row, database)
  const table = findTable(schema, tableName)
  const pk = pickPk(table, pkInput)
  const sql = `DELETE FROM ${quoteIdent(table.name)} WHERE ${pk.columns.map((c) => `${quoteIdent(c.name)} = ?`).join(' AND ')}`

  if (isDemo(row)) {
    const db = demoDbOrFail(row)
    try {
      const info = db.prepare(sql).run(...pk.values)
      return { affectedRows: Number(info.changes || 0), message: `已删除 ${Number(info.changes || 0)} 行` }
    } catch (err: any) {
      throw badRequest(`删除数据失败：${String(err?.message || err)}`, 'sql_error')
    } finally {
      db.close()
    }
  }
  let conn: mysql.Connection | null = null
  try {
    conn = await openMysql(row, database)
    const [res] = await boundedQuery(conn, sql, pk.values)
    const header = res as any
    return { affectedRows: Number(header.affectedRows || 0), message: `已删除 ${Number(header.affectedRows || 0)} 行` }
  } catch (err) {
    throw mysqlError(err)
  } finally {
    if (conn) await conn.end().catch(() => undefined)
  }
}
