import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { createAuthLimit } from '../server/lib/auth-limit.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.NODE_ENV = 'production'
process.env.JUMP_DATA_DIR = mkdtempSync(join(tmpdir(), 'jump-production-'))
process.env.JUMP_DEMO_MODE = '1'
process.env.JUMP_PUBLIC_ORIGIN = 'https://jump.example.com'
process.env.JUMP_PROXY_CIDR = '127.0.0.1'
const { buildApp } = await import('../server/app.js')
const headers = { 'x-forwarded-proto': 'https', host: 'jump.example.com' }
for (const trusted of ['0', '1']) {
  process.env.JUMP_TRUST_PROXY = trusted
  const app = await buildApp()
  try {
    assert.equal((await app.inject('/api/health')).statusCode, 403)
    assert.equal((await app.inject({ url: '/api/health', headers })).statusCode, trusted === '1' ? 200 : 403)
    if (trusted === '1') {
      assert.equal((await app.inject({ url: '/api/health', headers, remoteAddress: '192.0.2.1' })).statusCode, 403)
      assert.deepEqual((await app.inject({ url: '/api/meta', headers })).json(), { needsSetup: true })
      assert.deepEqual((await app.inject({ url: '/api/auth/session', headers })).json(), { user: null })
      const meta = await app.inject({ url: '/api/meta', headers })
      assert.match(String(meta.headers['content-security-policy']), /script-src 'self';/)
      const setup = await app.inject({ method: 'POST', url: '/api/auth/setup/options', headers, payload: { name: 'Admin', email: 'admin@example.com' } })
      assert.equal(setup.json().options.authenticatorSelection.userVerification, 'required')
      const options = await app.inject({ method: 'POST', url: '/api/auth/login/options', headers })
      assert.equal(options.json().options.userVerification, 'required')
      const login = await app.inject({ method: 'POST', url: '/api/demo/login', headers })
      assert.equal(login.statusCode, 403)
      assert.equal(login.json().code, 'demo_disabled')

      const { get } = await import('../server/lib/db.js')
      const count = () => get('SELECT COUNT(*) AS n FROM webauthn_challenges')!.n
      const requestOptions = (ip: string) => app.inject({
        method: 'POST', url: '/api/auth/login/options', headers: { ...headers, 'x-forwarded-for': ip },
      })
      for (let i = 0; i < 30; i++) assert.equal((await requestOptions('192.0.2.2')).statusCode, 200)
      const before = count()
      const blocked = await requestOptions('192.0.2.2')
      assert.equal(blocked.statusCode, 429)
      assert.ok(Number(blocked.headers['retry-after']) > 0)
      assert.equal(count(), before)
      assert.equal((await requestOptions('192.0.2.3')).statusCode, 200)
      const sameIp = { ...headers, 'x-forwarded-for': '192.0.2.2' }
      assert.equal((await app.inject({ url: '/api/invites/invalid', headers: sameIp })).statusCode, 429)
      assert.equal((await app.inject({ url: '/api/auth/session', headers: sameIp })).statusCode, 200)
    }
  } finally {
    await app.close()
  }
}
{
  let time = 0
  const app = Fastify()
  app.get('/', { onRequest: createAuthLimit(() => time) }, async () => ({ ok: true }))
  const request = (id: number) => app.inject({ url: '/', remoteAddress: '192.0.2.' + id })
  try {
    for (let i = 0; i < 600; i++) assert.equal((await request(1 + i % 20)).statusCode, 200)
    time = 59_999
    const blocked = await request(21)
    assert.equal(blocked.statusCode, 429)
    assert.equal(blocked.headers['retry-after'], '1')
    time = 60_000
    assert.equal((await request(1)).statusCode, 200)
    assert.equal((await request(21)).statusCode, 200)
  } finally {
    await app.close()
  }
}
const { requireFingerprint, verifyHost } = await import('../server/services/ssh-host.js')
const key = Buffer.from('abc')
const pin = requireFingerprint('SHA256:ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0')
assert.equal(verifyHost(pin)(key), true)
assert.equal(verifyHost(pin)(Buffer.from('other')), false)
assert.equal(verifyHost()(key), false)
assert.throws(() => requireFingerprint(''))

const { checkSftpPath } = await import('../server/services/files.js')
const sftp = {
  lstat(path: string, cb: Function) {
    if (path.endsWith('/new')) return cb({ code: 2 })
    cb(null, { isDirectory: () => path === '/srv', isFile: () => path === '/srv/file' })
  },
}
await checkSftpPath(sftp, '/srv/file')
await checkSftpPath(sftp, '/srv/new', true)
await assert.rejects(checkSftpPath(sftp, '/srv/link/new', true))
await assert.rejects(checkSftpPath(sftp, '/srv/link', true))
await assert.rejects(checkSftpPath(sftp, '/srv/new'))

const { boundedQuery } = await import('../server/services/database.js')
const { EventEmitter } = await import('node:events')
function mockQuery(count: number, value: string) {
  const events = new EventEmitter()
  let stopped = false
  const conn = {
    connection: { query: () => events, stream: { destroy() { stopped = true } } },
    destroy() {},
  }
  const result = boundedQuery(conn as unknown as import('mysql2/promise').Connection, 'SELECT value', [], true)
  events.emit('fields', [{ name: 'value' }])
  for (let i = 0; i < count && !stopped; i++) events.emit('result', { value })
  events.emit('end')
  assert.equal(stopped, true)
  return result
}
const [rows, , truncated] = await mockQuery(2000, 'ok')
assert.equal((rows as unknown[]).length, 1000)
assert.equal(truncated, true)
await assert.rejects(mockQuery(10, 'a'.repeat(1024 * 1024)), { code: 'result_too_large' })
console.log('Production checks passed')
