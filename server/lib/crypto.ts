import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from '../config.js'

let masterKey: Buffer | null = null

function loadMasterKey(): Buffer {
  const fromEnv = process.env.JUMP_MASTER_KEY
  if (fromEnv) {
    const key = Buffer.from(fromEnv, 'base64')
    if (key.length !== 32) {
      throw new Error('JUMP_MASTER_KEY must be 32 bytes encoded as base64')
    }
    return key
  }
  const keyPath = path.join(DATA_DIR, 'master.key')
  if (fs.existsSync(keyPath)) {
    const key = Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'base64')
    if (key.length !== 32) throw new Error(`Invalid master key at ${keyPath}`)
    return key
  }
  const key = crypto.randomBytes(32)
  fs.writeFileSync(keyPath, key.toString('base64'), { mode: 0o600 })
  return key
}

export function getMasterKey(): Buffer {
  if (!masterKey) masterKey = loadMasterKey()
  return masterKey
}

/** AES-256-GCM at-rest encryption for vault secrets. */
export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', getMasterKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`
}

export function decryptSecret(payload: string): string {
  const parts = payload.split('.')
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Unsupported secret format')
  const iv = Buffer.from(parts[1], 'base64url')
  const tag = Buffer.from(parts[2], 'base64url')
  const ciphertext = Buffer.from(parts[3], 'base64url')
  const decipher = crypto.createDecipheriv('aes-256-gcm', getMasterKey(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url')
}

export function sha256hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

export function randomId(prefix: string, bytes = 6): string {
  return `${prefix}_${crypto.randomBytes(bytes).toString('hex')}`
}
