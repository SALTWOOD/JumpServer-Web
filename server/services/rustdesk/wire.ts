import net from 'node:net'
import { deriveSubkey, secretboxOpen, secretboxSeal, type KxTranscript } from './crypto.js'

/** RustDesk BytesCodec: little-endian length shifted left by 2, low 2 bits = header bytes - 1. */
export function encodeFrame(payload: Buffer): Buffer {
  const len = payload.length
  let header: Buffer
  if (len <= 0x3f) {
    header = Buffer.from([(len << 2) & 0xff])
  } else if (len <= 0x3fff) {
    header = Buffer.alloc(2)
    header.writeUInt16LE(((len << 2) | 1) & 0xffff, 0)
  } else if (len <= 0x3fffff) {
    const h = (len << 2) | 2
    header = Buffer.alloc(3)
    header.writeUInt16LE(h & 0xffff, 0)
    header[2] = (h >>> 16) & 0xff
  } else {
    header = Buffer.alloc(4)
    header.writeUInt32LE(((len << 2) | 3) >>> 0, 0)
  }
  return Buffer.concat([header, payload])
}

/** Incremental parser for RustDesk frames. */
export class FrameParser {
  private buf: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): Buffer[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
    const out: Buffer[] = []
    for (;;) {
      if (this.buf.length < 1) break
      const headLen = (this.buf[0] & 0x03) + 1
      if (this.buf.length < headLen) break
      let v = 0
      for (let i = 0; i < headLen; i++) v |= this.buf[i] << (8 * i)
      const len = (v >>> 2) >>> 0
      if (len > 64 * 1024 * 1024) throw new Error('frame too large')
      if (this.buf.length < headLen + len) break
      out.push(Buffer.from(this.buf.subarray(headLen, headLen + len)))
      this.buf = Buffer.from(this.buf.subarray(headLen + len))
    }
    return out
  }
}

interface EncryptState {
  sendKey: Buffer
  recvKey: Buffer
  sendCtr: number
  recvCtr: number
}

interface Waiter {
  resolve: (v: Buffer | null) => void
  timer?: NodeJS.Timeout
}

function nonceFor(ctr: number): Buffer {
  const n = Buffer.alloc(24)
  n.writeBigUInt64LE(BigInt(ctr), 0)
  return n
}

/**
 * A framed, optionally secretbox-encrypted RustDesk stream over TCP.
 * Mirrors `hbb_common::tcp::FramedStream` (BytesCodec + `Encrypt`).
 */
export class RustDeskLink {
  private socket: net.Socket
  private parser = new FrameParser()
  private rawQueue: Buffer[] = []
  private waiters: Waiter[] = []
  private enc: EncryptState | null = null
  private closed = false
  lastError: Error | null = null
  onClose: (() => void) | null = null
  onFrame: ((payload: Buffer) => void) | null = null

  private constructor(socket: net.Socket) {
    this.socket = socket
    socket.setNoDelay(true)
    socket.on('data', (chunk: Buffer) => this.onData(chunk))
    socket.on('error', (err) => {
      this.lastError = err
      this.finish()
    })
    socket.on('close', () => this.finish())
  }

  /** Wrap an already accepted socket (used by tests and in-process peers). */
  static fromSocket(socket: net.Socket): RustDeskLink {
    return new RustDeskLink(socket)
  }

  /** Connect with a timeout. */
  static connect(host: string, port: number, timeoutMs = 12000): Promise<RustDeskLink> {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host, port })
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        socket.destroy()
        reject(new Error(`连接 ${host}:${port} 超时`))
      }, timeoutMs)
      socket.once('connect', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(new RustDeskLink(socket))
      })
      socket.once('error', (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
      })
    })
  }

  get isClosed() {
    return this.closed
  }

  private onData(chunk: Buffer): void {
    let frames: Buffer[]
    try {
      frames = this.parser.push(chunk)
    } catch (err: any) {
      this.lastError = err instanceof Error ? err : new Error(String(err))
      this.socket.destroy()
      this.finish()
      return
    }
    if (this.onFrame) {
      // Callback mode decrypts immediately with the currently active state.
      for (const raw of frames) {
        let payload = raw
        if (this.enc) {
          this.enc.recvCtr += 1
          const opened = secretboxOpen(raw, nonceFor(this.enc.recvCtr), this.enc.recvKey)
          if (!opened) {
            this.lastError = new Error('RustDesk 加密帧校验失败（密钥不匹配或被篡改）')
            this.socket.destroy()
            this.finish()
            return
          }
          payload = opened
        }
        try {
          this.onFrame(payload)
        } catch {
          /* listener errors must not break the stream */
        }
      }
      return
    }
    // 延迟解密：按读取时的密钥状态解密，与 RustDesk 行为一致。
    for (const raw of frames) this.rawQueue.push(raw)
    while (this.rawQueue.length && this.waiters.length) {
      const w = this.waiters.shift() as Waiter
      if (w.timer) clearTimeout(w.timer)
      w.resolve(this.consumeNext())
    }
  }

  /** Decrypt (if encryption is active) and return the next queued payload, or null on failure/close. */
  private consumeNext(): Buffer | null {
    const raw = this.rawQueue.shift()
    if (!raw) return null
    if (!this.enc) return raw
    this.enc.recvCtr += 1
    const opened = secretboxOpen(raw, nonceFor(this.enc.recvCtr), this.enc.recvKey)
    if (!opened) {
      this.lastError = new Error('RustDesk 加密帧校验失败（密钥不匹配或被篡改）')
      try {
        this.socket.destroy()
      } catch {
        /* ignore */
      }
      this.finish()
      return null
    }
    return opened
  }

  private finish(): void {
    if (this.closed) return
    this.closed = true
    for (const w of this.waiters.splice(0)) {
      if (w.timer) clearTimeout(w.timer)
      w.resolve(null)
    }
    try {
      this.onClose?.()
    } catch {
      /* ignore */
    }
  }

  /** Read the next decrypted frame, or null on close/timeout. */
  readFrame(timeoutMs = 0): Promise<Buffer | null> {
    if (this.rawQueue.length) return Promise.resolve(this.consumeNext())
    if (this.closed) return Promise.resolve(null)
    return new Promise((resolve) => {
      const w: Waiter = { resolve }
      if (timeoutMs > 0) {
        w.timer = setTimeout(() => {
          const idx = this.waiters.indexOf(w)
          if (idx >= 0) this.waiters.splice(idx, 1)
          resolve(null)
        }, timeoutMs)
      }
      this.waiters.push(w)
    })
  }

  /** Send a raw payload using the length-prefixed RustDesk framing (encrypted once enabled). */
  sendFrame(payload: Buffer): void {
    if (this.closed) throw new Error('连接已关闭')
    let data = payload
    if (this.enc) {
      this.enc.sendCtr += 1
      data = secretboxSeal(payload, nonceFor(this.enc.sendCtr), this.enc.sendKey)
    }
    this.socket.write(encodeFrame(data))
  }

  /** Enable v0 (single shared key) stream encryption. */
  enableEncryptionV0(key: Buffer): void {
    this.enc = { sendKey: key, recvKey: key, sendCtr: 0, recvCtr: 0 }
  }

  /** Enable version-1 split stream encryption (`Encrypt::new_split`). */
  enableEncryptionSplit(key: Buffer, isInitiator: boolean, transcript: KxTranscript): void {
    const initiator = deriveSubkey(key, 1, transcript)
    const responder = deriveSubkey(key, 2, transcript)
    this.enc = {
      sendKey: isInitiator ? initiator : responder,
      recvKey: isInitiator ? responder : initiator,
      sendCtr: 0,
      recvCtr: 0,
    }
  }

  get encrypted(): boolean {
    return !!this.enc
  }

  close(): void {
    try {
      this.socket.destroy()
    } catch {
      /* ignore */
    }
    this.finish()
  }
}
