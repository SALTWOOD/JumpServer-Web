import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'

// libsodium-wrappers 0.7.16 ships a broken ESM entry (it imports ./libsodium.mjs
// relative to its own dist folder); loading the CJS build through createRequire
// works reliably under both tsx and Node ESM.
const require = createRequire(import.meta.url)
const sodium: any = require('libsodium-wrappers')

let readyPromise: Promise<void> | null = null

export async function initSodium(): Promise<void> {
  if (!readyPromise) readyPromise = sodium.ready as Promise<void>
  await readyPromise
}

export function sha256(...parts: (Buffer | Uint8Array | string)[]): Buffer {
  const h = createHash('sha256')
  for (const p of parts) h.update(typeof p === 'string' ? Buffer.from(p, 'utf8') : p)
  return h.digest()
}

/** Decode a RustDesk key string (standard base64, may contain whitespace) into a 32-byte Ed25519 public key. */
export function parseServerKey(input: string | undefined | null): Buffer | null {
  const s = String(input || '').replace(/\s+/g, '')
  if (!s) return null
  try {
    const b = Buffer.from(s, 'base64')
    return b.length === 32 ? b : null
  } catch {
    return null
  }
}

export function verifyDetached(signature: Buffer, message: Buffer, publicKey: Buffer): boolean {
  try {
    if (signature.length !== sodium.crypto_sign_BYTES || publicKey.length !== sodium.crypto_sign_PUBLICKEYBYTES) return false
    return !!sodium.crypto_sign_verify_detached(signature, message, publicKey)
  } catch {
    return false
  }
}

export function signDetached(message: Buffer, secretKey: Buffer): Buffer {
  return Buffer.from(sodium.crypto_sign_detached(message, secretKey))
}

/** sodiumoxide `sign::verify`: signed blob = 64-byte Ed25519 signature followed by the message. */
export function signOpen(signed: Buffer, publicKey: Buffer): Buffer | null {
  if (signed.length < 64) return null
  const sig = signed.subarray(0, 64)
  const msg = signed.subarray(64)
  return verifyDetached(sig, msg, publicKey) ? Buffer.from(msg) : null
}

/** sodiumoxide `sign::sign`: returns signature || message. */
export function signMessage(message: Buffer, secretKey: Buffer): Buffer {
  return Buffer.concat([signDetached(message, secretKey), message])
}

export function edKeyPair(): { publicKey: Buffer; secretKey: Buffer } {
  const kp = sodium.crypto_sign_keypair()
  return { publicKey: Buffer.from(kp.publicKey), secretKey: Buffer.from(kp.privateKey) }
}

export interface SymmetricKeyMsg {
  /** Ephemeral X25519 public key (32 bytes) of the initiator. */
  ourPk: Buffer
  /** The random secretbox key sealed to the responder's ephemeral key (48 bytes). */
  sealedKey: Buffer
  /** The raw shared stream key (32 bytes) before direction splitting. */
  key: Buffer
}

/** Mirrors RustDesk `create_symmetric_key_msg`: ephemeral X25519 + random secretbox key sealed with a zero nonce. */
export function createSymmetricKeyMsg(theirPk: Buffer): SymmetricKeyMsg {
  if (theirPk.length !== 32) throw new Error('invalid peer ephemeral public key length')
  const kp = sodium.crypto_box_keypair()
  const key = Buffer.from(sodium.crypto_secretbox_keygen())
  const nonce = new Uint8Array(24)
  const sealed = Buffer.from(sodium.crypto_box_easy(key, nonce, theirPk, kp.privateKey))
  return { ourPk: Buffer.from(kp.publicKey), sealedKey: sealed, key }
}

/** Recipient side of `createSymmetricKeyMsg` (used by tests / simulated peers). */
export function openSymmetricKeyMsg(
  theirPk: Buffer,
  sealedKey: Buffer,
  ourKeyPair: { publicKey: Buffer; privateKey: Buffer },
): Buffer {
  const nonce = new Uint8Array(24)
  const key = sodium.crypto_box_open_easy(sealedKey, nonce, theirPk, ourKeyPair.privateKey)
  if (!key || key.length !== 32) throw new Error('failed to open symmetric key')
  return Buffer.from(key)
}

export function boxKeyPair(): { publicKey: Buffer; privateKey: Buffer } {
  const kp = sodium.crypto_box_keypair()
  return { publicKey: Buffer.from(kp.publicKey), privateKey: Buffer.from(kp.privateKey) }
}

export interface KxTranscript {
  initiatorPk: Buffer
  responderPk: Buffer
  advertised: number
  picked: number
}

export function deriveSubkey(key: Buffer, direction: 1 | 2, t: KxTranscript): Buffer {
  const buf = Buffer.alloc(8 + 1 + 4 + 4 + 32 + 32)
  let o = 0
  Buffer.from('rdkx-spl', 'ascii').copy(buf, o)
  o += 8
  buf[o++] = direction
  buf.writeUInt32LE(t.advertised >>> 0, o)
  o += 4
  buf.writeUInt32LE(t.picked >>> 0, o)
  o += 4
  Buffer.from(t.initiatorPk).copy(buf, o)
  o += 32
  Buffer.from(t.responderPk).copy(buf, o)
  return Buffer.from(sodium.crypto_generichash(32, buf, key))
}

export function secretboxSeal(plain: Buffer, nonce: Buffer, key: Buffer): Buffer {
  return Buffer.from(sodium.crypto_secretbox_easy(plain, nonce, key))
}

export function secretboxOpen(sealed: Buffer, nonce: Buffer, key: Buffer): Buffer | null {
  try {
    return Buffer.from(sodium.crypto_secretbox_open_easy(sealed, nonce, key))
  } catch {
    return null
  }
}

export function randomBytes(n: number): Buffer {
  return Buffer.from(sodium.randombytes_buf(n))
}
