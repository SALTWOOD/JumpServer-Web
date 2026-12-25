import assert from 'node:assert/strict'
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
      const login = await app.inject({ method: 'POST', url: '/api/demo/login', headers })
      assert.equal(login.statusCode, 403)
      assert.equal(login.json().code, 'demo_disabled')
    }
  } finally {
    await app.close()
  }
}
console.log('Production checks passed')
