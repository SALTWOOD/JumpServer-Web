import { get, parseJson } from '../lib/db.js'
import { decryptSecret } from '../lib/crypto.js'
import { badRequest } from '../lib/http.js'
import type { SecretSlot } from '../../shared/types.js'

export interface VaultSecret {
  kind: string
  payload: Record<string, any>
  updatedAt: string
}

export function getVaultSecret(resourceId: string, slot: SecretSlot): VaultSecret | null {
  const row = get<{ kind: string; ciphertext: string; updated_at: string }>(
    'SELECT kind, ciphertext, updated_at FROM vault_secrets WHERE resource_id = ? AND slot = ?',
    resourceId,
    slot,
  )
  if (!row) return null
  try {
    return { kind: row.kind, payload: parseJson<Record<string, any>>(decryptSecret(row.ciphertext), {}), updatedAt: row.updated_at }
  } catch {
    throw badRequest('凭据解密失败，请管理员重新保存该资源的凭据', 'vault_decrypt_failed')
  }
}

export function requireVaultSecret(resourceId: string, slot: SecretSlot): VaultSecret {
  const secret = getVaultSecret(resourceId, slot)
  if (!secret) throw badRequest('该会话尚未托管凭据，请联系管理员在资源设置中补充', 'secret_missing')
  return secret
}
