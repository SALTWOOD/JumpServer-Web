/**
 * Jump · end-to-end API + protocol tests
 *
 * Runs against an isolated temporary data directory with JUMP_DEMO_MODE=1.
 * REST calls use Fastify's `inject()`, while WebSocket bridge sessions (desktop,
 * terminal, and the RustDesk protocol stack itself) run against a real listener
 * and an in-process fake RustDesk server pair (hbbs + hbbr + controlled peer).
 *
 * Run with:  pnpm test
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import dgram from 'node:dgram'
import http from 'node:http'
import WebSocket from 'ws'

// --- Environment must be set BEFORE importing server modules (config reads env at import time)
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jump-test-'))
process.env.JUMP_DEMO_MODE = '1'
process.env.JUMP_DATA_DIR = TMP
process.env.JUMP_MASTER_KEY = Buffer.alloc(32, 7).toString('base64')
process.env.NODE_ENV = 'test'
delete process.env.JUMP_WOL_SOCKET

const { buildApp } = await import('../server/app.js')
const { startFakeRustDesk } = await import('./fake-rustdesk.js')
const app = await buildApp()
await app.listen({ port: 0, host: '127.0.0.1' })
const addr = app.server.address()
const PORT = typeof addr === 'object' && addr ? addr.port : 0

let passed = 0
const failures: string[] = []

function check(name: string, cond: unknown, extra = ''): void {
  if (cond) {
    passed++
    console.log(`  \u2713 ${name}`)
  } else {
    failures.push(`${name}${extra ? ` — ${extra}` : ''}`)
    console.error(`  \u2717 ${name}${extra ? ` — ${extra}` : ''}`)
  }
}

function parse(res: any): any {
  try {
    return JSON.parse(res.body)
  } catch {
    return res.body
  }
}

function section(title: string): void {
  console.log(`\n\u25B8 ${title}`)
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitFor(fn: () => boolean, timeoutMs = 8000, label = 'condition'): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (fn()) return true
    await sleep(40)
  }
  return fn()
}

function makeClient() {
  const jar = new Map<string, string>()
  const client = {
    jar,
    cookieHeader(): string {
      return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
    },
    async req(
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
      url: string,
      opts: { payload?: any; headers?: Record<string, string>; origin?: string } = {},
    ) {
      const headers: Record<string, string> = { ...(opts.headers || {}) }
      const cookie = client.cookieHeader()
      if (cookie) headers.cookie = cookie
      if (opts.origin) headers.origin = opts.origin
      const res = await app.inject({ method, url, payload: opts.payload, headers })
      const sc = res.headers['set-cookie']
      if (sc) {
        for (const line of Array.isArray(sc) ? sc : [sc]) {
          const first = String(line).split(';')[0]
          const eq = first.indexOf('=')
          if (eq > 0) jar.set(first.slice(0, eq), first.slice(eq + 1))
        }
      }
      return res
    },
  }
  return client
}

/** Minimal WebSocket test client collecting JSON text + RustDesk binary frames. */
function openWs(wsPath: string, client?: { cookieHeader(): string }) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}${wsPath}`, {
    headers: client ? { cookie: client.cookieHeader() } : {},
  })
  const events: any[] = []
  const waiters: { test: (e: any) => boolean; resolve: (e: any) => void; timer: any }[] = []
  let closeCode = 0
  const push = (ev: any) => {
    events.push(ev)
    for (let i = 0; i < waiters.length; i++) {
      const w = waiters[i]
      if (w.test(ev)) {
        waiters.splice(i, 1)
        clearTimeout(w.timer)
        w.resolve(ev)
        return
      }
    }
  }
  ws.on('message', (data: any, isBinary: boolean) => {
    if (isBinary) {
      const b = Buffer.from(data as Buffer)
      const hlen = b.readUInt32LE(0)
      let header: any = null
      try {
        header = JSON.parse(b.subarray(4, 4 + hlen).toString('utf8'))
      } catch {
        header = null
      }
      push({ kind: 'binary', header, data: b.subarray(4 + hlen) })
    } else {
      try {
        push({ kind: 'text', ...JSON.parse(data.toString()) })
      } catch {
        push({ kind: 'raw', raw: data.toString() })
      }
    }
  })
  ws.on('close', (code: number) => {
    closeCode = code
    push({ kind: 'close', code })
  })
  ws.on('error', () => {
    /* surfaced via close / timeout */
  })
  const opened = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', (e) => reject(e))
  })
  function waitEvent(pred: (e: any) => boolean, ms = 15000, label = 'ws event'): Promise<any> {
    const found = events.find(pred)
    if (found) return Promise.resolve(found)
    return new Promise((resolve, reject) => {
      const w = {
        test: pred,
        resolve,
        timer: setTimeout(() => {
          const idx = waiters.indexOf(w)
          if (idx >= 0) waiters.splice(idx, 1)
          const summary = events.map((e) => (e.kind === 'text' ? { type: e.type, code: e.code, message: e.message } : e.kind === 'close' ? `close:${e.code}` : e.kind))
          reject(new Error(`timeout waiting for ${label}; events=${JSON.stringify(summary)}`))
        }, ms),
      }
      waiters.push(w)
    })
  }
  function json(pred: (m: any) => boolean, ms = 15000, label = 'ws message'): Promise<any> {
    return waitEvent((e) => e.kind === 'text' && pred(e), ms, label)
  }
  function binary(ms = 15000): Promise<any> {
    const found = events.find((e) => e.kind === 'binary')
    if (found) return Promise.resolve(found)
    // wait for the next binary frame (not an already-consumed one)
    return waitEvent((e) => e.kind === 'binary' && !e.__seen, ms, 'binary frame').then((e) => {
      e.__seen = true
      return e
    })
  }
  function nextBinary(afterIndex: number, ms = 15000): Promise<any> {
    const found = events.slice(afterIndex).find((e) => e.kind === 'binary')
    if (found) return Promise.resolve(found)
    return waitEvent((e) => e.kind === 'binary' && events.indexOf(e) >= afterIndex, ms, 'next binary frame')
  }
  function send(obj: any): void {
    ws.send(JSON.stringify(obj))
  }
  function close(): void {
    try {
      ws.close()
    } catch {
      /* ignore */
    }
  }
  function textMessages(): any[] {
    return events.filter((e) => e.kind === 'text')
  }
  return {
    ws,
    events,
    opened,
    waitEvent,
    json,
    binary,
    nextBinary,
    send,
    close,
    textMessages,
    get closeCode() {
      return closeCode
    },
  }
}

function b64(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64')
}

function fromB64(s: string): string {
  return Buffer.from(s, 'base64').toString('utf8')
}

const anon = makeClient()
const admin = makeClient()
const member = makeClient()

const adminSecret = 'Sup3r-Secret-Desktop-Pass!'
const shellSecret = 'Sup3r-Secret-Shell-Pass!'
const sftpSecret = 'Sup3r-Secret-Sftp-Pass!'
const RD_PASSWORD = 'Rd-Bridge-Pass-9!'
let testResourceId = ''
let testGrantId = ''
let demoSessionId = ''
let bridgeId = ''
let wrongPassId = ''
let badKeyId = ''
const cleanupResourceIds: string[] = []

try {
  // =========================================================================
  section('1. Health, meta & access control baseline')
  // =========================================================================
  {
    const health = await anon.req('GET', '/api/health')
    check('GET /api/health → 200 ok', health.statusCode === 200 && parse(health).ok === true, health.body.slice(0, 120))

    const meta = parse(await anon.req('GET', '/api/meta'))
    check('GET /api/meta reports demo mode + seeded workspace', meta.demoMode === true && meta.needsSetup === false, JSON.stringify(meta).slice(0, 180))
    check('meta exposes rpID + version', typeof meta.rpID === 'string' && !!meta.rpID && typeof meta.version === 'string')

    const dash = await anon.req('GET', '/api/dashboard')
    check('unauthenticated /api/dashboard → 401', dash.statusCode === 401, `got ${dash.statusCode}`)

    const resList = await anon.req('GET', '/api/resources')
    check('unauthenticated /api/resources → 401', resList.statusCode === 401, `got ${resList.statusCode}`)

    const settings = await anon.req('GET', '/api/settings')
    check('unauthenticated /api/settings → 401/403', [401, 403].includes(settings.statusCode), `got ${settings.statusCode}`)

    const evil = await anon.req('POST', '/api/demo/login', { payload: { role: 'admin' }, origin: 'http://evil.example' })
    check('cross-origin mutating request rejected (CSRF)', evil.statusCode === 403 && parse(evil).code === 'csrf_origin_mismatch', evil.body.slice(0, 120))

    // Auth guards on the storage API; database / website endpoints are still absent
    const oldStorage = await anon.req('GET', '/api/storage/res_backup_s3/list')
    check('unauthenticated storage API → 401', oldStorage.statusCode === 401, `got ${oldStorage.statusCode}`)
    const oldDb = await anon.req('GET', '/api/db/res_order_db/schema')
    check('unauthenticated database API → 401', oldDb.statusCode === 401, `got ${oldDb.statusCode}`)
    const oldSite = await anon.req('GET', '/gateway/site/res_wiki_site/')
    check('unauthenticated website proxy → redirect to login', oldSite.statusCode === 302 && String(oldSite.headers.location).startsWith('/login'), `got ${oldSite.statusCode} ${oldSite.headers.location}`)
    const oldSiteApi = await anon.req('GET', '/api/sites/res_wiki_site/session')
    check('unauthenticated site session API → 401', oldSiteApi.statusCode === 401, `got ${oldSiteApi.statusCode}`)
  }

  // =========================================================================
  section('2. Passkey-only authentication surface')
  // =========================================================================
  {
    const opts = await anon.req('POST', '/api/auth/login/options', { payload: {} })
    const o = parse(opts)
    check('POST /api/auth/login/options → challenge + options', opts.statusCode === 200 && !!o.challengeId && !!o.options?.challenge, opts.body.slice(0, 160))
    check('login options are discoverable (no allowCredentials)', Array.isArray(o.options?.allowCredentials) && o.options.allowCredentials.length === 0)

    const passwordLogin = await anon.req('POST', '/api/auth/login', { payload: { email: 'admin@example.com', password: 'anything' } })
    check('POST /api/auth/login (password) does not exist → 404', passwordLogin.statusCode === 404, `got ${passwordLogin.statusCode}`)

    const badVerify = await anon.req('POST', '/api/auth/login/verify', { payload: { challengeId: o.challengeId, response: { id: 'unknown-credential', response: {} } } })
    check('login verify with unknown passkey fails (4xx)', badVerify.statusCode >= 400 && badVerify.statusCode < 500, `got ${badVerify.statusCode}`)

    const login = await admin.req('POST', '/api/demo/login', { payload: { role: 'admin' } })
    check('demo admin login → 200 admin user', login.statusCode === 200 && parse(login).user?.role === 'admin', login.body.slice(0, 160))
    check('session cookie issued', admin.jar.has('jump_session'))

    const sess = parse(await admin.req('GET', '/api/auth/session'))
    check('GET /api/auth/session → admin + workspace', sess.user?.role === 'admin' && !!sess.workspaceName && sess.demoMode === true, JSON.stringify(sess).slice(0, 200))
    check('session response has no legacy gateway config', !('gatewayConfigured' in sess))

    const mLogin = await member.req('POST', '/api/demo/login', { payload: { role: 'member' } })
    const mUser = parse(mLogin).user
    check('demo member login → 200 member user', mLogin.statusCode === 200 && mUser?.role === 'member' && mUser?.name === '陈予安', mLogin.body.slice(0, 160))
  }

  // =========================================================================
  section('3. Admin dashboard & seeded resources')
  // =========================================================================
  {
    const dash = await admin.req('GET', '/api/dashboard')
    const d = parse(dash)
    check('admin dashboard loads with seeded resources', dash.statusCode === 200 && d.resources?.total === 10, `total=${d.resources?.total}`)
    check('resource type map reports all 4 types', d.resources?.byType?.server === 4 && d.resources?.byType?.storage === 2 && d.resources?.byType?.database === 2 && d.resources?.byType?.website === 2 && Object.keys(d.resources.byType).length === 4, JSON.stringify(d.resources?.byType))
    check('7-day session trend present', Array.isArray(d.sessions?.trend) && d.sessions.trend.length === 7)
    check('session channel counters include sql + web', ['desktop', 'shell', 'files', 'sql', 'web'].every((k) => typeof d.sessions?.byChannel?.[k] === 'number') && Object.keys(d.sessions.byChannel).sort().join(',') === 'desktop,files,shell,sql,web', JSON.stringify(d.sessions?.byChannel))
    check('member stats visible to admin', d.members?.total >= 4 && typeof d.members?.passkeys === 'number')
    check('active sessions list populated', Array.isArray(d.activeSessions) && d.activeSessions.length >= 2)

    const list = await admin.req('GET', '/api/resources')
    const body = parse(list)
    check('GET /api/resources admin → 10 seeded resources across 4 types', list.statusCode === 200 && body.resources.length === 10 && body.resources.filter((r: any) => r.type === 'server').length === 4 && body.resources.filter((r: any) => r.type === 'storage').length === 2 && body.resources.filter((r: any) => r.type === 'database').length === 2 && body.resources.filter((r: any) => r.type === 'website').length === 2, list.body.slice(0, 160))
    const raw = list.body
    check('admin API response never leaks vault plaintext', !raw.includes('demo-rustdesk') && !raw.includes('demo-ssh-pass') && !raw.includes('demo-fin-rd-pass'))

    const web01 = body.resources.find((r: any) => r.id === 'res_web01')
    check('res_web01 = desktop(self) + shell(ssh) + files(sftp)', web01?.config?.desktop?.rustdesk?.mode === 'self' && web01?.config?.shell?.protocol === 'ssh' && web01?.config?.files?.protocol === 'sftp', JSON.stringify(web01?.config)?.slice(0, 220))

    const core01 = body.resources.find((r: any) => r.id === 'res_core01')
    check('res_core01 files uses RustDesk transfer inheriting desktop config', core01?.config?.files?.protocol === 'rustdesk' && core01?.config?.files?.rootPath === '/opt/core' && !core01?.config?.files?.rustdesk?.id)
    const fin07 = body.resources.find((r: any) => r.id === 'res_fin07')
    check('res_fin07 is desktop-only (no shell/files required)', !!fin07?.config?.desktop && !fin07?.config?.shell && !fin07?.config?.files)
    const gpu03 = body.resources.find((r: any) => r.id === 'res_gpu03')
    check('res_gpu03 shell uses RustDesk terminal inheriting desktop', gpu03?.config?.shell?.protocol === 'rustdesk' && gpu03?.config?.files?.protocol === 'rustdesk')
    const backupS3 = body.resources.find((r: any) => r.id === 'res_backup_s3')
    check('res_backup_s3 is an S3 storage pool with one files channel', backupS3?.type === 'storage' && backupS3?.config?.protocol === 's3' && backupS3?.config?.bucket === 'jump-archive' && backupS3?.sessions?.length === 1 && backupS3.sessions[0].channel === 'files' && backupS3.sessions[0].protocol === 's3', JSON.stringify(backupS3?.config)?.slice(0, 180))
    check('res_backup_s3 secret slot kind=s3 (no plaintext leaked)', backupS3?.secretSlots?.length === 1 && backupS3.secretSlots[0].slot === 'storage' && backupS3.secretSlots[0].kind === 's3' && !list.body.includes('JDEMOACCESSKEY') && !list.body.includes('demo-secret-key'))
    const assetsDav = body.resources.find((r: any) => r.id === 'res_assets_dav')
    check('res_assets_dav is a WebDAV storage pool (basePath /assets)', assetsDav?.config?.protocol === 'webdav' && assetsDav?.config?.basePath === '/assets' && assetsDav?.secretSlots?.[0]?.kind === 'basic' && !list.body.includes('demo-webdav'))
    const orderDb = body.resources.find((r: any) => r.id === 'res_order_db')
    check('res_order_db is a MySQL database resource with sql channel', orderDb?.type === 'database' && orderDb?.config?.protocol === 'mysql' && orderDb?.config?.host === '10.24.9.31' && orderDb?.config?.database === 'shop' && orderDb?.sessions?.length === 1 && orderDb.sessions[0].channel === 'sql' && orderDb.sessions[0].protocol === 'mysql' && orderDb?.secretSlots?.[0]?.slot === 'database' && orderDb.secretSlots[0].kind === 'password', JSON.stringify(orderDb?.config)?.slice(0, 180))
    check('database secrets never appear in list', !list.body.includes('demo-mysql'))
    const analyticsDb = body.resources.find((r: any) => r.id === 'res_analytics_db')
    check('res_analytics_db seeded with ssl + maintenance status', analyticsDb?.config?.database === 'analytics' && analyticsDb?.config?.ssl === true && analyticsDb?.status === 'maintenance')
    const wikiSite = body.resources.find((r: any) => r.id === 'res_wiki_site')
    check('res_wiki_site is a demo website with whitelist + web channel', wikiSite?.type === 'website' && wikiSite?.config?.url === 'demo://ops-portal' && wikiSite?.config?.allowedHosts?.join(',') === '*.demo.local' && wikiSite?.sessions?.length === 1 && wikiSite.sessions[0].channel === 'web' && wikiSite.sessions[0].protocol === 'http-proxy', JSON.stringify(wikiSite?.config)?.slice(0, 180))

    const detail = await admin.req('GET', '/api/resources/res_web01')
    const det = parse(detail)
    check('resource detail → config + secretSlots + activity', detail.statusCode === 200 && det.resource.config?.shell?.protocol === 'ssh' && Array.isArray(det.activity))
    check('res_web01 has 3 configured secret slots', det.resource.secretSlots?.length === 3 && det.resource.secretSlots.every((s: any) => s.configured))
    check('detail JSON does not contain secret values', !detail.body.includes('demo-rustdesk'))

    const noAuth = await anon.req('GET', '/api/resources/res_web01')
    check('unauthenticated resource detail → 401', noAuth.statusCode === 401)
  }

  // =========================================================================
  section('4. Resource CRUD, validation & secret vault handling')
  // =========================================================================
  {
    const payload = {
      type: 'server',
      name: 'qa-test-server',
      description: '自动化测试创建的主机',
      tags: ['测试', 'QA'],
      config: {
        os: 'Ubuntu 24.04 LTS',
        address: '10.99.0.9',
        desktop: { protocol: 'rustdesk', rustdesk: { id: '555 000 111', mode: 'public' } },
        shell: { protocol: 'ssh', host: '10.99.0.9', port: 22, username: 'ops', authType: 'password', term: 'xterm-256color' },
        files: { protocol: 'sftp', host: '10.99.0.9', port: 22, username: 'ops', rootPath: '/srv', authType: 'password' },
      },
      secrets: {
        desktop: { slot: 'desktop', kind: 'password', value: adminSecret },
        shell: { slot: 'shell', kind: 'password', value: shellSecret },
        files: { slot: 'files', kind: 'password', value: sftpSecret },
      },
    }
    const created = await admin.req('POST', '/api/resources', { payload })
    const c = parse(created)
    testResourceId = c.resource?.id || ''
    cleanupResourceIds.push(testResourceId)
    check('POST /api/resources → 200 with id', created.statusCode === 200 && !!testResourceId, created.body.slice(0, 220))
    check('created resource normalizes RustDesk id (spaces stripped)', c.resource?.config?.desktop?.rustdesk?.id === '555000111' && c.resource?.config?.files?.rootPath === '/srv')
    check('created resource has 3 configured slots', c.resource?.secretSlots?.length === 3 && c.resource.secretSlots.every((s: any) => s.configured))
    check('response body contains no plaintext secrets', !created.body.includes(adminSecret) && !created.body.includes(shellSecret) && !created.body.includes(sftpSecret))

    const detail = await admin.req('GET', `/api/resources/${testResourceId}`)
    check('GET created resource detail', detail.statusCode === 200 && !detail.body.includes(adminSecret))

    // ---- Validation: legacy protocols/types must be rejected -----------------
    const badType = await admin.req('POST', '/api/resources', {
      payload: { type: 'storage_pool', name: 'qa-bad-type', description: '', tags: [], config: {} },
    })
    check('unknown resource type rejected → 400', badType.statusCode === 400, `got ${badType.statusCode}`)

    const emptyCfg = await admin.req('POST', '/api/resources', { payload: { type: 'server', name: 'qa-empty', config: {} } })
    check('server without any channel rejected → 400', emptyCfg.statusCode === 400, `got ${emptyCfg.statusCode}`)

    const rdpCfg = await admin.req('POST', '/api/resources', {
      payload: {
        type: 'server',
        name: 'qa-rdp',
        config: { desktop: { protocol: 'rdp', rdp: { host: '10.0.0.1', port: 3389 } } },
      },
    })
    check('desktop protocol rdp rejected → 400', rdpCfg.statusCode === 400, `got ${rdpCfg.statusCode}`)

    const noId = await admin.req('POST', '/api/resources', {
      payload: { type: 'server', name: 'qa-noid', config: { desktop: { protocol: 'rustdesk', rustdesk: { mode: 'public' } } } },
    })
    check('desktop rustdesk without id rejected → 400', noId.statusCode === 400, `got ${noId.statusCode}`)

    const selfNoServer = await admin.req('POST', '/api/resources', {
      payload: { type: 'server', name: 'qa-self-nosrv', config: { desktop: { protocol: 'rustdesk', rustdesk: { id: '123456789', mode: 'self' } } } },
    })
    check('self-hosted RustDesk without server rejected → 400', selfNoServer.statusCode === 400, `got ${selfNoServer.statusCode}`)

    const badKey = await admin.req('POST', '/api/resources', {
      payload: { type: 'server', name: 'qa-badkey', config: { desktop: { protocol: 'rustdesk', rustdesk: { id: '123456789', mode: 'public', publicKey: 'not-a-32-byte-key' } } } },
    })
    check('invalid Public Key rejected → 400', badKey.statusCode === 400, `got ${badKey.statusCode}`)

    const telnetShell = await admin.req('POST', '/api/resources', {
      payload: { type: 'server', name: 'qa-telnet', config: { shell: { protocol: 'telnet', host: '10.0.0.1', port: 23, username: 'root' } } },
    })
    check('shell protocol telnet rejected → 400', telnetShell.statusCode === 400, `got ${telnetShell.statusCode}`)

    const sshNoHost = await admin.req('POST', '/api/resources', {
      payload: { type: 'server', name: 'qa-ssh-nohost', config: { shell: { protocol: 'ssh', username: 'ops' } } },
    })
    check('SSH shell without host rejected → 400', sshNoHost.statusCode === 400, `got ${sshNoHost.statusCode}`)

    const webdavFiles = await admin.req('POST', '/api/resources', {
      payload: { type: 'server', name: 'qa-webdav', config: { files: { protocol: 'webdav', host: '10.0.0.1', username: 'u' } } },
    })
    check('files protocol webdav rejected → 400', webdavFiles.statusCode === 400, `got ${webdavFiles.statusCode}`)

    const wrongSecretKind = await admin.req('POST', '/api/resources', {
      payload: { ...payload, name: 'qa-key-desktop', secrets: { desktop: { slot: 'desktop', kind: 'key', value: '-----BEGIN PRIVATE KEY-----' } } },
    })
    check('desktop slot rejects SSH private key kind → 400', wrongSecretKind.statusCode === 400, `got ${wrongSecretKind.statusCode}`)

    // ---- Optional channels: each subset is valid on its own ---------------
    const desktopOnly = await admin.req('POST', '/api/resources', {
      payload: {
        type: 'server',
        name: 'qa-desktop-only',
        config: { desktop: { protocol: 'rustdesk', rustdesk: { id: '987654321', mode: 'public' } } },
        secrets: { desktop: { kind: 'password', value: 'Desktop-Only-Pass-1!' } },
      },
    })
    const desktopOnlyId = parse(desktopOnly).resource?.id || ''
    cleanupResourceIds.push(desktopOnlyId)
    check('desktop-only server accepted (no shell/files needed)', desktopOnly.statusCode === 200 && !!desktopOnlyId && parse(desktopOnly).resource?.secretSlots?.length === 1, desktopOnly.body.slice(0, 180))

    const rustdeskChannelOnly = await admin.req('POST', '/api/resources', {
      payload: {
        type: 'server',
        name: 'qa-rd-channels-only',
        config: {
          desktop: { protocol: 'rustdesk', rustdesk: { id: '111222333', mode: 'public' } },
          shell: { protocol: 'rustdesk', rustdesk: { id: '444555666', mode: 'self', server: 'rd.custom.example:21116', publicKey: Buffer.alloc(32, 3).toString('base64') } },
          files: { protocol: 'rustdesk', rootPath: 'D:\\work', rustdesk: { id: '777888999', mode: 'public' } },
        },
        secrets: {
          desktop: { kind: 'password', value: 'Rd-De-1!' },
          shell: { kind: 'password', value: 'Rd-Sh-2!' },
          files: { kind: 'password', value: 'Rd-Fi-3!' },
        },
      },
    })
    const mixedId = parse(rustdeskChannelOnly).resource?.id || ''
    cleanupResourceIds.push(mixedId)
    const mixedCfg = parse(rustdeskChannelOnly).resource?.config
    check('RustDesk shell/files accept independent overrides + inherit empty overrides', rustdeskChannelOnly.statusCode === 200 && mixedCfg?.shell?.rustdesk?.id === '444555666' && mixedCfg?.files?.rustdesk?.id === '777888999' && mixedCfg?.files?.rootPath === 'D:/work', rustdeskChannelOnly.body.slice(0, 240))
    check('RustDesk override supports its own self-hosted server + key', mixedCfg?.shell?.rustdesk?.server === 'rd.custom.example:21116' && mixedCfg?.shell?.rustdesk?.mode === 'self')

    const inheritOnly = await admin.req('POST', '/api/resources', {
      payload: {
        type: 'server',
        name: 'qa-rd-inherit-only',
        config: {
          desktop: { protocol: 'rustdesk', rustdesk: { id: '121212121', mode: 'public' } },
          shell: { protocol: 'rustdesk', rustdesk: {} },
          files: { protocol: 'rustdesk', rustdesk: { mode: 'public' } },
        },
      },
    })
    const inheritCfg = parse(inheritOnly).resource?.config
    check('empty RustDesk override is stored as inherit (no fields)', inheritOnly.statusCode === 200 && !inheritCfg?.shell?.rustdesk && inheritCfg?.files?.rustdesk?.mode === 'public' && !inheritCfg?.files?.rustdesk?.id, inheritOnly.body.slice(0, 220))
    cleanupResourceIds.push(parse(inheritOnly).resource?.id || '')

    // ---- Patch + rotation -------------------------------------------------
    const patched = await admin.req('PATCH', `/api/resources/${testResourceId}`, {
      payload: { name: 'qa-test-server-renamed', description: '已更新', tags: ['测试', 'QA', 'renamed'] },
    })
    check('PATCH /api/resources/:id updates metadata', patched.statusCode === 200 && parse(patched).resource?.name === 'qa-test-server-renamed')
    check('PATCH keeps secrets intact (no plaintext leak)', !patched.body.includes(adminSecret) && parse(patched).resource?.secretSlots?.every((s: any) => s.configured))

    const rotated = await admin.req('PATCH', `/api/resources/${testResourceId}`, {
      payload: { secrets: { shell: { slot: 'shell', kind: 'password', value: 'Rotated-Shell-Secret-2!' } } },
    })
    check('PATCH with secrets rotates vault entry without echo', rotated.statusCode === 200 && !rotated.body.includes('Rotated-Shell-Secret-2!'))

    const memberCreate = await member.req('POST', '/api/resources', { payload })
    check('member POST /api/resources → 403', memberCreate.statusCode === 403)
    check('member cannot edit granted resource', (await member.req('PATCH', '/api/resources/res_web01', { payload: { name: 'changed' } })).statusCode === 403)
    check('member cannot delete granted resource', (await member.req('DELETE', '/api/resources/res_web01')).statusCode === 403)
    check('member cannot probe granted resource', (await member.req('POST', '/api/resources/res_web01/test')).statusCode === 403)

    // throwaway delete check
    const tempCreate = await admin.req('POST', '/api/resources', { payload: { ...payload, name: 'qa-throwaway' } })
    const tempId = parse(tempCreate).resource?.id
    const del = await admin.req('DELETE', `/api/resources/${tempId}`)
    check('DELETE /api/resources/:id succeeds', del.statusCode === 200 && parse(del).ok === true)
    const gone = await admin.req('GET', `/api/resources/${tempId}`)
    check('deleted resource → 404', gone.statusCode === 404, `got ${gone.statusCode}`)

    // ---- Wake-on-LAN: MAC setting + magic packet ---------------------------
    const badMac = await admin.req('POST', '/api/resources', {
      payload: { type: 'server', name: 'qa-bad-mac', config: { mac: 'not-a-mac', shell: { protocol: 'ssh', host: '10.0.0.2', username: 'ops' } } },
    })
    check('invalid MAC rejected → 400', badMac.statusCode === 400, `got ${badMac.statusCode}`)
    const multicastMac = await admin.req('POST', '/api/resources', {
      payload: { type: 'server', name: 'qa-multicast-mac', config: { mac: '01:00:5E:00:00:01', shell: { protocol: 'ssh', host: '10.0.0.2', username: 'ops' } } },
    })
    check('multicast MAC rejected → 400', multicastMac.statusCode === 400, `got ${multicastMac.statusCode}`)
    const zeroMac = await admin.req('POST', '/api/resources', {
      payload: { type: 'server', name: 'qa-zero-mac', config: { mac: '00:00:00:00:00:00', shell: { protocol: 'ssh', host: '10.0.0.2', username: 'ops' } } },
    })
    check('all-zero MAC rejected → 400', zeroMac.statusCode === 400, `got ${zeroMac.statusCode}`)

    const wolCreated = await admin.req('POST', '/api/resources', {
      payload: {
        type: 'server',
        name: 'qa-wol-server',
        config: {
          mac: 'aa-bb-cc-dd-ee-ff',
          desktop: { protocol: 'rustdesk', rustdesk: { id: '123123123', mode: 'public' } },
        },
      },
    })
    const wolId = parse(wolCreated).resource?.id || ''
    cleanupResourceIds.push(wolId)
    check('MAC normalized to AA:BB:CC:DD:EE:FF and wolEnabled=true', wolCreated.statusCode === 200 && parse(wolCreated).resource?.config?.mac === 'AA:BB:CC:DD:EE:FF' && parse(wolCreated).resource?.wolEnabled === true, wolCreated.body.slice(0, 220))

    const macPatched = await admin.req('PATCH', `/api/resources/${wolId}`, {
      payload: { config: { mac: '12-34-56-78-9a-bc', desktop: { protocol: 'rustdesk', rustdesk: { id: '123123123', mode: 'public' } } } },
    })
    check('PATCH accepts and normalizes MAC', macPatched.statusCode === 200 && parse(macPatched).resource?.config?.mac === '12:34:56:78:9A:BC', macPatched.body.slice(0, 220))

    const noMacRes = await admin.req('POST', `/api/resources/${testResourceId}/wol`)
    check('WOL without MAC → 400 mac_missing', noMacRes.statusCode === 400 && parse(noMacRes).code === 'mac_missing', noMacRes.body.slice(0, 160))

    const deniedWol = await member.req('POST', `/api/resources/${wolId}/wol`)
    check('member without grant cannot WOL → 403', deniedWol.statusCode === 403, `got ${deniedWol.statusCode}`)

    const grantWol = await admin.req('POST', '/api/access/grants', { payload: { resourceId: wolId, subjectType: 'user', subjectId: 'usr_chen', channels: ['desktop'] } })
    check('grant desktop access to WOL resource', grantWol.statusCode === 200)
    const memberWolView = await member.req('GET', `/api/resources/${wolId}`)
    check('member view exposes wolEnabled but hides MAC', memberWolView.statusCode === 200 && parse(memberWolView).resource?.wolEnabled === true && parse(memberWolView).resource?.config === null && !memberWolView.body.includes('12:34:56:78:9A:BC'), memberWolView.body.slice(0, 200))

    const udp = dgram.createSocket('udp4')
    await new Promise<void>((resolve) => udp.bind(0, '127.0.0.1', () => resolve()))
    const udpPort = udp.address().port
    const packets: Buffer[] = []
    udp.on('message', (msg) => packets.push(Buffer.from(msg)))
    const prevBroadcast = process.env.JUMP_WOL_BROADCAST
    const prevPort = process.env.JUMP_WOL_PORT
    process.env.JUMP_WOL_BROADCAST = '127.0.0.1'
    process.env.JUMP_WOL_PORT = String(udpPort)
    try {
      const adminWol = await admin.req('POST', `/api/resources/${wolId}/wol`)
      const memberWol = await member.req('POST', `/api/resources/${wolId}/wol`)
      check('admin POST /api/resources/:id/wol → 200', adminWol.statusCode === 200 && parse(adminWol).ok === true, adminWol.body.slice(0, 180))
      check('granted member can trigger WOL → 200', memberWol.statusCode === 200 && parse(memberWol).ok === true, memberWol.body.slice(0, 180))
      check('WOL response leaks no MAC', !adminWol.body.includes('12:34:56:78:9A:BC') && !adminWol.body.includes('123456789ABC'))
      const macBytes = Buffer.from('123456789ABC', 'hex')
      const expected = Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => macBytes)])
      await waitFor(() => packets.length >= 2, 4000)
      check('UDP listener received 102-byte magic packets', packets.length >= 2 && packets.every((p) => p.length === 102 && p.equals(expected)), `packets=${packets.length} len=${packets[0]?.length}`)
      const wolAudit = await admin.req('GET', '/api/audit?search=WOL')
      const audited = (parse(wolAudit).items || []).filter((a: any) => a.action === 'resource.wol')
      check('WOL actions audited without MAC', audited.length >= 2 && audited.every((a: any) => !a.detail.includes('12:34:56:78:9A:BC') && !a.detail.includes('123456789ABC')), JSON.stringify(audited[0] || {}).slice(0, 160))
    } finally {
      if (prevBroadcast === undefined) delete process.env.JUMP_WOL_BROADCAST
      else process.env.JUMP_WOL_BROADCAST = prevBroadcast
      if (prevPort === undefined) delete process.env.JUMP_WOL_PORT
      else process.env.JUMP_WOL_PORT = prevPort
      try { udp.close() } catch { /* ignore */ }
    }
  }

  // =========================================================================
  section('5. Member scope, grants & least privilege (no config leakage)')
  // =========================================================================
  {
    const list = await member.req('GET', '/api/resources')
    const body = parse(list)
    check('member GET /api/resources → 200', list.statusCode === 200 && Array.isArray(body.resources))
    check('member response never exposes configs', body.resources.every((r: any) => r.config === null))
    check('member response never leaks RustDesk ids, hosts, keys or secrets', !/948271635|736481902|rd\.qichuan\.internal|OeVuKk5nlHiXp|demo-rustdesk|demo-wndi/.test(list.body), list.body.slice(0, 200))
    const core01 = body.resources.find((r: any) => r.id === 'res_core01')
    check('member summary hides RustDesk details on shell/files', core01?.sessions?.every((s: any) => !/736|\d{6}/.test(s.summary || '')) && !!core01?.sessions?.find((s: any) => s.channel === 'files' && s.protocol === 'rustdesk'), JSON.stringify(core01?.sessions)?.slice(0, 200))

    const web01 = body.resources.find((r: any) => r.id === 'res_web01')
    check('member sees res_web01 via group grants (desktop/shell/files)', !!web01 && ['desktop', 'shell', 'files'].every((c) => web01.access.channels.includes(c)))
    const fin07 = body.resources.find((r: any) => r.id === 'res_fin07')
    check('res_fin07 only exposes granted desktop channel', fin07?.access.channels.join(',') === 'desktop')

    const noDetailCfg = await member.req('GET', '/api/resources/res_web01')
    const nd = parse(noDetailCfg)
    check('member detail has config=null and survives', noDetailCfg.statusCode === 200 && nd.resource.config === null)
    check('member detail body has no passwords or RustDesk host/key', !/demo-rustdesk|rd\.qichuan\.internal|OeVuKk5nlHiXp|948271635/.test(noDetailCfg.body))

    check('member GET /api/users → 403', (await member.req('GET', '/api/users')).statusCode === 403)
    const memberGroups = await member.req('GET', '/api/groups')
    check('member GET /api/groups → 200 read-only group list', memberGroups.statusCode === 200 && Array.isArray(parse(memberGroups).groups))
    check('member POST /api/groups → 403', (await member.req('POST', '/api/groups', { payload: { name: 'no' } })).statusCode === 403)
    check('member GET /api/audit → 403', (await member.req('GET', '/api/audit')).statusCode === 403)
    check('member GET /api/settings → 403', (await member.req('GET', '/api/settings')).statusCode === 403)
    check('member PATCH /api/settings → 403', (await member.req('PATCH', '/api/settings', { payload: { workspaceName: 'hacked' } })).statusCode === 403)

    // direct grant on fresh QA resource
    const created = await admin.req('POST', '/api/access/grants', {
      payload: { resourceId: testResourceId, subjectType: 'user', subjectId: 'usr_chen', channels: ['shell'] },
    })
    testGrantId = parse(created).grant?.id || ''
    check('POST /api/access/grants creates direct shell grant', created.statusCode === 200 && !!testGrantId && parse(created).grant?.channels.join(',') === 'shell', created.body.slice(0, 200))

    const afterGrant = await member.req('GET', '/api/resources')
    const qa = parse(afterGrant).resources.find((r: any) => r.id === testResourceId)
    check('member now sees QA resource with shell only', !!qa && qa.access.channels.join(',') === 'shell', JSON.stringify(qa?.access))
    check('member grant visibility records direct authorization', qa?.access.via.some((v: any) => v.type === 'direct'))

    const desktopDenied = await member.req('POST', `/api/connect/desktop/${testResourceId}`)
    check('member desktop launch on non-granted channel → 403', desktopDenied.statusCode === 403 && parse(desktopDenied).code === 'channel_forbidden', desktopDenied.body.slice(0, 140))

    const filesDenied = await member.req('GET', `/api/files/${testResourceId}/list`)
    check('member files list on non-granted channel → 403', filesDenied.statusCode === 403, `got ${filesDenied.statusCode}`)

    // websocket channel denial happens before any connection attempt
    const wsDenied = openWs(`/ws/desktop/${testResourceId}`, member)
    await wsDenied.opened
    const denyMsg = await wsDenied.json((m) => m.type === 'error', 6000, 'forbidden error')
    check('non-granted desktop WebSocket → forbidden + 4403', denyMsg.code === 'forbidden' && (await waitFor(() => wsDenied.closeCode === 4403, 3000)) && wsDenied.closeCode === 4403, JSON.stringify({ code: denyMsg.code, close: wsDenied.closeCode }))

    const updated = await admin.req('PATCH', `/api/access/grants/${testGrantId}`, { payload: { channels: ['shell', 'files'] } })
    check('PATCH grant expands to shell + files', updated.statusCode === 200 && parse(updated).grant?.channels.length === 2)

    const emptyChannels = await admin.req('PATCH', `/api/access/grants/${testGrantId}`, { payload: { channels: [] } })
    check('grant with empty channels rejected → 400', emptyChannels.statusCode === 400, `got ${emptyChannels.statusCode}`)

    const badChannel = await admin.req('POST', '/api/access/grants', {
      payload: { resourceId: testResourceId, subjectType: 'user', subjectId: 'usr_zhou', channels: ['database'] },
    })
    check('grant with removed channel name rejected → 400', badChannel.statusCode === 400, `got ${badChannel.statusCode}`)

    const allGrants = await admin.req('GET', '/api/access/grants')
    check('GET /api/access/grants admin lists grants', allGrants.statusCode === 200 && parse(allGrants).grants.some((g: any) => g.id === testGrantId))

    const revoked = await admin.req('DELETE', `/api/access/grants/${testGrantId}`)
    check('DELETE grant succeeds', revoked.statusCode === 200 && parse(revoked).ok === true)
    const afterRevoke = await member.req('GET', '/api/resources')
    const revokedQa = parse(afterRevoke).resources.find((r: any) => r.id === testResourceId)
    check('channels for QA resource become empty after revoke', !!revokedQa && revokedQa.access.channels.length === 0, JSON.stringify(revokedQa?.access))
  }

  // =========================================================================
  section('6. Demo file manager (SFTP sandbox on res_web01)')
  // =========================================================================
  {
    const list = await member.req('GET', '/api/files/res_web01/list')
    const l = parse(list)
    check('member lists demo SFTP root', list.statusCode === 200 && l.demo === true && l.protocol === 'sftp' && l.path === '/srv', list.body.slice(0, 180))
    check('root contains seeded files', Array.isArray(l.entries) && l.entries.some((e: any) => e.name === 'README.md'))

    const escape = await member.req('GET', '/api/files/res_web01/list?path=/etc')
    check('SFTP path outside rootPath is rejected → 403', escape.statusCode === 403, `got ${escape.statusCode}`)

    const mkdir = await member.req('POST', '/api/files/res_web01/mkdir', { payload: { path: '/srv/qa-dir' } })
    check('mkdir /srv/qa-dir → 200', mkdir.statusCode === 200 && parse(mkdir).entry?.type === 'dir', mkdir.body.slice(0, 180))

    const boundary = '----JumpBoundary' + Date.now()
    const fileContent = 'jump-e2e-ok'
    const multipartBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="qa-note.txt"\r\nContent-Type: text/plain\r\n\r\n`),
      Buffer.from(fileContent, 'utf8'),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ])
    const upload = await member.req('POST', '/api/files/res_web01/upload?path=/srv/qa-dir', {
      payload: multipartBody,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    })
    check('multipart upload qa-note.txt → 200', upload.statusCode === 200 && parse(upload).entry?.path === '/srv/qa-dir/qa-note.txt', upload.body.slice(0, 200))

    const listing = await member.req('GET', '/api/files/res_web01/list?path=/srv/qa-dir')
    check('uploaded file appears in listing', listing.statusCode === 200 && parse(listing).entries.some((e: any) => e.name === 'qa-note.txt' && e.size === fileContent.length))

    const download = await member.req('GET', '/api/files/res_web01/download?path=/srv/qa-dir/qa-note.txt')
    check('download returns exact file content', download.statusCode === 200 && download.body === fileContent, `status=${download.statusCode} body=${download.body.slice(0, 60)}`)

    const inline = await member.req('GET', '/api/files/res_web01/download?path=/srv/qa-dir/qa-note.txt&inline=1')
    check('inline download sets inline content-disposition', inline.statusCode === 200 && String(inline.headers['content-disposition']).startsWith('inline;'))

    const rename = await member.req('POST', '/api/files/res_web01/rename', { payload: { from: '/srv/qa-dir/qa-note.txt', to: '/srv/qa-dir/moved.txt' } })
    check('rename file → 200', rename.statusCode === 200 && parse(rename).ok === true, rename.body.slice(0, 160))

    const afterRename = await member.req('GET', '/api/files/res_web01/list?path=/srv/qa-dir')
    check('renamed file visible, old name gone', afterRename.statusCode === 200 && parse(afterRename).entries.some((e: any) => e.name === 'moved.txt') && !parse(afterRename).entries.some((e: any) => e.name === 'qa-note.txt'))

    const del = await member.req('DELETE', '/api/files/res_web01?path=/srv/qa-dir')
    check('delete directory recursively → 200', del.statusCode === 200 && parse(del).ok === true, del.body.slice(0, 160))
    const afterDel = await member.req('GET', '/api/files/res_web01/list?path=/srv/qa-dir')
    check('deleted directory → 404', afterDel.statusCode === 404)

    // Seeded RustDesk-protocol resource in demo mode still uses the sandbox FS
    const coreList = await member.req('GET', '/api/files/res_core01/list')
    const cl = parse(coreList)
    check('demo resource with RustDesk files uses built-in sandbox', coreList.statusCode === 200 && cl.demo === true && cl.protocol === 'rustdesk' && cl.path === '/opt/core', coreList.body.slice(0, 180))
    check('sandbox root lists config.yml', cl.entries?.some((e: any) => e.name === 'config.yml'))
  }

  // =========================================================================
  section('7. Storage pools (S3 / WebDAV)')
  // =========================================================================
  {
    // --- Member scope: res_backup_s3 granted (ops + direct), res_assets_dav not granted to member
    const s3List = await member.req('GET', '/api/storage/res_backup_s3/list')
    const s3b = parse(s3List)
    check('granted member lists seeded S3 pool', s3List.statusCode === 200 && s3b.protocol === 's3' && s3b.demo === true && s3b.path === '/jump-archive' && s3b.buckets?.some((b: any) => b.name === 'jump-archive'), s3List.body.slice(0, 220))
    check('S3 root shows seeded objects and prefixes', s3b.entries?.some((e: any) => e.name === 'README.txt' && e.type === 'file') && s3b.entries?.some((e: any) => e.name === 'prod-web-01' && e.type === 'dir'), JSON.stringify(s3b.entries?.map((e: any) => e.name)))

    const s3Sub = parse(await member.req('GET', '/api/storage/res_backup_s3/list?path=/jump-archive/prod-web-01/2026-12-24'))
    check('S3 prefix listing returns nested snapshot files', s3Sub.entries?.some((e: any) => e.name === 'manifest.json') && s3Sub.entries?.some((e: any) => e.name === 'db-2026-12-24.sql.gz'))

    const s3outside = await member.req('GET', '/api/storage/res_backup_s3/list?path=/db-snapshots')
    check('S3 bucket confinement rejects other buckets → 403', s3outside.statusCode === 403, `got ${s3outside.statusCode}`)

    const davDenied = await member.req('GET', '/api/storage/res_assets_dav/list')
    check('member without files grant cannot list WebDAV pool → 403', davDenied.statusCode === 403 && parse(davDenied).code === 'channel_forbidden', davDenied.body.slice(0, 140))

    // --- WebDAV (admin) CRUD on demo sandbox
    const davList = await admin.req('GET', '/api/storage/res_assets_dav/list')
    const davb = parse(davList)
    check('admin lists WebDAV pool at basePath', davList.statusCode === 200 && davb.protocol === 'webdav' && davb.demo === true && davb.path === '/assets' && davb.entries?.some((e: any) => e.name === 'README.md'), davList.body.slice(0, 200))

    const davMkdir = await admin.req('POST', '/api/storage/res_assets_dav/mkdir', { payload: { path: '/assets/qa-dir' } })
    check('WebDAV mkdir /assets/qa-dir → 200', davMkdir.statusCode === 200 && parse(davMkdir).entry?.type === 'dir', davMkdir.body.slice(0, 180))

    const boundary = '----JumpBoundary' + Date.now()
    const content = 'jump-storage-ok'
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="note.txt"\r\nContent-Type: text/plain\r\n\r\n`),
      Buffer.from(content, 'utf8'),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ])
    const upload = await admin.req('POST', '/api/storage/res_assets_dav/upload?path=/assets/qa-dir', {
      payload: body,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    })
    check('WebDAV multipart upload → 200', upload.statusCode === 200 && parse(upload).entry?.path === '/assets/qa-dir/note.txt', upload.body.slice(0, 200))

    const dl = await admin.req('GET', '/api/storage/res_assets_dav/download?path=/assets/qa-dir/note.txt')
    check('WebDAV download returns exact content', dl.statusCode === 200 && dl.body === content && String(dl.headers['cache-control']).includes('no-store'), `status=${dl.statusCode} cc=${dl.headers['cache-control']}`)

    const rename = await admin.req('POST', '/api/storage/res_assets_dav/rename', { payload: { from: '/assets/qa-dir/note.txt', to: '/assets/qa-dir/renamed.txt', type: 'file' } })
    check('WebDAV rename object → 200', rename.statusCode === 200 && parse(rename).ok === true, rename.body.slice(0, 160))
    const afterRename = parse(await admin.req('GET', '/api/storage/res_assets_dav/list?path=/assets/qa-dir'))
    check('renamed object visible, old name gone', afterRename.entries?.some((e: any) => e.name === 'renamed.txt') && !afterRename.entries?.some((e: any) => e.name === 'note.txt'))

    const delDir = await admin.req('DELETE', '/api/storage/res_assets_dav?path=/assets/qa-dir&type=dir')
    check('WebDAV recursive delete directory → 200', delDir.statusCode === 200 && parse(delDir).ok === true, delDir.body.slice(0, 160))
    const goneDir = await admin.req('GET', '/api/storage/res_assets_dav/list?path=/assets/qa-dir')
    check('deleted WebDAV directory → 404', goneDir.statusCode === 404, `got ${goneDir.statusCode}`)

    const escapeDav = await admin.req('GET', '/api/storage/res_assets_dav/list?path=/etc')
    check('WebDAV path outside basePath rejected → 403', escapeDav.statusCode === 403, `got ${escapeDav.statusCode}`)

    // --- Validation & real (non-demo) storage config
    const badEndpoint = await admin.req('POST', '/api/resources', {
      payload: { type: 'storage', name: 'qa-bad-endpoint', config: { protocol: 's3', endpoint: 'ftp://example.com' }, secrets: {} },
    })
    check('storage endpoint must be http(s) → 400', badEndpoint.statusCode === 400, `got ${badEndpoint.statusCode}`)
    const badProtocol = await admin.req('POST', '/api/resources', {
      payload: { type: 'storage', name: 'qa-bad-proto', config: { protocol: 'ftp', endpoint: 'https://x.example' }, secrets: {} },
    })
    check('storage protocol other than s3/webdav rejected → 400', badProtocol.statusCode === 400, `got ${badProtocol.statusCode}`)
    const noKeys = await admin.req('POST', '/api/resources', {
      payload: { type: 'storage', name: 'qa-s3-nokeys', config: { protocol: 's3', endpoint: 'https://s3.example.com', region: 'us-east-1' }, secrets: {} },
    })
    check('S3 pool without key pair rejected → 400', noKeys.statusCode === 400 && /Access Key/.test(noKeys.body), noKeys.body.slice(0, 160))
    const halfKeys = await admin.req('POST', '/api/resources', {
      payload: { type: 'storage', name: 'qa-s3-half', config: { protocol: 's3', endpoint: 'https://s3.example.com' }, secrets: { storage: { slot: 'storage', accessKeyId: 'AKIA123' } } },
    })
    check('S3 pool with only Access Key ID rejected → 400', halfKeys.statusCode === 400, halfKeys.body.slice(0, 160))

    const realS3 = await admin.req('POST', '/api/resources', {
      payload: {
        type: 'storage',
        name: 'qa-real-s3',
        config: { protocol: 's3', endpoint: 'https://s3.example.com/', region: 'ap-east-1', bucket: 'team-bucket' },
        secrets: { storage: { slot: 'storage', kind: 's3', accessKeyId: 'AKIA-QA-123', secretAccessKey: 'qa-secret-key-456' } },
      },
    })
    const realS3Id = parse(realS3).resource?.id || ''
    cleanupResourceIds.push(realS3Id)
    const r3 = parse(realS3).resource
    check('valid S3 pool created with normalized endpoint + secret slot', realS3.statusCode === 200 && r3?.type === 'storage' && r3?.config?.endpoint === 'https://s3.example.com' && r3?.config?.region === 'ap-east-1' && r3?.config?.bucket === 'team-bucket' && r3?.secretSlots?.length === 1 && r3.secretSlots[0].kind === 's3' && !realS3.body.includes('qa-secret-key-456') && !realS3.body.includes('AKIA-QA-123'), realS3.body.slice(0, 240))

    const patchDav = await admin.req('PATCH', `/api/resources/${realS3Id}`, {
      payload: {
        config: { protocol: 'webdav', endpoint: 'https://dav.example.com/remote.php/dav/files/team', basePath: '/team/', username: 'qa' },
        secrets: { storage: { slot: 'storage', kind: 'basic', username: 'qa', password: 'dav-qa-pass' } },
      },
    })
    const pd = parse(patchDav)
    check('PATCH switches storage pool to WebDAV with basic secret', patchDav.statusCode === 200 && pd.resource?.config?.protocol === 'webdav' && pd.resource?.config?.basePath === '/team' && pd.resource?.secretSlots?.[0]?.kind === 'basic' && !patchDav.body.includes('dav-qa-pass'), patchDav.body.slice(0, 200))

    // Delete reuses existing deletion tests; remove this pool explicitly so cleanup count stays consistent
    const delReal = await admin.req('DELETE', `/api/resources/${realS3Id}`)
    check('delete storage pool → 200', delReal.statusCode === 200 && parse(delReal).ok === true)
    cleanupResourceIds.splice(cleanupResourceIds.indexOf(realS3Id), 1)
  }

  // =========================================================================
  section('8. Database resources (MySQL demo sandbox + SQL CLI + visual editor)')
  // =========================================================================
  {
    const deniedSchema = await member.req('GET', '/api/db/res_order_db/schema')
    check('member without sql grant cannot read schema → 403', deniedSchema.statusCode === 403 && parse(deniedSchema).code === 'channel_forbidden', deniedSchema.body.slice(0, 140))
    const deniedQuery = await member.req('POST', '/api/db/res_order_db/query', { payload: { sql: 'SELECT 1' } })
    check('member without sql grant cannot run SQL → 403', deniedQuery.statusCode === 403, `got ${deniedQuery.statusCode}`)
    const deniedRows = await member.req('GET', '/api/db/res_order_db/rows?table=orders')
    check('member without sql grant cannot read rows → 403', deniedRows.statusCode === 403, `got ${deniedRows.statusCode}`)

    // ---- Schema ----
    const schemaRes = await admin.req('GET', '/api/db/res_order_db/schema')
    const sch = parse(schemaRes)
    check('admin reads MySQL schema → tables listed', schemaRes.statusCode === 200 && sch.database === 'shop' && Array.isArray(sch.tables) && ['orders', 'customers', 'products', 'order_items'].every((n) => sch.tables.some((t: any) => t.name === n)), schemaRes.body.slice(0, 200))
    const ordersT = sch.tables?.find((t: any) => t.name === 'orders')
    check('schema columns include primary key + types', ordersT?.columns?.length >= 6 && ordersT.columns.some((c: any) => c.name === 'id' && c.key === 'PRI') && ordersT.columns.some((c: any) => c.name === 'status'), JSON.stringify(ordersT)?.slice(0, 180))
    const analyticsSchema = parse(await admin.req('GET', '/api/db/res_analytics_db/schema'))
    check('second demo database has its own tables', analyticsSchema.database === 'analytics' && analyticsSchema.tables?.some((t: any) => t.name === 'daily_metrics') && analyticsSchema.tables?.some((t: any) => t.name === 'campaigns'))
    const badDbName = await admin.req('GET', '/api/db/res_order_db/schema?database=bad-name!')
    check('invalid database name rejected → 400', badDbName.statusCode === 400, `got ${badDbName.statusCode}`)

    // ---- SQL CLI ----
    const tablesQ = parse(await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: 'SHOW TABLES;' } }))
    check('SHOW TABLES returns table list', tablesQ.results?.[0]?.columns?.length === 1 && tablesQ.results[0].rows.some((r: any) => r[0] === 'orders'))
    const agg = parse(await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: 'SELECT COUNT(*) AS c FROM orders' } }))
    check('SELECT aggregate returns numeric result', agg.results?.[0]?.rows?.[0]?.[0] > 0, JSON.stringify(agg).slice(0, 160))
    const group = parse(await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: 'SELECT status, COUNT(*) AS c FROM orders GROUP BY status ORDER BY c DESC' } }))
    check('GROUP BY query returns columns + rows', group.results?.[0]?.columns?.join(',') === 'status,c' && group.results[0].rows.length >= 3, JSON.stringify(group.results?.[0]?.columns))
    const multi = parse(await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: 'SELECT 1 AS a; SELECT 2 AS b;' } }))
    check('multi-statement demo SQL returns per-statement results', multi.results?.length === 2 && multi.results[0].rows[0][0] === 1 && multi.results[1].rows[0][0] === 2)

    const insertQ = parse(await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: "INSERT INTO customers (name, email, tier, city, created_at) VALUES ('QA 用户', 'qa-db@example.com', 'regular', '上海', '2026-12-25')" } }))
    check('INSERT via SQL CLI reports affected rows + insertId', insertQ.results?.[0]?.affectedRows === 1 && typeof insertQ.results[0].insertId === 'number' && insertQ.results[0].insertId > 0, JSON.stringify(insertQ).slice(0, 200))
    const updateQ = parse(await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: "UPDATE customers SET tier = 'gold' WHERE email = 'qa-db@example.com'" } }))
    check('UPDATE via SQL CLI reports affected rows', updateQ.results?.[0]?.affectedRows === 1, JSON.stringify(updateQ).slice(0, 160))
    const checkTier = parse(await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: "SELECT tier FROM customers WHERE email = 'qa-db@example.com'" } }))
    check('updated value persisted', checkTier.results?.[0]?.rows?.[0]?.[0] === 'gold', JSON.stringify(checkTier).slice(0, 160))
    const deleteQ = parse(await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: "DELETE FROM customers WHERE email = 'qa-db@example.com'" } }))
    check('DELETE via SQL CLI reports affected rows', deleteQ.results?.[0]?.affectedRows === 1)

    const emptySql = await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: '   ' } })
    check('empty SQL rejected → 400', emptySql.statusCode === 400, `got ${emptySql.statusCode}`)
    const badSql = await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: 'SELECT * FROM no_such_table' } })
    check('invalid SQL returns 400 sql_error without crashing', badSql.statusCode === 400 && parse(badSql).code === 'sql_error', badSql.body.slice(0, 160))
    const blockedSql = await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: 'PRAGMA table_info(customers)' } })
    check('sandbox blocks PRAGMA via SQL CLI → 400', blockedSql.statusCode === 400, `got ${blockedSql.statusCode}`)

    // ---- Visual table editor ----
    const rowsRes = await admin.req('GET', '/api/db/res_order_db/rows?table=products&limit=5&offset=0')
    const tr = parse(rowsRes)
    check('visual editor lists rows with column metadata + primary key', rowsRes.statusCode === 200 && tr.table === 'products' && tr.total === 10 && tr.rows?.length === 5 && tr.primaryKey?.join(',') === 'id' && tr.columns?.some((c: any) => c.name === 'sku'), rowsRes.body.slice(0, 220))
    const page2 = parse(await admin.req('GET', '/api/db/res_order_db/rows?table=products&limit=5&offset=5'))
    check('visual editor pagination slices rows', page2.rows?.length === 5 && page2.rows[0][0] !== tr.rows[0][0], JSON.stringify({ p1: tr.rows?.[0]?.[0], p2: page2.rows?.[0]?.[0] }))
    const badTable = await admin.req('GET', '/api/db/res_order_db/rows?table=no_such_table')
    check('unknown table in visual editor → 400 table_not_found', badTable.statusCode === 400 && parse(badTable).code === 'table_not_found', badTable.body.slice(0, 160))

    const addRow = await admin.req('POST', '/api/db/res_order_db/rows', {
      payload: { table: 'customers', values: { name: 'QA 可视化', email: 'qa-visual@example.com', tier: 'silver', city: '杭州', created_at: '2026-12-25' } },
    })
    const added = parse(addRow)
    check('visual add row → 200 with insertId', addRow.statusCode === 200 && added.affectedRows === 1 && typeof added.insertId === 'number' && added.insertId > 1000, addRow.body.slice(0, 200))
    const findVisual = parse(await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: `SELECT name, tier, city FROM customers WHERE id = ${Number(added.insertId)}` } }))
    check('added row readable with coerced fields', findVisual.results?.[0]?.rows?.[0]?.join('|') === 'QA 可视化|silver|杭州', JSON.stringify(findVisual.results?.[0]?.rows))

    const editRow = await admin.req('PATCH', '/api/db/res_order_db/rows', {
      payload: { table: 'customers', pk: { id: added.insertId }, values: { tier: 'gold', city: '' } },
    })
    check('visual update row → affectedRows 1', editRow.statusCode === 200 && parse(editRow).affectedRows === 1, editRow.body.slice(0, 180))
    const afterEdit = parse(await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: `SELECT tier, city FROM customers WHERE id = ${Number(added.insertId)}` } }))
    check('visual update persisted (empty nullable → NULL)', afterEdit.results?.[0]?.rows?.[0]?.[0] === 'gold' && afterEdit.results?.[0]?.rows?.[0]?.[1] === null, JSON.stringify(afterEdit.results?.[0]?.rows))

    const badField = await admin.req('POST', '/api/db/res_order_db/rows', { payload: { table: 'customers', values: { name: 'x', nope: 1 } } })
    check('visual add with unknown column → 400', badField.statusCode === 400, badField.body.slice(0, 140))
    const missingPk = await admin.req('PATCH', '/api/db/res_order_db/rows', { payload: { table: 'customers', pk: {}, values: { tier: 'gold' } } })
    check('visual update without primary key → 400 pk_missing', missingPk.statusCode === 400 && parse(missingPk).code === 'pk_missing', missingPk.body.slice(0, 160))

    const delRow = await admin.req('POST', '/api/db/res_order_db/rows/delete', { payload: { table: 'customers', pk: { id: added.insertId } } })
    check('visual delete row → affectedRows 1', delRow.statusCode === 200 && parse(delRow).affectedRows === 1, delRow.body.slice(0, 160))
    const goneRow = parse(await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: `SELECT COUNT(*) AS c FROM customers WHERE id = ${Number(added.insertId)}` } }))
    check('deleted row no longer present', goneRow.results?.[0]?.rows?.[0]?.[0] === 0)

    await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: 'CREATE TABLE qa_nopk (a TEXT);' } })
    const nopkInsert = await admin.req('POST', '/api/db/res_order_db/rows', { payload: { table: 'qa_nopk', values: { a: 'x' } } })
    check('table without PK still supports visual insert', nopkInsert.statusCode === 200 && parse(nopkInsert).affectedRows === 1, nopkInsert.body.slice(0, 160))
    const nopkUpdate = await admin.req('PATCH', '/api/db/res_order_db/rows', { payload: { table: 'qa_nopk', pk: { a: 'x' }, values: { a: 'y' } } })
    check('table without PK rejects visual update → 400 no_primary_key', nopkUpdate.statusCode === 400 && parse(nopkUpdate).code === 'no_primary_key', nopkUpdate.body.slice(0, 160))
    const nopkRows = parse(await admin.req('GET', '/api/db/res_order_db/rows?table=qa_nopk'))
    check('table without PK is reported read-only (empty primaryKey)', Array.isArray(nopkRows.primaryKey) && nopkRows.primaryKey.length === 0 && nopkRows.rows.length === 1)
    await admin.req('POST', '/api/db/res_order_db/query', { payload: { sql: 'DROP TABLE qa_nopk;' } })

    // ---- Validation & CRUD ----
    const noHost = await admin.req('POST', '/api/resources', { payload: { type: 'database', name: 'qa-db-nohost', config: { protocol: 'mysql', username: 'u' }, secrets: { database: { slot: 'database', value: 'p' } } } })
    check('MySQL resource without host rejected → 400', noHost.statusCode === 400, `got ${noHost.statusCode}`)
    const noUser = await admin.req('POST', '/api/resources', { payload: { type: 'database', name: 'qa-db-nouser', config: { protocol: 'mysql', host: '10.0.0.9' }, secrets: { database: { slot: 'database', value: 'p' } } } })
    check('MySQL resource without username rejected → 400', noUser.statusCode === 400, `got ${noUser.statusCode}`)
    const noPass = await admin.req('POST', '/api/resources', { payload: { type: 'database', name: 'qa-db-nopass', config: { protocol: 'mysql', host: '10.0.0.9', username: 'u' }, secrets: {} } })
    check('MySQL resource without password rejected → 400', noPass.statusCode === 400, noPass.body.slice(0, 160))
    const badProto = await admin.req('POST', '/api/resources', { payload: { type: 'database', name: 'qa-db-pg', config: { protocol: 'postgres', host: '10.0.0.9', username: 'u' }, secrets: { database: { slot: 'database', value: 'p' } } } })
    check('non-MySQL database protocol rejected → 400', badProto.statusCode === 400, `got ${badProto.statusCode}`)

    const realDb = await admin.req('POST', '/api/resources', {
      payload: {
        type: 'database',
        name: 'qa-real-mysql',
        config: { protocol: 'mysql', host: 'mysql.qa.internal', username: 'qa_user', database: 'qa', ssl: true },
        secrets: { database: { slot: 'database', kind: 'password', password: 'qa-db-secret-789' } },
      },
    })
    const realDbId = parse(realDb).resource?.id || ''
    cleanupResourceIds.push(realDbId)
    const rdb = parse(realDb).resource
    check('valid MySQL resource created (port default 3306, no plaintext)', realDb.statusCode === 200 && rdb?.type === 'database' && rdb?.config?.protocol === 'mysql' && rdb?.config?.port === 3306 && rdb?.config?.ssl === true && rdb?.config?.database === 'qa' && rdb?.secretSlots?.[0]?.slot === 'database' && rdb?.secretSlots?.[0]?.kind === 'password' && !realDb.body.includes('qa-db-secret-789'), realDb.body.slice(0, 220))
    const patchDb = await admin.req('PATCH', `/api/resources/${realDbId}`, { payload: { config: { protocol: 'mysql', host: 'mysql2.qa.internal', port: 3307, username: 'qa_user', database: 'qa2' } } })
    const pdb = parse(patchDb).resource
    check('PATCH database keeps existing vault secret', patchDb.statusCode === 200 && pdb?.config?.host === 'mysql2.qa.internal' && pdb?.config?.port === 3307 && pdb?.config?.database === 'qa2' && pdb?.secretSlots?.[0]?.configured === true && !patchDb.body.includes('qa-db-secret-789'), patchDb.body.slice(0, 200))
    const patchRotate = await admin.req('PATCH', `/api/resources/${realDbId}`, { payload: { secrets: { database: { slot: 'database', password: 'rotated-db-secret-2' } } } })
    check('PATCH rotates database password without echo', patchRotate.statusCode === 200 && parse(patchRotate).resource?.secretSlots?.[0]?.configured === true && !patchRotate.body.includes('rotated-db-secret-2'), patchRotate.body.slice(0, 160))
    const delDb = await admin.req('DELETE', `/api/resources/${realDbId}`)
    check('delete database resource → 200', delDb.statusCode === 200 && parse(delDb).ok === true)
    cleanupResourceIds.splice(cleanupResourceIds.indexOf(realDbId), 1)

    // Audit trail of DB actions should exist without leaking secrets
    const dbAudit = await admin.req('GET', '/api/audit?search=' + encodeURIComponent('表 customers'))
    check('DB row edits audited', parse(dbAudit).items?.some((i: any) => i.action === 'db.row.insert') && parse(dbAudit).items?.some((i: any) => i.action === 'db.row.delete'), JSON.stringify(parse(dbAudit).items?.[0])?.slice(0, 160))
  }

  // =========================================================================
  section('9. Website resources (whitelist proxy, cookies/storage, demo sites)')
  // =========================================================================
  {
    const upstreamRequests: string[] = []
    const upstream = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://upstream.local')
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(Buffer.from(c)))
      req.on('end', () => {
        upstreamRequests.push(`${req.method} ${u.pathname}`)
        const body = Buffer.concat(chunks).toString('utf8')
        if (u.pathname === '/') {
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'set-cookie': ['sid=up01; Path=/; HttpOnly', 'theme=light; Path=/'],
          })
          res.end(`<!doctype html><html><head><link rel="stylesheet" href="/site.css"></head><body><a href="/page2">p2</a><img src="http://localhost:${upstreamPort}/alt.png"><a href="http://localhost:${upstreamPort}/alt-page">alt</a><a href="http://evil.example/x">evil</a><form action="/submit" method="post"><input name="q"></form></body></html>`)
          return
        }
        if (u.pathname === '/page2') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end('<html><body>page2 ok</body></html>')
          return
        }
        if (u.pathname === '/alt-page') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ alt: true, host: req.headers.host || '', cookie: req.headers.cookie || '' }))
          return
        }
        if (u.pathname === '/site.css') {
          res.writeHead(200, { 'content-type': 'text/css' })
          res.end('body{background:url(/bg.png)}')
          return
        }
        if (u.pathname === '/set-cookie') {
          res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'jar=jarval; Path=/' })
          res.end(JSON.stringify({ ok: true }))
          return
        }
        if (u.pathname === '/api/echo') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ cookie: req.headers.cookie || '', auth: req.headers.authorization || '', host: req.headers.host || '', url: req.url || '', method: req.method, body }))
          return
        }
        if (u.pathname === '/redir-ok') {
          res.writeHead(302, { location: '/page2' })
          res.end()
          return
        }
        if (u.pathname === '/redir-evil') {
          res.writeHead(302, { location: 'http://evil.example/secret' })
          res.end()
          return
        }
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found')
      })
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
    const upstreamPort = (upstream.address() as any).port as number
    const upBase = `http://127.0.0.1:${upstreamPort}`
    const b64url = (v: string) => Buffer.from(v, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

    try {
      // ---- Validation: default-deny whitelist ----
      const noUrl = await admin.req('POST', '/api/resources', { payload: { type: 'website', name: 'qa-web-nourl', config: { allowedHosts: ['127.0.0.1'] } } })
      check('website without url rejected → 400', noUrl.statusCode === 400, `got ${noUrl.statusCode}`)
      const badScheme = await admin.req('POST', '/api/resources', { payload: { type: 'website', name: 'qa-web-ftp', config: { url: 'ftp://127.0.0.1/', allowedHosts: ['127.0.0.1'] } } })
      check('website ftp url rejected → 400', badScheme.statusCode === 400, `got ${badScheme.statusCode}`)
      const credUrl = await admin.req('POST', '/api/resources', { payload: { type: 'website', name: 'qa-web-cred', config: { url: 'http://u:p@127.0.0.1/', allowedHosts: ['127.0.0.1'] } } })
      check('website url with embedded credentials rejected → 400', credUrl.statusCode === 400, `got ${credUrl.statusCode}`)
      const noHosts = await admin.req('POST', '/api/resources', { payload: { type: 'website', name: 'qa-web-nohosts', config: { url: upBase } } })
      check('website without allowedHosts rejected → 400 allowed_hosts_required', noHosts.statusCode === 400 && parse(noHosts).code === 'allowed_hosts_required', noHosts.body.slice(0, 160))
      const wrongHost = await admin.req('POST', '/api/resources', { payload: { type: 'website', name: 'qa-web-wronghost', config: { url: upBase, allowedHosts: ['corp.example'] } } })
      check('entry host must be covered by whitelist → 400 entry_host_not_allowed', wrongHost.statusCode === 400 && parse(wrongHost).code === 'entry_host_not_allowed', wrongHost.body.slice(0, 180))
      const badPattern = await admin.req('POST', '/api/resources', { payload: { type: 'website', name: 'qa-web-badpattern', config: { url: upBase, allowedHosts: ['*'] } } })
      check('invalid whitelist pattern rejected → 400', badPattern.statusCode === 400, `got ${badPattern.statusCode}`)
      const wildcardOk = await admin.req('POST', '/api/resources', { payload: { type: 'website', name: 'qa-web-wild', config: { url: 'https://app.corp.example/', allowedHosts: ['*.corp.example'] } } })
      const wildId = parse(wildcardOk).resource?.id || ''
      if (wildId) cleanupResourceIds.push(wildId)
      check('wildcard whitelist *.corp.example covers app.corp.example', wildcardOk.statusCode === 200 && parse(wildcardOk).resource?.config?.allowedHosts?.join(',') === '*.corp.example', wildcardOk.body.slice(0, 180))

      // ---- Create real proxied site with whitelist + Basic credentials ----
      const webPass = 'web-basic-pass-123'
      const created = await admin.req('POST', '/api/resources', {
        payload: {
          type: 'website',
          name: 'qa-intranet-web',
          description: 'QA 网站代理',
          config: { url: upBase, allowedHosts: ['127.0.0.1', 'localhost'] },
          secrets: { website: { slot: 'website', kind: 'basic', username: 'webuser', password: webPass } },
        },
      })
      const webId = parse(created).resource?.id || ''
      cleanupResourceIds.push(webId)
      const wcfg = parse(created).resource?.config
      check('website resource created with whitelist + basic secret slot', created.statusCode === 200 && wcfg?.url === upBase && wcfg?.allowedHosts?.join(',') === '127.0.0.1,localhost' && parse(created).resource?.secretSlots?.[0]?.slot === 'website' && parse(created).resource?.secretSlots?.[0]?.kind === 'basic' && !created.body.includes(webPass) && !created.body.includes('webuser'), created.body.slice(0, 240))

      // ---- Access control ----
      const memberDenied = await member.req('GET', `/gateway/site/${webId}/`)
      check('member without web grant is blocked → 403', memberDenied.statusCode === 403, `got ${memberDenied.statusCode}`)
      const memberSessionDenied = await member.req('GET', `/api/sites/${webId}/session`)
      check('member without web grant cannot read site session → 403', memberSessionDenied.statusCode === 403 && parse(memberSessionDenied).code === 'channel_forbidden', memberSessionDenied.body.slice(0, 140))
      const grantWeb = await admin.req('POST', '/api/access/grants', { payload: { resourceId: webId, subjectType: 'user', subjectId: 'usr_chen', channels: ['web'] } })
      check('grant web channel to member', grantWeb.statusCode === 200 && parse(grantWeb).grant?.channels?.join(',') === 'web')
      const wrongChannel = await admin.req('POST', '/api/access/grants', { payload: { resourceId: webId, subjectType: 'user', subjectId: 'usr_zhou', channels: ['files'] } })
      check('website rejects non-web channels in grants → 400', wrongChannel.statusCode === 400, `got ${wrongChannel.statusCode}`)

      // ---- HTML rewriting + injected runtime (admin) ----
      const page = await admin.req('GET', `/gateway/site/${webId}/`)
      const html = page.body
      check('proxied HTML loads through Jump gateway', page.statusCode === 200 && String(page.headers['content-type']).includes('text/html'), `status=${page.statusCode}`)
      check('gateway response is embeddable (no frame deny / CSP from Jump)', !page.headers['x-frame-options'] && !String(page.headers['content-security-policy'] || '').includes('frame-ancestors'), JSON.stringify({ xf: page.headers['x-frame-options'], csp: page.headers['content-security-policy'] }))
      check('HTML injects runtime + session sync endpoints', html.includes('window.__JUMP_DATA__') && html.includes('/__jump/storage') && html.includes('/__jump/cookie') && html.includes(`/gateway/site/${webId}`))
      check('root-relative links/assets rewritten to gateway prefix', html.includes(`/gateway/site/${webId}/site.css`) && html.includes(`/gateway/site/${webId}/page2`))
      const altMatch = html.match(new RegExp(`/gateway/site/${webId}/__xh/[A-Za-z0-9_-]+/alt-page`))
      check('absolute URL on another whitelisted host rewritten to __xh proxy path', !!altMatch, html.slice(0, 300))
      check('non-whitelisted absolute link left untouched (never proxied)', html.includes('http://evil.example/x'))
      check('form action rewritten to gateway prefix', html.includes(`action="/gateway/site/${webId}/submit"`))

      const css = await admin.req('GET', `/gateway/site/${webId}/site.css`)
      check('proxied CSS rewrites url() references via gateway', css.statusCode === 200 && String(css.headers['content-type']).includes('text/css') && css.body.includes(`/gateway/site/${webId}/bg.png`), css.body.slice(0, 120))

      // ---- Alternate allowed host + whitelist rejection ----
      const altPage = await admin.req('GET', altMatch![0], { headers: { accept: 'application/json' } })
      const altJson = parse(altPage)
      check('alternate allowed host is proxied through Jump backend', altPage.statusCode === 200 && altJson.alt === true && String(altJson.host).includes(`localhost:${upstreamPort}`), altPage.body.slice(0, 160))
      const blockedAlt = await admin.req('GET', `/gateway/site/${webId}/__xh/${b64url('http://evil.example')}/x`, { headers: { accept: 'application/json' } })
      check('alternate host outside whitelist blocked → 403 host_not_allowed', blockedAlt.statusCode === 403 && parse(blockedAlt).code === 'host_not_allowed', blockedAlt.body.slice(0, 160))

      // ---- Redirect handling ----
      const redirOk = await admin.req('GET', `/gateway/site/${webId}/redir-ok`)
      check('allowed redirect rewritten back to gateway path', redirOk.statusCode === 302 && String(redirOk.headers.location).startsWith(`/gateway/site/${webId}`) && String(redirOk.headers.location).includes('/page2'), `loc=${redirOk.headers.location}`)
      const redirEvil = await admin.req('GET', `/gateway/site/${webId}/redir-evil`, { headers: { accept: 'application/json' } })
      check('redirect to non-whitelisted host blocked → 403 host_not_allowed', redirEvil.statusCode === 403 && parse(redirEvil).code === 'host_not_allowed', redirEvil.body.slice(0, 160))
      check('blocked redirect never followed to evil host path', !upstreamRequests.some((r) => r.endsWith('/secret')))

      // ---- Cookie jar, Basic auth header, POST forwarding ----
      const setCookie = await admin.req('GET', `/gateway/site/${webId}/set-cookie`)
      check('upstream response with Set-Cookie relayed', setCookie.statusCode === 200)
      const echo = parse(await admin.req('GET', `/gateway/site/${webId}/api/echo`, { headers: { accept: 'application/json' } }))
      const basicExpected = 'Basic ' + Buffer.from(`webuser:${webPass}`).toString('base64')
      check('cookie jar injects stored cookies upstream', String(echo.cookie).includes('jar=jarval') && String(echo.cookie).includes('sid=up01'), String(echo.cookie))
      check('Basic auth secret injected upstream (never sent to browser)', echo.auth === basicExpected)
      check('upstream receives original Host header', String(echo.host).includes(`127.0.0.1:${upstreamPort}`), String(echo.host))
      const postEcho = await admin.req('POST', `/gateway/site/${webId}/api/echo`, { payload: { hello: 'world' }, headers: { accept: 'application/json', 'content-type': 'application/json' } })
      const postJson = parse(postEcho)
      check('POST body forwarded to upstream (JSON)', postEcho.statusCode === 200 && postJson.method === 'POST' && String(postJson.body).includes('world'), postEcho.body.slice(0, 180))

      // ---- Session inspector (masked secrets) + reset ----
      const sessRes = await admin.req('GET', `/api/sites/${webId}/session`)
      const sess = parse(sessRes)
      const jarCookie = sess.cookies?.find((c: any) => c.name === 'jar')
      const sidCookie = sess.cookies?.find((c: any) => c.name === 'sid')
      check('site session inspector lists server-side cookies', sessRes.statusCode === 200 && jarCookie?.domain === '127.0.0.1' && jarCookie?.size === 6 && sess.allowedHosts?.join(',') === '127.0.0.1,localhost' && sess.url === upBase, sessRes.body.slice(0, 260))
      check('session inspector masks cookie values and hides httpOnly', jarCookie?.valuePreview !== 'jarval' && sidCookie?.httpOnly === true && sidCookie?.valuePreview === '••••••')
      check('session inspector response contains no cookie/auth plaintext', !sessRes.body.includes('jarval') && !sessRes.body.includes('up01') && !sessRes.body.includes(webPass) && !sessRes.body.includes('webuser'))
      const resetSite = await admin.req('POST', `/api/sites/${webId}/reset`)
      check('site session reset clears cookies/storage', resetSite.statusCode === 200 && parse(await admin.req('GET', `/api/sites/${webId}/session`)).cookies?.length === 0)
      const echoAfterReset = parse(await admin.req('GET', `/gateway/site/${webId}/api/echo`, { headers: { accept: 'application/json' } }))
      check('reset cookies no longer sent upstream (Basic auth still injected)', !String(echoAfterReset.cookie).includes('jar=jarval') && echoAfterReset.auth === basicExpected, String(echoAfterReset.cookie))

      // ---- PATCH whitelist removes alternate host → blocked ----
      const patchWhitelist = await admin.req('PATCH', `/api/resources/${webId}`, { payload: { config: { url: upBase, allowedHosts: ['127.0.0.1'] } } })
      check('PATCH website whitelist keeps basic secret', patchWhitelist.statusCode === 200 && parse(patchWhitelist).resource?.config?.allowedHosts?.join(',') === '127.0.0.1' && parse(patchWhitelist).resource?.secretSlots?.[0]?.configured === true && !patchWhitelist.body.includes(webPass), patchWhitelist.body.slice(0, 180))
      const altBlockedAfterPatch = await admin.req('GET', `/gateway/site/${webId}/__xh/${b64url(`http://localhost:${upstreamPort}`)}/alt-page`, { headers: { accept: 'application/json' } })
      check('alternate host removed from whitelist is now blocked', altBlockedAfterPatch.statusCode === 403 && parse(altBlockedAfterPatch).code === 'host_not_allowed')

      // ---- Probe + member access after grant ----
      const tested = await admin.req('POST', `/api/resources/${webId}/test`)
      check('website health probe reaches configured site', tested.statusCode === 200 && /HTTP 200/.test(parse(tested).message || ''), tested.body.slice(0, 160))
      const memberPage = await member.req('GET', `/gateway/site/${webId}/`)
      check('granted member loads proxied site', memberPage.statusCode === 200 && memberPage.body.includes('window.__JUMP_DATA__'))
      const memberDetail = await member.req('GET', `/api/resources/${webId}`)
      check('member resource view hides website config/credentials', memberDetail.statusCode === 200 && parse(memberDetail).resource?.config === null && !memberDetail.body.includes(webPass) && !memberDetail.body.includes('webuser'), memberDetail.body.slice(0, 180))

      // ---- Built-in demo websites ----
      const demoPage = await member.req('GET', '/gateway/site/res_wiki_site/')
      check('member loads demo intranet site through proxy', demoPage.statusCode === 200 && String(demoPage.headers['content-type']).includes('text/html') && demoPage.body.includes('Nebula 运维门户') && demoPage.body.includes('window.__JUMP_DATA__') && demoPage.body.includes('/gateway/site/res_wiki_site/'), demoPage.body.slice(0, 180))
      check('demo HTML rewritten (css/js via gateway, not internal demo path)', demoPage.body.includes('/gateway/site/res_wiki_site/style.css') && demoPage.body.includes('/gateway/site/res_wiki_site/app.js') && !demoPage.body.includes('/demo-sites/'))
      const demoCss = await member.req('GET', '/gateway/site/res_wiki_site/style.css')
      check('demo site stylesheet served through proxy', demoCss.statusCode === 200 && String(demoCss.headers['content-type']).includes('text/css') && demoCss.body.includes('font-family'))
      const demoApi = await member.req('GET', '/gateway/site/res_wiki_site/api/status', { headers: { accept: 'application/json' } })
      check('demo site JSON endpoint proxied unchanged', demoApi.statusCode === 200 && parse(demoApi).ok === true && parse(demoApi).site === 'ops-portal', demoApi.body.slice(0, 140))
      const guide = await member.req('GET', '/gateway/site/res_wiki_site/guide')
      check('demo sub-page routed correctly', guide.statusCode === 200 && guide.body.includes('使用说明'))

      const storeSync = await member.req('PUT', '/gateway/site/res_wiki_site/__jump/storage', { payload: { op: 'set', key: 'jump.theme', value: 'dark' } })
      check('proxy storage sync endpoint → 204', storeSync.statusCode === 204, `got ${storeSync.statusCode}`)
      const cookieSync = await member.req('POST', '/gateway/site/res_wiki_site/__jump/cookie', { payload: { cookie: 'jump_test=abc123', host: 'ops-portal.demo.local' } })
      check('proxy cookie sync endpoint → 204', cookieSync.statusCode === 204, `got ${cookieSync.statusCode}`)
      const demoSession = parse(await member.req('GET', '/api/sites/res_wiki_site/session'))
      check('site session inspector returns synced storage', demoSession.storage?.some((x: any) => x.key === 'jump.theme' && x.value === 'dark'), JSON.stringify(demoSession).slice(0, 180))
      check('site session inspector returns server-side cookie (masked)', demoSession.cookies?.some((c: any) => c.name === 'jump_test' && c.size === 6 && c.valuePreview !== 'abc123'), JSON.stringify(demoSession.cookies).slice(0, 180))
      check('site session DTO reports whitelist + demo url', demoSession.url === 'demo://ops-portal' && demoSession.allowedHosts?.join(',') === '*.demo.local')
      const resetDemo = await member.req('POST', '/api/sites/res_wiki_site/reset')
      check('POST /api/sites/:id/reset clears session data', resetDemo.statusCode === 200 && parse(resetDemo).ok === true)
      const afterResetDemo = parse(await member.req('GET', '/api/sites/res_wiki_site/session'))
      check('storage + cookies emptied after reset', afterResetDemo.storage.length === 0 && afterResetDemo.cookies.length === 0)

      const ticketDenied = await member.req('GET', '/api/sites/res_ticket_site/session')
      check('member can inspect another granted demo site (ops has web on both)', ticketDenied.statusCode === 200)
      const noWebGrant = await member.req('GET', `/api/sites/${wildId}/session`)
      check('ungranted website session API → 403', noWebGrant.statusCode === 403, `got ${noWebGrant.statusCode}`)
    } finally {
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  }

  // =========================================================================
  section('10. Demo desktop launch & demo terminal session')
  // =========================================================================
  {
    const launch = await member.req('POST', '/api/connect/desktop/res_web01')
    const l = parse(launch)
    demoSessionId = l.sessionId || ''
    check('member launches demo desktop on res_web01', launch.statusCode === 200 && l.mode === 'demo' && !!demoSessionId && l.demoProfile === 'ubuntu', launch.body.slice(0, 220))
    check('demo launch carries protocol metadata only (no RustDesk config)', l.protocol === 'rustdesk' && l.protocolLabel === 'RustDesk' && !l.rustdesk && !JSON.stringify(l).includes('948271635'))

    const sessions = await member.req('GET', '/api/sessions?limit=20')
    const active = parse(sessions).sessions.find((s: any) => s.id === demoSessionId)
    check('demo desktop session recorded active with channel=desktop', !!active && active.status === 'active' && active.channel === 'desktop' && active.demo === true, JSON.stringify(active)?.slice(0, 180))

    // demo desktop socket must not try to bridge a real peer
    const demoWs = openWs('/ws/desktop/res_web01', member)
    await demoWs.opened
    const dm = await demoWs.json((m) => m.type === 'error', 6000, 'demo_resource')
    check('demo resource desktop WebSocket → demo_resource', dm.code === 'demo_resource', dm.message)

    const demoT = openWs('/ws/terminal/res_web01', member)
    await demoT.opened
    const ready = await demoT.json((m) => m.type === 'ready', 8000, 'demo shell ready')
    check('demo SSH terminal → ready(demo, ssh)', ready.demo === true && ready.protocol === 'ssh' && ready.hostLabel === 'prod-web-01', JSON.stringify(ready).slice(0, 180))
    check('SSH ready exposes only public metadata', Object.keys(ready).sort().join(',') === 'demo,hostLabel,kind,protocol,sessionId,type')
    demoT.send({ type: 'input', data: b64('whoami\n') })
    let shellOut = ''
    await waitFor(() => {
      for (const e of demoT.events) if (e.kind === 'text' && e.type === 'data') shellOut += fromB64(e.data)
      return shellOut.includes('ops')
    }, 5000)
    check('demo shell echoes command output over WebSocket', shellOut.includes('ops') && shellOut.length > 20, JSON.stringify(shellOut.slice(-80)))
    demoT.close()
    await sleep(150)

    // admin holds every channel even on a desktop-only server, but the missing channel is reported
    const otherT = openWs('/ws/terminal/res_fin07', admin)
    await otherT.opened
    const noShell = await otherT.json((m) => m.type === 'error', 6000, 'channel_missing')
    check('terminal WebSocket on desktop-only server → channel_missing', noShell.code === 'channel_missing' && (await waitFor(() => otherT.closeCode === 4400, 3000)), JSON.stringify({ code: noShell.code, close: otherT.closeCode }))

    const stranger = await admin.req('POST', `/api/sessions/${demoSessionId}/end`)
    check('admin can force-end a member session', stranger.statusCode === 200 && parse(stranger).ok === true)
    const ended = parse(await member.req('GET', '/api/sessions?limit=20')).sessions.find((s: any) => s.id === demoSessionId)
    check('ended session shows status=ended', !!ended && ended.status === 'ended' && !!ended.endedAt)

    // Non-demo resources must use the WebSocket bridge, not the legacy HTTP launcher
    const nonDemo = await admin.req('POST', '/api/resources', {
      payload: {
        type: 'server',
        name: 'qa-rd-launcher-only',
        config: { desktop: { protocol: 'rustdesk', rustdesk: { id: '600700800', mode: 'public' } } },
      },
    })
    const nonDemoId = parse(nonDemo).resource?.id || ''
    cleanupResourceIds.push(nonDemoId)
    const nonDemoLaunch = await admin.req('POST', `/api/connect/desktop/${nonDemoId}`)
    check('non-demo desktop HTTP launch → 400 desktop_use_websocket', nonDemoLaunch.statusCode === 400 && parse(nonDemoLaunch).code === 'desktop_use_websocket', nonDemoLaunch.body.slice(0, 160))
  }

  // =========================================================================
  section('11. RustDesk protocol bridge (fake hbbs + hbbr + controlled peer)')
  // =========================================================================
  const fake = await startFakeRustDesk({ targetId: '555000111', password: RD_PASSWORD, hostname: 'fake-rustdesk-host', strictKey: true })
  try {
    // ---------------- resource setup ----------------
    const bridgePayload = {
      type: 'server',
      name: 'qa-rd-bridge',
      description: 'RustDesk 桥接自动化测试主机',
      tags: ['QA', 'RustDesk'],
      config: {
        os: 'Ubuntu 24.04 LTS',
        address: '127.0.0.1',
        desktop: {
          protocol: 'rustdesk',
          rustdesk: {
            id: fake.targetId,
            mode: 'self',
            server: `127.0.0.1:${fake.hbbsPort}`,
            relay: `127.0.0.1:${fake.hbbrPort}`,
            publicKey: fake.publicKey,
          },
        },
        shell: { protocol: 'rustdesk' },
        files: { protocol: 'rustdesk', rootPath: '/data', rustdesk: {} },
      },
      secrets: {
        desktop: { slot: 'desktop', kind: 'password', value: RD_PASSWORD },
      },
    }
    const bridgeCreated = await admin.req('POST', '/api/resources', { payload: bridgePayload })
    bridgeId = parse(bridgeCreated).resource?.id || ''
    cleanupResourceIds.push(bridgeId)
    check('created RustDesk bridge test resource', bridgeCreated.statusCode === 200 && !!bridgeId, bridgeCreated.body.slice(0, 220))
    check('bridge resource inherits desktop RustDesk config for shell/files', parse(bridgeCreated).resource?.config?.shell?.protocol === 'rustdesk' && parse(bridgeCreated).resource?.config?.files?.protocol === 'rustdesk' && parse(bridgeCreated).resource?.secretSlots?.length === 1)

    check('bridge resource probe reaches fake hbbs', (await admin.req('POST', `/api/resources/${bridgeId}/test`)).statusCode === 200)

    const grant = await admin.req('POST', '/api/access/grants', {
      payload: { resourceId: bridgeId, subjectType: 'user', subjectId: 'usr_chen', channels: ['desktop', 'shell', 'files'] },
    })
    check('granted member all three channels on bridge resource', grant.statusCode === 200)

    // ---------------- no-leak baseline for members ----------------
    const memberView = await member.req('GET', '/api/resources')
    const leakNeedles = [fake.targetId, fake.publicKey, `127.0.0.1:${fake.hbbsPort}`, `127.0.0.1:${fake.hbbrPort}`, RD_PASSWORD, fake.targetId.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3')]
    const leakedList = leakNeedles.filter((n) => memberView.body.includes(n))
    check('member resource list leaks no RustDesk id/host/key/password', leakedList.length === 0, `leaked: ${leakedList.join(', ')}`)
    const memberDetail = await member.req('GET', `/api/resources/${bridgeId}`)
    const leakedDetail = leakNeedles.filter((n) => memberDetail.body.includes(n))
    check('member resource detail leaks no RustDesk endpoint details', memberDetail.statusCode === 200 && leakedDetail.length === 0 && parse(memberDetail).resource.config === null, `leaked: ${leakedDetail.join(', ')}`)
    const memberSessions = await member.req('GET', `/api/resources/${bridgeId}/sessions`)
    check('resource session descriptors for members are redacted', memberSessions.statusCode === 200 && leakNeedles.every((n) => !memberSessions.body.includes(n)), memberSessions.body.slice(0, 200))

    // ---------------- desktop bridge ----------------
    {
      const d = openWs(`/ws/desktop/${bridgeId}`, member)
      await d.opened
      const ready = await d.json((m) => m.type === 'ready', 20000, 'desktop ready')
      check('desktop WS reaches ready through RustDesk rendezvous + relay + sodium handshake + login', ready.protocol === 'rustdesk' && ready.demo === false && !!ready.sessionId, JSON.stringify(ready).slice(0, 200))
      check('bridge performed hbbs key exchange and punch-hole/relay request', fake.events.punchRequests.length >= 1 && fake.events.punchRequests[0].id === fake.targetId && fake.events.punchRequests[0].force_relay === true && fake.events.punchRequests[0].conn_type === 0, JSON.stringify(fake.events.punchRequests[0]))
      check('rendezvous request carried configured licence key (Public Key)', fake.events.punchRequests[0].licence_key === fake.publicKey)
      check('peer saw encrypted login as Linux desktop client', fake.events.loginRequests.length === 1 && fake.events.loginRequests[0].my_platform === 'Linux' && !!fake.events.loginRequests[0].option && !!Array.from(fake.events.loginRequests[0].password || []).length)

      const ev1 = await d.binary(20000)
      check('binary WS frame has u32 header + JSON + VP9 keyframe payload', ev1.header?.c === 'vp9' && ev1.header?.k === true && ev1.header?.p === 0 && ev1.header?.d === 0 && ev1.data.toString('utf8') === 'fake-vp9-keyframe', JSON.stringify({ header: ev1.header, data: ev1.data.toString().slice(0, 40) }))
      check('streaming notification sent after first frame', !!d.events.find((e) => e.kind === 'text' && e.type === 'streaming'))

      d.send({ type: 'ping', t: 4242 })
      const pong = await d.json((m) => m.type === 'pong', 4000, 'pong')
      check('ping → pong echoes timestamp', pong.t === 4242)

      const frameIdx = d.events.length
      d.send({ type: 'mouse', mask: 0, x: 500, y: 400, modifiers: [] })
      d.send({ type: 'mouse', mask: 9, x: 510, y: 410, modifiers: [] })
      d.send({ type: 'key', down: true, key: { chr: 65 }, modifiers: [29] })
      d.send({ type: 'key', down: false, key: { controlKey: 8 }, modifiers: [] })
      d.send({ type: 'refresh' })
      d.send({ type: 'mouse', mask: 3, x: -30, y: -120, modifiers: [] })

      await waitFor(() => fake.events.desktopMessages.some((m) => m.mouse_event?.mask === 9) && fake.events.desktopMessages.some((m) => m.key_event?.chr === 65), 8000)
      await waitFor(() => fake.events.refreshes >= 1, 5000)
      const mouseDown = fake.events.desktopMessages.find((m) => m.mouse_event?.mask === 9)
      check('mouse events forwarded as RustDesk MouseEvent (mask/buttons/x/y)', mouseDown?.mouse_event?.x === 510 && mouseDown?.mouse_event?.y === 410, JSON.stringify(mouseDown).slice(0, 200))
      const moveEv = fake.events.desktopMessages.find((m) => m.mouse_event?.mask === 0)
      check('mouse move forwarded with mask=0 coordinates', moveEv?.mouse_event?.x === 500 && moveEv?.mouse_event?.y === 400)
      const wheelEv = fake.events.desktopMessages.find((m) => m.mouse_event?.mask === 3)
      check('wheel events forwarded with negative deltas', wheelEv?.mouse_event?.x === -30 && wheelEv?.mouse_event?.y === -120)
      const keyDown = fake.events.desktopMessages.find((m) => m.key_event?.chr === 65 && m.key_event?.down === true)
      check('key event forwarded in Legacy mode with modifiers', keyDown?.key_event?.mode === 0 && JSON.stringify(keyDown?.key_event?.modifiers || []) === '[29]', JSON.stringify(keyDown).slice(0, 200))
      const ctrl = fake.events.desktopMessages.find((m) => m.key_event?.control_key === 8 && m.key_event?.down === false)
      check('special keys forwarded via control_key', ctrl?.key_event?.control_key === 8, JSON.stringify(ctrl).slice(0, 200))
      check('broken TestDelay probe echoed back by bridge', await waitFor(() => fake.events.testDelayEchoes >= 1, 5000) && fake.events.testDelayEchoes >= 1)
      check('refresh request triggered keyframe refresh on peer', fake.events.refreshes >= 1)
      const delta = await d.nextBinary(frameIdx, 8000)
      check('peer delta video frame relayed to browser (key=false)', delta.header?.c === 'vp9' && delta.header?.k === false && delta.data.toString('utf8') === 'fake-vp9-delta', JSON.stringify(delta.header))

      const textBlob = JSON.stringify(d.textMessages())
      const wsLeaks = leakNeedles.filter((n) => textBlob.includes(n))
      check('desktop WS screens contain no RustDesk endpoint/password leaks', wsLeaks.length === 0, `leaked: ${wsLeaks.join(', ')}`)
      check('desktop WS screens do not include raw peer error strings', !textBlob.includes('Wrong password') && !textBlob.includes('HELLO'))

      d.send({ type: 'close' })
      const closedMsg = await d.json((m) => m.type === 'closed' || m.type === 'error', 8000, 'closed').catch(() => null)
      check('close request ends bridge session and notifies browser', !!closedMsg && closedMsg.type === 'closed', JSON.stringify(closedMsg))
      await waitFor(() => d.closeCode === 1000, 4000)
      const ending = parse(await member.req('GET', '/api/sessions?limit=30')).sessions.find((s: any) => s.id === ready.sessionId)
      check('desktop bridge session marked ended after close', !!ending && ending.status === 'ended' && ending.channel === 'desktop' && ending.protocol === 'rustdesk', JSON.stringify(ending)?.slice(0, 200))
    }

    // ---------------- wrong password → auth error, no detail leak ----------
    {
      const wrongCreated = await admin.req('POST', '/api/resources', {
        payload: {
          ...bridgePayload,
          name: 'qa-rd-wrong-pass',
          secrets: { desktop: { slot: 'desktop', kind: 'password', value: 'definitely-wrong-password' } },
        },
      })
      wrongPassId = parse(wrongCreated).resource?.id || ''
      cleanupResourceIds.push(wrongPassId)
      await admin.req('POST', '/api/access/grants', { payload: { resourceId: wrongPassId, subjectType: 'user', subjectId: 'usr_chen', channels: ['desktop'] } })
      const w = openWs(`/ws/desktop/${wrongPassId}`, member)
      await w.opened
      const err = await w.json((m) => m.type === 'error', 20000, 'auth error')
      check('wrong RustDesk password surfaces mapped auth error', err.code === 'auth' && /密码/.test(err.message), JSON.stringify(err))
      check('auth error never exposes peer id, host, key or password', leakNeedles.every((n) => !JSON.stringify(w.textMessages()).includes(n)) && !JSON.stringify(err).includes('definitely-wrong-password'))
      await waitFor(() => w.closeCode === 1011, 4000)
      check('auth failure closes desktop socket with 1011', w.closeCode === 1011)
    }

    // ---------------- mismatched Public Key → handshake_failed ---------------
    {
      const badKeyValue = randomBytes(32).toString('base64')
      const badCreated = await admin.req('POST', '/api/resources', {
        payload: {
          ...bridgePayload,
          name: 'qa-rd-bad-key',
          config: {
            ...bridgePayload.config,
            desktop: { protocol: 'rustdesk', rustdesk: { ...bridgePayload.config.desktop.rustdesk, publicKey: badKeyValue } },
            shell: undefined,
            files: undefined,
          },
          secrets: { desktop: { slot: 'desktop', kind: 'password', value: RD_PASSWORD } },
        },
      })
      badKeyId = parse(badCreated).resource?.id || ''
      cleanupResourceIds.push(badKeyId)
      await admin.req('POST', '/api/access/grants', { payload: { resourceId: badKeyId, subjectType: 'user', subjectId: 'usr_chen', channels: ['desktop'] } })
      const b = openWs(`/ws/desktop/${badKeyId}`, member)
      await b.opened
      const err = await b.json((m) => m.type === 'error', 20000, 'handshake error')
      check('mismatched Public Key fails server handshake → handshake_failed', err.code === 'handshake_failed' && /Public Key|公钥/.test(err.message), JSON.stringify(err))
      check('handshake error leaks neither key nor host', !JSON.stringify(b.textMessages()).includes(badKeyValue) && !JSON.stringify(b.textMessages()).includes(String(fake.hbbsPort)))
      await waitFor(() => b.closeCode === 1011, 4000)
    }

    // ---------------- RustDesk terminal bridge (inherit desktop config) ------
    {
      const t = openWs(`/ws/terminal/${bridgeId}`, member)
      await t.opened
      const ready = await t.json((m) => m.type === 'ready', 20000, 'rustdesk terminal ready')
      check('RustDesk terminal bridge reaches ready with sanitized peer info', ready.protocol === 'rustdesk' && ready.demo === false && Object.keys(ready).sort().join(',') === 'demo,hostLabel,kind,protocol,sessionId,type', JSON.stringify(ready).slice(0, 200))
      check('terminal login used RustDesk terminal channel (conn_type=5)', fake.events.punchRequests.some((p) => p.conn_type === 5) && fake.events.loginRequests.some((l) => !!l.terminal), JSON.stringify(fake.events.loginRequests.at(-1)?.terminal || null))
      const open = fake.events.terminalActions.find((a: any) => a.open)
      check('bridge opened RustDesk terminal (rows/cols)', open?.open?.rows === 32 && open?.open?.cols === 120, JSON.stringify(open)?.slice(0, 120))

      let out = ''
      const collect = () => {
        for (const e of t.events) if (e.kind === 'text' && e.type === 'data') out += fromB64(e.data)
      }
      await waitFor(() => {
        collect()
        return out.includes('fake-shell$')
      }, 6000)
      check('terminal initial prompt data relayed', out.includes('fake-shell$'))

      t.send({ type: 'input', data: b64('ls -la\n') })
      await waitFor(() => {
        collect()
        return out.includes('echo:ls -la')
      }, 8000)
      check('terminal input relayed and zstd-compressed peer output decompressed', out.includes('echo:ls -la'), JSON.stringify(out.slice(-80)))

      t.send({ type: 'resize', cols: 100, rows: 30 })
      await waitFor(() => {
        collect()
        return out.includes('[resize 30x100]')
      }, 6000)
      check('terminal resize forwarded to RustDesk ResizeTerminal', out.includes('[resize 30x100]') && fake.events.terminalActions.some((a: any) => a.resize?.rows === 30 && a.resize?.cols === 100))

      const termText = JSON.stringify(t.textMessages())
      check('terminal WS screens leak no RustDesk endpoint/password', leakNeedles.filter((n) => termText.includes(n)).length === 0)
      t.close()
      await sleep(250)
      const termSession = parse(await member.req('GET', '/api/sessions?limit=20')).sessions.find((s: any) => s.id === ready.sessionId)
      check('RustDesk terminal session recorded with protocol=rustdesk', !!termSession && termSession.protocol === 'rustdesk' && termSession.channel === 'shell' && termSession.status === 'ended', JSON.stringify(termSession)?.slice(0, 200))
    }

    // ---------------- RustDesk file transfer bridge (inherit desktop config) -
    {
      const base = `/api/files/${bridgeId}`
      const list = await member.req('GET', `${base}/list`)
      const l = parse(list)
      check('RustDesk files list default root /data via bridge', list.statusCode === 200 && l.protocol === 'rustdesk' && l.demo === false && l.path === '/data', list.body.slice(0, 220))
      check('listing maps FileEntry types (dir/file + size)', l.entries?.some((e: any) => e.name === 'docs' && e.type === 'dir') && l.entries?.some((e: any) => e.name === 'hello.txt' && e.type === 'file' && e.size === 24), JSON.stringify(l.entries)?.slice(0, 220))
      check('file transfer login used RustDesk file_transfer channel (conn_type=1)', fake.events.punchRequests.some((p) => p.conn_type === 1) && fake.events.loginRequests.some((x) => !!x.file_transfer))

      const docs = parse(await member.req('GET', `${base}/list?path=/data/docs`))
      check('nested directory listing works', docs.entries?.some((e: any) => e.name === 'readme.md' && e.size === 9), JSON.stringify(docs.entries))

      const escape = await member.req('GET', `${base}/list?path=/etc`)
      check('RustDesk virtual path escaping root is rejected → 403', escape.statusCode === 403, `got ${escape.statusCode}`)

      const dl = await member.req('GET', `${base}/download?path=/data/hello.txt`)
      check('download relays full file content', dl.statusCode === 200 && dl.body === 'hello from fake rustdesk', `status=${dl.statusCode} body=${dl.body.slice(0, 60)}`)
      const dlInline = await member.req('GET', `${base}/download?path=/data/hello.txt&inline=1`)
      check('inline download supported via bridge', dlInline.statusCode === 200 && String(dlInline.headers['content-disposition']).startsWith('inline;'))

      const missing = await member.req('GET', `${base}/download?path=/data/nope.txt`)
      check('missing remote file maps to 404', missing.statusCode === 404 && parse(missing).code === 'files_not_found', missing.body.slice(0, 140))

      const mkdir = await member.req('POST', `${base}/mkdir`, { payload: { path: '/data/qa-rd-dir' } })
      check('mkdir over RustDesk FileAction.create', mkdir.statusCode === 200 && parse(mkdir).entry?.type === 'dir' && parse(mkdir).entry?.path === '/data/qa-rd-dir', mkdir.body.slice(0, 180))
      check('mkdir actually created a directory on the peer', fake.fs.get('/data/qa-rd-dir')?.type === 'dir')

      // upload (small file) — exercises receive + digest + block + done handshake
      const boundary = '----JumpRdBoundary' + Date.now()
      const content = 'rustdesk-upload-ok'
      const mp = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="note.txt"\r\nContent-Type: text/plain\r\n\r\n`),
        Buffer.from(content, 'utf8'),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ])
      const up = await member.req('POST', `${base}/upload?path=/data/qa-rd-dir`, {
        payload: mp,
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      })
      check('upload to RustDesk peer → 200 entry', up.statusCode === 200 && parse(up).entry?.path === '/data/qa-rd-dir/note.txt' && parse(up).entry?.size === content.length, up.body.slice(0, 220))
      check('uploaded bytes stored on fake peer filesystem', fake.fs.get('/data/qa-rd-dir/note.txt')?.data?.toString('utf8') === content, JSON.stringify(fake.fs.get('/data/qa-rd-dir/note.txt')?.data?.toString('utf8')))

      const afterUp = parse(await member.req('GET', `${base}/list?path=/data/qa-rd-dir`))
      check('uploaded file visible in remote listing', afterUp.entries?.some((e: any) => e.name === 'note.txt' && e.size === content.length))

      const dlUp = await member.req('GET', `${base}/download?path=/data/qa-rd-dir/note.txt`)
      check('download round-trips uploaded content exactly', dlUp.statusCode === 200 && dlUp.body === content, dlUp.body.slice(0, 80))

      // multi-block upload (> 64KB) to exercise block chunking in both directions
      const bigText = 'J'.repeat(70000) + '-tail'
      const bigBoundary = '----JumpRdBoundaryBig' + Date.now()
      const bigBody = Buffer.concat([
        Buffer.from(`--${bigBoundary}\r\nContent-Disposition: form-data; name="file"; filename="big.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`),
        Buffer.from(bigText, 'utf8'),
        Buffer.from(`\r\n--${bigBoundary}--\r\n`),
      ])
      const bigUp = await member.req('POST', `${base}/upload?path=/data/qa-rd-dir`, {
        payload: bigBody,
        headers: { 'content-type': `multipart/form-data; boundary=${bigBoundary}` },
      })
      check('multi-block upload (>64KB) succeeds', bigUp.statusCode === 200 && parse(bigUp).entry?.size === bigText.length, bigUp.body.slice(0, 200))
      const bigDl = await member.req('GET', `${base}/download?path=/data/qa-rd-dir/big.bin`)
      check('multi-block download reconstructs file exactly', bigDl.statusCode === 200 && bigDl.body === bigText, `status=${bigDl.statusCode} len=${bigDl.body.length}`)

      const rename = await member.req('POST', `${base}/rename`, { payload: { from: '/data/qa-rd-dir/note.txt', to: '/data/qa-rd-dir/renamed.txt' } })
      check('same-directory rename over FileAction.rename', rename.statusCode === 200 && parse(rename).ok === true && fake.fs.has('/data/qa-rd-dir/renamed.txt') && !fake.fs.has('/data/qa-rd-dir/note.txt'), rename.body.slice(0, 160))

      const move = await member.req('POST', `${base}/rename`, { payload: { from: '/data/qa-rd-dir/renamed.txt', to: '/data/moved.txt' } })
      check('cross-directory move rejected with files_move_unsupported', move.statusCode === 400 && parse(move).code === 'files_move_unsupported', move.body.slice(0, 160))

      const delFile = await member.req('DELETE', `${base}?path=/data/qa-rd-dir/renamed.txt`)
      check('delete remote file → 200', delFile.statusCode === 200 && parse(delFile).ok === true && !fake.fs.has('/data/qa-rd-dir/renamed.txt'), delFile.body.slice(0, 160))
      const delBig = await member.req('DELETE', `${base}?path=/data/qa-rd-dir/big.bin`)
      const delDir = await member.req('DELETE', `${base}?path=/data/qa-rd-dir`)
      check('delete remote empty directory → 200', delBig.statusCode === 200 && delDir.statusCode === 200 && !fake.fs.has('/data/qa-rd-dir'), delDir.body.slice(0, 160))

      const fileText = JSON.stringify(fake.events.fileActions.filter((a) => ['read_dir', 'create', 'rename', 'remove_file', 'remove_dir', 'receive', 'send'].includes(a.action)).map((a) => a.action))
      check('file bridge issued expected RustDesk FileActions', /read_dir/.test(fileText) && /create/.test(fileText) && /receive/.test(fileText) && /send/.test(fileText) && /rename/.test(fileText) && /remove_file/.test(fileText) && /remove_dir/.test(fileText), fileText)

      // audit records for files activity should not contain connection secrets
      const filesAudit = await admin.req('GET', '/api/audit?category=session&limit=80')
      check('file operations are audited', /files\.upload|files\.download|files\.mkdir/.test(filesAudit.body) && !filesAudit.body.includes(fake.publicKey) && !filesAudit.body.includes(RD_PASSWORD))
    }

    // ---------------- bridge session audit ----------------
    {
      const audit = await admin.req('GET', '/api/audit?category=session&limit=120')
      const a = parse(audit)
      check('desktop + shell start actions recorded in audit log', a.items.some((i: any) => i.action === 'session.desktop.start') && a.items.some((i: any) => i.action === 'session.shell.start'))
      check('audit trail never stores RustDesk endpoint details or bridge password', !audit.body.includes(fake.publicKey) && !audit.body.includes(RD_PASSWORD) && !audit.body.includes(`127.0.0.1:${fake.hbbsPort}`))
    }
  } finally {
    await fake.stop()
  }

  // =========================================================================
  section('12. RustDesk direct mode, direct-punch response & relay fallback')
  // =========================================================================
  {
    // ---------------- A. Direct mode: plain TCP straight to the host's direct-access port ----------------
    const fakeDirect = await startFakeRustDesk({ targetId: '333444555', password: 'Direct-Pass-1!', hostname: 'fake-direct-host' })
    try {
      const noHost = await admin.req('POST', '/api/resources', {
        payload: { type: 'server', name: 'qa-direct-nohost', config: { desktop: { protocol: 'rustdesk', rustdesk: { mode: 'direct' } } } },
      })
      check('direct mode without directHost rejected → 400', noHost.statusCode === 400, noHost.body.slice(0, 140))

      const badPort = await admin.req('POST', '/api/resources', {
        payload: { type: 'server', name: 'qa-direct-badport', config: { desktop: { protocol: 'rustdesk', rustdesk: { mode: 'direct', directHost: '127.0.0.1', directPort: 70000 } } } },
      })
      check('direct mode with invalid port rejected → 400', badPort.statusCode === 400, badPort.body.slice(0, 140))

      const directPayload = {
        type: 'server',
        name: 'qa-rd-direct',
        description: '直连模式测试',
        tags: ['QA'],
        config: {
          desktop: { protocol: 'rustdesk', rustdesk: { mode: 'direct', directHost: '127.0.0.1', directPort: fakeDirect.directPort } },
          shell: { protocol: 'rustdesk' },
          files: { protocol: 'rustdesk', rootPath: '/data' },
        },
        secrets: { desktop: { slot: 'desktop', kind: 'password', value: 'Direct-Pass-1!' } },
      }
      const created = await admin.req('POST', '/api/resources', { payload: directPayload })
      const directId = parse(created).resource?.id || ''
      cleanupResourceIds.push(directId)
      const dcfg = parse(created).resource?.config
      check('direct mode resource accepted without RustDesk ID', created.statusCode === 200 && dcfg?.desktop?.rustdesk?.mode === 'direct' && dcfg?.desktop?.rustdesk?.directHost === '127.0.0.1' && dcfg?.desktop?.rustdesk?.directPort === fakeDirect.directPort && !dcfg?.desktop?.rustdesk?.id, created.body.slice(0, 240))
      check('direct resource probe checks direct-access host:port', (await admin.req('POST', `/api/resources/${directId}/test`)).statusCode === 200)

      const grant = await admin.req('POST', '/api/access/grants', { payload: { resourceId: directId, subjectType: 'user', subjectId: 'usr_chen', channels: ['desktop', 'shell', 'files'] } })
      check('granted member direct-mode resource', grant.statusCode === 200)

      const directLeaks = [String(fakeDirect.directPort), 'Direct-Pass-1!', '127.0.0.1:']
      const memberList = await member.req('GET', '/api/resources')
      check('member list hides direct address/port/password', directLeaks.every((x) => !memberList.body.includes(x)), memberList.body.slice(0, 200))
      const memberDetail = await member.req('GET', `/api/resources/${directId}`)
      check('member detail hides direct address/port/password', memberDetail.statusCode === 200 && directLeaks.every((x) => !memberDetail.body.includes(x)) && parse(memberDetail).resource.config === null, `leaked: ${directLeaks.filter((x) => memberDetail.body.includes(x)).join(',')}`)

      // desktop over direct TCP
      const d = openWs(`/ws/desktop/${directId}`, member)
      await d.opened
      const ready = await d.json((m) => m.type === 'ready', 15000, 'direct desktop ready')
      check('direct-mode desktop reaches ready over plain TCP', ready.protocol === 'rustdesk' && ready.demo === false && !!ready.sessionId, JSON.stringify(ready).slice(0, 200))
      check('direct mode skipped rendezvous / relay entirely', fakeDirect.events.punchRequests.length === 0 && fakeDirect.events.relayCount === 0)
      check('direct login sent IP as username (no rendezvous ID)', fakeDirect.events.directLoginRequests.length === 1 && fakeDirect.events.directLoginRequests[0].username === '127.0.0.1' && fakeDirect.events.directLoginRequests[0].my_platform === 'Linux' && Array.from(fakeDirect.events.directLoginRequests[0].password || []).length === 32, JSON.stringify({ u: fakeDirect.events.directLoginRequests[0]?.username, p: fakeDirect.events.directLoginRequests[0]?.password?.length }))
      const ev1 = await d.binary(10000)
      check('direct-mode video frame relayed to browser', ev1.header?.c === 'vp9' && ev1.header?.k === true && ev1.data.toString('utf8') === 'fake-vp9-keyframe', JSON.stringify(ev1.header))
      d.send({ type: 'mouse', mask: 9, x: 640, y: 480, modifiers: [] })
      await waitFor(() => fakeDirect.events.desktopMessages.some((m) => m.mouse_event?.mask === 9), 6000)
      const mouse = fakeDirect.events.desktopMessages.find((m) => m.mouse_event?.mask === 9)
      check('direct-mode mouse input reaches host', mouse?.mouse_event?.x === 640 && mouse?.mouse_event?.y === 480)
      await waitFor(() => fakeDirect.events.testDelayEchoes >= 1, 5000)
      check('direct-mode TestDelay probe echoed', fakeDirect.events.testDelayEchoes >= 1)
      const dText = JSON.stringify(d.textMessages())
      check('direct-mode WS screens leak no address/port/password', directLeaks.every((x) => !dText.includes(x)))
      d.send({ type: 'close' })
      await d.json((m) => m.type === 'closed' || m.type === 'error', 6000, 'direct closed').catch(() => null)
      d.close()

      // terminal + files over the same direct resource (inherit desktop direct config)
      const t = openWs(`/ws/terminal/${directId}`, member)
      await t.opened
      const tReady = await t.json((m) => m.type === 'ready', 15000, 'direct terminal ready')
      check('direct terminal hides peer identity', tReady.protocol === 'rustdesk' && Object.keys(tReady).sort().join(',') === 'demo,hostLabel,kind,protocol,sessionId,type', JSON.stringify(tReady).slice(0, 160))
      t.send({ type: 'input', data: b64('id\n') })
      let out = ''
      await waitFor(() => {
        for (const e of t.events) if (e.kind === 'text' && e.type === 'data') out += fromB64(e.data)
        return out.includes('echo:id')
      }, 6000)
      check('direct-mode terminal relays input/output', out.includes('echo:id'))
      check('direct terminal login used terminal channel union', fakeDirect.events.directLoginRequests.some((l) => !!l.terminal))
      t.close()
      await sleep(200)

      const fl = await member.req('GET', `/api/files/${directId}/list`)
      const flb = parse(fl)
      check('direct-mode file listing works', fl.statusCode === 200 && flb.protocol === 'rustdesk' && flb.path === '/data' && flb.entries?.some((e: any) => e.name === 'hello.txt'), fl.body.slice(0, 200))
      const fdl = await member.req('GET', `/api/files/${directId}/download?path=/data/hello.txt`)
      check('direct-mode file download works', fdl.statusCode === 200 && fdl.body === 'hello from fake rustdesk', fdl.body.slice(0, 60))
      check('direct file login used file_transfer union', fakeDirect.events.directLoginRequests.some((l) => !!l.file_transfer))
    } finally {
      await fakeDirect.stop()
    }

    // ---------------- B. PunchHoleResponse with peer address → bridge connects directly (was error before) ----
    const fakePunch = await startFakeRustDesk({ targetId: '666777888', password: 'Punch-Pass-2!', hostname: 'fake-punch-host', punchBehavior: 'punch' })
    try {
      const created = await admin.req('POST', '/api/resources', {
        payload: {
          type: 'server',
          name: 'qa-rd-punch-direct',
          config: {
            desktop: {
              protocol: 'rustdesk',
              rustdesk: { id: fakePunch.targetId, mode: 'self', server: `127.0.0.1:${fakePunch.hbbsPort}`, relay: `127.0.0.1:${fakePunch.hbbrPort}`, publicKey: fakePunch.publicKey },
            },
          },
          secrets: { desktop: { slot: 'desktop', kind: 'password', value: 'Punch-Pass-2!' } },
        },
      })
      const punchId = parse(created).resource?.id || ''
      cleanupResourceIds.push(punchId)
      await admin.req('POST', '/api/access/grants', { payload: { resourceId: punchId, subjectType: 'user', subjectId: 'usr_chen', channels: ['desktop'] } })

      const p = openWs(`/ws/desktop/${punchId}`, member)
      await p.opened
      const ready = await p.json((m) => m.type === 'ready', 20000, 'punch direct ready')
      check('PunchHoleResponse with peer address handled: direct TCP punch succeeds', ready.protocol === 'rustdesk', JSON.stringify(ready).slice(0, 160))
      check('peer opened a direct-punch listener and bridge connected to it', fakePunch.events.punchDirectConnects >= 1 && fakePunch.events.requestRelayRequests.length === 0, JSON.stringify({ connects: fakePunch.events.punchDirectConnects, fallback: fakePunch.events.requestRelayRequests.length }))
      const frame = await p.binary(10000)
      check('video frames flow over the direct-punch link (sodium encrypted)', frame.header?.c === 'vp9' && frame.header?.k === true)
      p.send({ type: 'key', down: true, key: { chr: 66 }, modifiers: [] })
      await waitFor(() => fakePunch.events.desktopMessages.some((m) => m.key_event?.chr === 66), 6000)
      check('key input forwarded over direct-punch link', fakePunch.events.desktopMessages.some((m) => m.key_event?.chr === 66 && m.key_event?.down === true))
      p.send({ type: 'close' })
      await p.json((m) => m.type === 'closed' || m.type === 'error', 6000, 'punch closed').catch(() => null)
      p.close()
      await sleep(150)
    } finally {
      await fakePunch.stop()
    }

    // ---------------- C. Direct-punch address unreachable → fall back to RequestRelay ---------------------
    const fakeFb = await startFakeRustDesk({ targetId: '999000111', password: 'Fallback-Pass-3!', hostname: 'fake-fallback-host', punchBehavior: 'punch_unreachable' })
    try {
      const created = await admin.req('POST', '/api/resources', {
        payload: {
          type: 'server',
          name: 'qa-rd-punch-fallback',
          config: {
            desktop: {
              protocol: 'rustdesk',
              rustdesk: { id: fakeFb.targetId, mode: 'self', server: `127.0.0.1:${fakeFb.hbbsPort}`, relay: `127.0.0.1:${fakeFb.hbbrPort}`, publicKey: fakeFb.publicKey },
            },
          },
          secrets: { desktop: { slot: 'desktop', kind: 'password', value: 'Fallback-Pass-3!' } },
        },
      })
      const fbId = parse(created).resource?.id || ''
      cleanupResourceIds.push(fbId)
      await admin.req('POST', '/api/access/grants', { payload: { resourceId: fbId, subjectType: 'user', subjectId: 'usr_chen', channels: ['desktop'] } })

      const f = openWs(`/ws/desktop/${fbId}`, member)
      await f.opened
      const ready = await f.json((m) => m.type === 'ready', 25000, 'fallback ready')
      check('unreachable punch address triggers RequestRelay fallback', ready.protocol === 'rustdesk' && fakeFb.events.requestRelayRequests.length >= 1, JSON.stringify({ fallback: fakeFb.events.requestRelayRequests.length, ready }).slice(0, 240))
      const req0 = fakeFb.events.requestRelayRequests[0]
      check('RequestRelay carries target id, relay_server and secure=true', req0?.id === fakeFb.targetId && typeof req0?.relay_server === 'string' && req0.relay_server.includes('127.0.0.1') && req0?.secure === true, JSON.stringify(req0).slice(0, 200))
      const frame = await f.binary(10000)
      check('relay fallback delivers video frames', frame.header?.c === 'vp9' && frame.data.toString('utf8') === 'fake-vp9-keyframe')
      f.send({ type: 'mouse', mask: 9, x: 10, y: 20, modifiers: [] })
      await waitFor(() => fakeFb.events.desktopMessages.some((m) => m.mouse_event?.mask === 9), 6000)
      check('relay fallback link carries input events', fakeFb.events.desktopMessages.some((m) => m.mouse_event?.mask === 9))
      f.send({ type: 'close' })
      await f.json((m) => m.type === 'closed' || m.type === 'error', 6000, 'fallback closed').catch(() => null)
      f.close()
      await sleep(150)
    } finally {
      await fakeFb.stop()
    }
  }

  // =========================================================================
  section('13. Organization: members, groups, invites')
  // =========================================================================
  {
    const users = await admin.req('GET', '/api/users')
    const u = parse(users)
    check('GET /api/users lists seeded members with passkey counts', users.statusCode === 200 && u.users.length >= 4 && u.users.some((x: any) => x.id === 'usr_chen' && typeof x.passkeyCount === 'number'))
    check('user DTOs never include credential material', !users.body.includes('demo-rustdesk') && !users.body.toLowerCase().includes('publickey'))

    const groupCreate = await admin.req('POST', '/api/groups', { payload: { name: 'QA 测试组', description: '自动化测试', color: 'cyan' } })
    const grp = parse(groupCreate).group || parse(groupCreate)
    const grpId = grp.id
    check('POST /api/groups creates group', groupCreate.statusCode === 200 && !!grpId, groupCreate.body.slice(0, 180))

    const addMembers = await admin.req('PUT', `/api/groups/${grpId}/members`, { payload: { userIds: ['usr_zhou'] } })
    check('PUT group members adds usr_zhou', addMembers.statusCode === 200 && parse(addMembers).group?.memberCount === 1, addMembers.body.slice(0, 160))

    const groups = parse(await admin.req('GET', '/api/groups')).groups
    const found = groups.find((g: any) => g.id === grpId)
    check('group lists member after update', found?.memberCount === 1 && found?.members?.[0]?.id === 'usr_zhou', JSON.stringify(found)?.slice(0, 200))

    const patchGroup = await admin.req('PATCH', `/api/groups/${grpId}`, { payload: { name: 'QA 测试组（改）' } })
    check('PATCH group renames it', patchGroup.statusCode === 200 && parse(patchGroup).group?.name === 'QA 测试组（改）')

    const invite = await admin.req('POST', '/api/invites', { payload: { email: 'qa-invite@example.com', name: '测试受邀人', role: 'member', groupIds: [grpId], expiresInDays: 3 } })
    const inv = parse(invite)
    check('POST /api/invites returns one-time link', invite.statusCode === 200 && typeof inv.url === 'string' && inv.url.includes('/invite/') && !!inv.invite?.token, invite.body.slice(0, 220))

    const publicInvite = await anon.req('GET', `/api/invites/${inv.invite.token}`)
    const pi = parse(publicInvite)
    check('public invite lookup exposes safe info only', publicInvite.statusCode === 200 && pi.name === '测试受邀人' && pi.email === 'qa-invite@example.com' && !!pi.workspaceName)
    check('public invite does not leak creator/token secrets', !publicInvite.body.includes('password') && !publicInvite.body.includes('jump_session'))

    const registerOptions = await anon.req('POST', `/api/invites/${inv.invite.token}/register/options`, { payload: {} })
    check('invite registration only offers passkey options', registerOptions.statusCode === 200 && !!parse(registerOptions).options?.challenge && !('password' in parse(registerOptions)))

    const dupInvite = await admin.req('POST', '/api/invites', { payload: { email: 'qa-invite@example.com', name: '重复邀请' } })
    check('duplicate pending invite rejected → 409', dupInvite.statusCode === 409, `got ${dupInvite.statusCode}`)

    const revokeInvite = await admin.req('DELETE', `/api/invites/${inv.invite.id}`)
    check('DELETE /api/invites/:id revokes invite', revokeInvite.statusCode === 200 && parse(revokeInvite).ok === true)
    const usedInvite = await anon.req('GET', `/api/invites/${inv.invite.token}`)
    check('revoked invite lookup no longer succeeds', usedInvite.statusCode >= 400, `got ${usedInvite.statusCode}`)

    const delGroup = await admin.req('DELETE', `/api/groups/${grpId}`)
    check('DELETE group succeeds', delGroup.statusCode === 200 && parse(delGroup).ok === true)
  }

  // =========================================================================
  section('14. Settings, audit trail & session cookie lifecycle')
  // =========================================================================
  {
    const get = await admin.req('GET', '/api/settings')
    const s = parse(get)
    check('GET /api/settings returns admin settings', get.statusCode === 200 && s.passkeyOnly === true && s.vault?.algorithm === 'AES-256-GCM', get.body.slice(0, 200))
    check('vault status reports encrypted secrets', s.vault.secrets > 0 && s.vault.encrypted === true)
    check('settings describes RustDesk backend bridge (JUMP_RELAY)', s.rustdeskBridge?.transport === 'JUMP_RELAY' && s.rustdeskBridge.videoCodecs.includes('VP9') && typeof s.version === 'string')
    check('session TTL days exposed', typeof s.sessionTtlDays === 'number' && s.sessionTtlDays > 0)
    check('removed settings keys are gone', !('desktopUrlTemplate' in s) && !('rustdeskWebClientUrl' in s) && !('rustdeskAllowPasswordReveal' in s), Object.keys(s).join(','))

    const badName = await admin.req('PATCH', '/api/settings', { payload: { workspaceName: '   ' } })
    check('empty workspace name rejected → 400', badName.statusCode === 400)

    const ignored = await admin.req('PATCH', '/api/settings', { payload: { desktopUrlTemplate: 'https://anything.example/' } })
    check('unknown legacy settings keys ignored safely', ignored.statusCode === 200)

    const okName = await admin.req('PATCH', '/api/settings', { payload: { workspaceName: 'QA 工作空间' } })
    check('PATCH workspace name succeeds', okName.statusCode === 200)
    const meta = parse(await admin.req('GET', '/api/meta'))
    check('meta reflects new workspace name', meta.workspaceName === 'QA 工作空间')

    const audit = await admin.req('GET', '/api/audit?limit=10')
    const a = parse(audit)
    check('GET /api/audit returns paged entries', audit.statusCode === 200 && Array.isArray(a.items) && a.items.length > 0 && a.items.length <= 10 && a.total >= a.items.length)
    check('audit entries contain actor/action/category/status/ip', a.items.every((i: any) => i.actorName !== undefined && i.action && i.category && i.status && i.ip !== undefined))

    const filtered = parse(await admin.req('GET', '/api/audit?category=system&status=success&limit=20'))
    check('audit filter by category+status works', filtered.items.length > 0 && filtered.items.every((i: any) => i.category === 'system' && i.status === 'success'))

    const searched = parse(await admin.req('GET', '/api/audit?search=' + encodeURIComponent('QA 工作空间')))
    check('audit full-text search finds settings change', searched.items.some((i: any) => i.action === 'system.settings.updated' && i.detail.includes('QA 工作空间')), JSON.stringify(searched.items[0])?.slice(0, 160))

    const actorFiltered = parse(await admin.req('GET', '/api/audit?actor=usr_admin&limit=5'))
    check('audit filter by actor works', actorFiltered.items.length > 0 && actorFiltered.items.every((i: any) => i.actorId === 'usr_admin'))

    const offsetPage = parse(await admin.req('GET', '/api/audit?limit=5&offset=5'))
    check('audit offset pagination returns different slice', offsetPage.offset === 5 && offsetPage.items.length > 0 && offsetPage.items[0].id !== a.items[0].id)

    check('member session still independent from admin', (await member.req('GET', '/api/auth/session')).statusCode === 200)

    const logout = await admin.req('POST', '/api/auth/logout')
    check('POST /api/auth/logout → 200', logout.statusCode === 200 && parse(logout).ok === true)
    const afterLogout = await admin.req('GET', '/api/dashboard')
    check('session invalid after logout → 401', afterLogout.statusCode === 401, `got ${afterLogout.statusCode}`)

    const memberStill = await member.req('GET', '/api/dashboard')
    check('member dashboard unaffected by admin logout', memberStill.statusCode === 200 && parse(memberStill).greetingName === '陈予安')
  }

  // ---------------- cleanup QA resources (admin session logged out above, so re-login) ----------
  {
    const admin2 = makeClient()
    await admin2.req('POST', '/api/demo/login', { payload: { role: 'admin' } })
    let okCount = 0
    for (const id of cleanupResourceIds.filter(Boolean)) {
      const res = await admin2.req('DELETE', `/api/resources/${id}`)
      if (res.statusCode === 200) okCount++
    }
    check('QA resources cleaned up', okCount === cleanupResourceIds.filter(Boolean).length)
  }
} catch (err) {
  failures.push(`unexpected exception: ${err instanceof Error ? err.stack || err.message : String(err)}`)
  console.error('\nUnexpected test exception:', err)
} finally {
  try {
    await app.close()
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(TMP, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

console.log(`\n${'─'.repeat(56)}`)
if (failures.length) {
  console.error(`\u2717 ${failures.length} failed, ${passed} passed`)
  for (const f of failures) console.error(`   - ${f}`)
  process.exit(1)
}
console.log(`\u2713 All ${passed} checks passed`)
void assert
