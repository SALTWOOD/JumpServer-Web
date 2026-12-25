import { request } from 'node:http'
import dgram from 'node:dgram'

export interface WakeOnLanResult {
  broadcast: string
  port: number
}

/** 规范化 MAC 地址为 AA:BB:CC:DD:EE:FF；支持 : - . 分隔或 12 位十六进制，拒绝组播/全零地址。 */
export function normalizeMac(input: unknown): string | null {
  const compact = String(input ?? '').trim().replace(/[-:.\s]/g, '').toUpperCase()
  if (!/^[0-9A-F]{12}$/.test(compact)) return null
  if (compact === '000000000000') return null
  const octets = compact.match(/../g) as string[]
  if (parseInt(octets[0], 16) & 0x01) return null
  return octets.join(':')
}

export function buildMagicPacket(mac: string): Buffer {
  const normalized = normalizeMac(mac)
  if (!normalized) throw new Error('Invalid MAC address')
  const macBytes = Buffer.from(normalized.replace(/:/g, ''), 'hex')
  const packet = Buffer.alloc(6 + 16 * 6)
  packet.fill(0xff, 0, 6)
  for (let i = 0; i < 16; i++) macBytes.copy(packet, 6 + i * 6)
  return packet
}

function wolTarget(opts: { broadcast?: string; port?: number }): WakeOnLanResult {
  const envPort = Number(process.env.JUMP_WOL_PORT)
  const port = opts.port && opts.port > 0 && opts.port <= 65535 ? opts.port : Number.isInteger(envPort) && envPort > 0 && envPort <= 65535 ? envPort : 9
  const broadcast = (opts.broadcast || process.env.JUMP_WOL_BROADCAST || '255.255.255.255').trim() || '255.255.255.255'
  return { broadcast, port }
}

/** 通过 UDP 广播发送 WOL 魔术包（6×0xFF + 16×MAC，共 102 字节）。 */
export async function sendDirectWakeOnLan(mac: string, opts: { broadcast?: string; port?: number } = {}): Promise<WakeOnLanResult> {
  const packet = buildMagicPacket(mac)
  const target = wolTarget(opts)
  await new Promise<void>((resolve, reject) => {
    const socket = dgram.createSocket('udp4')
    let settled = false
    const timer = setTimeout(() => finish(new Error('WOL send timeout')), 3000)
    const finish = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        socket.close()
      } catch {
        /* ignore */
      }
      if (err) reject(err)
      else resolve()
    }
    socket.once('error', (err) => finish(err))
    socket.bind(() => {
      try {
        socket.setBroadcast(true)
        socket.send(packet, 0, packet.length, target.port, target.broadcast, (err) => finish(err || undefined))
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)))
      }
    })
  })
  return target
}

/** A configured relay is mandatory. Never retry a failed request on another network. */
export async function sendWakeOnLan(mac: string, opts: { broadcast?: string; port?: number } = {}) {
  const socketPath = process.env.JUMP_WOL_SOCKET
  if (!socketPath) return sendDirectWakeOnLan(mac, opts)
  const normalized = normalizeMac(mac)
  if (!normalized) throw new Error('Invalid MAC address')
  await new Promise<void>((resolve, reject) => {
    const req = request({
      socketPath,
      method: 'POST',
      path: '/wake',
      agent: false,
      headers: { 'X-WOL-MAC': normalized, 'Content-Length': '0' },
      signal: AbortSignal.timeout(5000),
    }, (res) => {
      res.resume()
      if (res.statusCode === 204) resolve()
      else reject(new Error('WOL relay rejected request'))
    })
    req.on('error', reject)
    req.end()
  })
}
