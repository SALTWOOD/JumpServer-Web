import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const IS_PROD = process.env.NODE_ENV === 'production'
export const DEMO_MODE =
  process.env.JUMP_DEMO_MODE === '1' ||
  (process.env.JUMP_DEMO_MODE === undefined && !IS_PROD)
export const PORT = Number(process.env.PORT || (IS_PROD ? 3000 : 8787))
export const HOST = process.env.HOST || '0.0.0.0'
export const DATA_DIR = process.env.JUMP_DATA_DIR
  ? path.resolve(process.env.JUMP_DATA_DIR)
  : path.join(ROOT, 'data')
export const DIST_DIR = path.join(ROOT, 'dist')
export const APP_NAME = 'Jump'
export const APP_VERSION = '1.0.0'
export const SESSION_TTL_DAYS = Number(process.env.JUMP_SESSION_TTL_DAYS || 14)

fs.mkdirSync(DATA_DIR, { recursive: true })
export const DB_PATH = path.join(DATA_DIR, 'jump.sqlite3')
