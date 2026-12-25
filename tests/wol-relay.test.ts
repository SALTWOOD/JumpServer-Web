import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { buildMagicPacket, sendWakeOnLan } from '../server/services/wol.js'

const name = 'jump-' + randomUUID()
const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(tmpdir(), name)
const mac = '12:34:56:78:9A:BC'
const udp = createSocket('udp4')
udp.bind(0, '127.0.0.1')
await once(udp, 'listening')
const packets: Buffer[] = []
udp.on('message', data => packets.push(data))
process.env.JUMP_WOL_SOCKET = socketPath
process.env.JUMP_WOL_BROADCAST = '127.0.0.1'
process.env.JUMP_WOL_PORT = String(udp.address().port)

function call(method: string, path: string, value: string) {
  return new Promise<number | undefined>((resolve, reject) => {
    const req = request({
      socketPath, method, path, agent: false, signal: AbortSignal.timeout(3000),
      headers: { 'X-WOL-MAC': value, 'Content-Length': '0' },
    }, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
}

const child = fork(new URL('../server/wol-relay.mjs', import.meta.url), [], {
  execArgv: ['--import', 'tsx'],
})
const exited = once(child, 'exit')
try {
  const [ready] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(10000) }), exited])
  assert.equal(ready, 'ready')
  assert.equal(await call('GET', '/health', mac), 204)
  assert.equal(await call('POST', '/wake', 'FF:FF:FF:FF:FF:FF'), 400)
  assert.equal(await call('POST', '/wake', 'bogus'), 400)
  assert.equal(await call('POST', '/wake?port=123', mac), 400)
  assert.equal(await call('GET', '/wake', mac), 400)
  const received = once(udp, 'message', { signal: AbortSignal.timeout(3000) })
  await sendWakeOnLan('123456789abc', { port: 1 })
  await received
  child.kill()
  await exited
  await assert.rejects(sendWakeOnLan(mac))
  assert.deepEqual(packets, [buildMagicPacket(mac)])
  console.log('WOL relay checks passed')
} finally {
  if (child.exitCode === null && !child.killed) child.kill()
  udp.close()
}
