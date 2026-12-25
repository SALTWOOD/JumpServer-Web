import { createHash } from 'node:crypto'
import { badRequest } from '../lib/http.js'

export function requireFingerprint(value: unknown): string {
  const pin = String(value || '').trim()
  if (!/^SHA256:[A-Za-z0-9+/]{43}$/.test(pin) || Buffer.from(pin.slice(7), 'base64').toString('base64').slice(0, -1) !== pin.slice(7)) {
    throw badRequest('请填写有效的 OpenSSH SHA256 主机指纹')
  }
  return pin
}

export function verifyHost(pin?: string) {
  return (key: Buffer): boolean => !!pin && pin === 'SHA256:' + createHash('sha256').update(key).digest('base64').slice(0, -1)
}
