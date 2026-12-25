import { createServer } from 'node:http'
import { lstatSync, unlinkSync } from 'node:fs'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { normalizeMac, sendDirectWakeOnLan } from './services/wol.ts'

const path = process.env.JUMP_WOL_SOCKET
if (!path) throw new Error('JUMP_WOL_SOCKET is required')

// Only reclaim a stale Unix socket after an unclean shutdown.
if (process.platform !== 'win32' && lstatSync(path, { throwIfNoEntry: false })) {
  if (!lstatSync(path).isSocket()) throw new Error('Expected a socket')
  const probe = createConnection(path)
  try {
    await once(probe, 'connect')
    throw new Error('WOL relay already running')
  } catch (err) {
    if (err.code !== 'ECONNREFUSED') throw err
    unlinkSync(path)
  } finally {
    probe.destroy()
  }
}

process.umask(0o077)
const server = createServer({ maxHeaderSize: 1024 }, async (req, res) => {
  res.setHeader('Connection', 'close')
  if (req.method === 'GET' && req.url === '/health') return res.writeHead(204).end()
  const mac = req.headers['x-wol-mac']
  if (req.method !== 'POST' || req.url !== '/wake' || req.headers['content-length'] !== '0'
    || typeof mac !== 'string' || normalizeMac(mac) !== mac) {
    return res.writeHead(400).end()
  }
  try {
    await sendDirectWakeOnLan(mac)
    res.writeHead(204).end()
  } catch {
    res.writeHead(502).end()
  }
})
server.maxConnections = 32
server.setTimeout(5000, socket => socket.destroy())
server.listen(path, () => process.send?.('ready'))
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => server.close(() => process.exit(0)))
}
