import type { FastifyInstance } from 'fastify'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import { all, get, nowIso, run, setSetting, tx } from '../lib/db.js'
import { createAuthSession, destroyAuthSession, requireUser, toSessionUser, userHasPasskey } from '../lib/auth.js'
import { randomId, randomToken } from '../lib/crypto.js'
import { createAuthLimit } from '../lib/auth-limit.js'
import { ApiError, badRequest, clientIp, conflict, forbidden, notFound, replyError, rpFromRequest, unauthorized } from '../lib/http.js'
import { audit, safeError } from '../lib/audit.js'
import { APP_NAME, DEMO_MODE } from '../config.js'
import { getSetting } from '../lib/db.js'
import type { PasskeyDTO, UserRole } from '../../shared/types.js'

const CHALLENGE_TTL_MS = 5 * 60 * 1000

function deviceName(ua: string): string {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '浏览器'
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : '未知设备'
  return `${os} · ${browser} Passkey`
}

function assertEmail(email: unknown): string {
  const value = String(email || '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw badRequest('请输入有效的邮箱地址')
  return value
}

function passkeyErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  if (/NotAllowed|abort|timed out/i.test(msg)) return 'Passkey 操作已取消或超时，请重试'
  if (/InvalidState/i.test(msg)) return '该设备已经注册过此账号的 Passkey'
  if (/SecurityError|not allowed|relying party/i.test(msg)) return '当前浏览器环境不允许使用 Passkey，请确认使用 HTTPS 或 localhost 访问'
  return `Passkey 校验失败：${safeError(err)}`
}

function storeChallenge(input: {
  challenge: string
  type: 'setup' | 'login' | 'invite' | 'add_passkey'
  userId: string | null
  payload: Record<string, unknown>
  origin: string
  rpID: string
}): string {
  const id = randomId('chl', 10)
  run('DELETE FROM webauthn_challenges WHERE expires_at < ?', nowIso())
  run(
    'INSERT INTO webauthn_challenges (id, challenge, type, user_id, payload, origin, rp_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    input.challenge,
    input.type,
    input.userId,
    JSON.stringify(input.payload),
    input.origin,
    input.rpID,
    new Date(Date.now() + CHALLENGE_TTL_MS).toISOString(),
    nowIso(),
  )
  return id
}

interface ChallengeRow {
  id: string
  challenge: string
  type: 'setup' | 'login' | 'invite' | 'add_passkey'
  user_id: string | null
  payload: string
  origin: string
  rp_id: string
  expires_at: string
}

function loadChallenge(id: unknown, type: ChallengeRow['type']): ChallengeRow {
  const row = get<ChallengeRow>('SELECT * FROM webauthn_challenges WHERE id = ?', String(id || ''))
  if (!row || row.type !== type) throw badRequest('Passkey 请求已失效，请重新发起', 'challenge_invalid')
  if (new Date(row.expires_at).getTime() < Date.now()) {
    run('DELETE FROM webauthn_challenges WHERE id = ?', row.id)
    throw badRequest('Passkey 请求已超时，请重新发起', 'challenge_expired')
  }
  return row
}

function persistCredential(userId: string, reg: any, ua: string, name?: string): string {
  const cred = reg.registrationInfo.credential
  const id = randomId('pkr', 8)
  run(
    `INSERT INTO webauthn_credentials (id, user_id, public_key, counter, transports, device_type, backed_up, name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    cred.id,
    userId,
    Buffer.from(cred.publicKey).toString('base64url'),
    cred.counter || 0,
    JSON.stringify(cred.transports || []),
    reg.registrationInfo.credentialDeviceType || 'singleDevice',
    reg.registrationInfo.credentialBackedUp ? 1 : 0,
    (name || deviceName(ua)).slice(0, 60),
    nowIso(),
  )
  return id
}

async function verifyRegistration(req: any, challenge: ChallengeRow, body: any): Promise<any> {
  let verification: any
  try {
    verification = await verifyRegistrationResponse({
      response: body.response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: challenge.origin,
      expectedRPID: challenge.rp_id,
      requireUserVerification: true,
    })
  } catch (err) {
    throw new ApiError(400, passkeyErrorMessage(err), 'passkey_verification_failed')
  }
  if (!verification.verified) throw new ApiError(400, 'Passkey 校验未通过，请重试', 'passkey_verification_failed')
  return verification
}

async function registerPasskey(req: any, reply: any, body: any, kind: ChallengeRow['type']) {
  const { origin, rpID } = rpFromRequest(req)
  const ua = String(req.headers['user-agent'] || '')

  if (kind === 'setup') {
    const count = Number(get<{ c: number }>('SELECT COUNT(*) AS c FROM users')?.c || 0)
    if (count > 0) throw conflict('工作空间已经完成初始化，请直接使用 Passkey 登录', 'already_initialized')
    const name = String(body.name || '').trim()
    const email = assertEmail(body.email)
    if (name.length < 1) throw badRequest('请输入管理员姓名')
    const workspaceName = String(body.workspaceName || '').trim() || '我的工作空间'
    const userId = randomId('usr')
    const options = await generateRegistrationOptions({
      rpName: `${APP_NAME} · ${workspaceName}`,
      rpID,
      userName: email,
      userDisplayName: name,
      userID: new TextEncoder().encode(userId),
      attestationType: 'none',
      timeout: 60000,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    })
    const challengeId = storeChallenge({
      challenge: options.challenge,
      type: 'setup',
      userId: null,
      payload: { userId, name, email, workspaceName },
      origin,
      rpID,
    })
    return reply.send({ challengeId, options })
  }

  if (kind === 'invite') {
    const rawToken = String(body.token || '')
    const invite = get<any>('SELECT * FROM invites WHERE token = ?', rawToken)
    if (!invite) throw notFound('邀请链接无效')
    if (invite.used_at) throw conflict('该邀请已被使用', 'invite_used')
    if (new Date(invite.expires_at).getTime() < Date.now()) throw badRequest('该邀请已过期，请联系管理员重新发送', 'invite_expired')
    if (get('SELECT id FROM users WHERE email = ?', invite.email)) throw conflict('该邮箱已注册，请直接登录', 'email_exists')
    const name = String(body.name || invite.name || '').trim()
    if (!name) throw badRequest('请输入姓名')
    const userId = randomId('usr')
    const options = await generateRegistrationOptions({
      rpName: `${APP_NAME} · ${getSetting('workspace.name', '工作空间')}`,
      rpID,
      userName: invite.email,
      userDisplayName: name,
      userID: new TextEncoder().encode(userId),
      attestationType: 'none',
      timeout: 60000,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    })
    const challengeId = storeChallenge({
      challenge: options.challenge,
      type: 'invite',
      userId: null,
      payload: { inviteId: invite.id, token: rawToken, userId, name, email: invite.email, title: invite.title, role: invite.role, groupIds: JSON.parse(invite.group_ids || '[]') },
      origin,
      rpID,
    })
    return reply.send({ challengeId, options })
  }

  // add_passkey (authenticated user)
  const user = req.user
  if (!user) throw unauthorized()
  const existing = all<{ id: string; transports: string }>('SELECT id, transports FROM webauthn_credentials WHERE user_id = ?', user.id)
  const options = await generateRegistrationOptions({
    rpName: `${APP_NAME} · ${getSetting('workspace.name', '工作空间')}`,
    rpID,
    userName: user.email,
    userDisplayName: user.name,
    userID: new TextEncoder().encode(user.id),
    attestationType: 'none',
    timeout: 60000,
    excludeCredentials: existing.map((c) => ({ id: c.id, transports: JSON.parse(c.transports || '[]') })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  })
  const challengeId = storeChallenge({
    challenge: options.challenge,
    type: 'add_passkey',
    userId: user.id,
    payload: { userId: user.id, name: String(body.name || '').trim() || undefined },
    origin,
    rpID,
  })
  return reply.send({ challengeId, options })
}

async function verifyPasskeyRegistration(req: any, reply: any, body: any, kind: ChallengeRow['type']) {
  const challenge = loadChallenge(body.challengeId, kind)
  const payload = JSON.parse(challenge.payload)
  const ua = String(req.headers['user-agent'] || '')
  const verification = await verifyRegistration(req, challenge, body)

  if (kind === 'setup') {
    const result = tx(() => {
      const count = Number(get<{ c: number }>('SELECT COUNT(*) AS c FROM users')?.c || 0)
      if (count > 0) throw conflict('工作空间已经完成初始化', 'already_initialized')
      const now = nowIso()
      setSetting('workspace.name', payload.workspaceName)
      run(
        "INSERT INTO users (id, email, name, title, role, status, is_demo, created_at, last_login_at) VALUES (?, ?, ?, '基础设施管理员', 'admin', 'active', 0, ?, ?)",
        payload.userId,
        payload.email,
        payload.name,
        now,
        now,
      )
      persistCredential(payload.userId, verification, ua, '首个管理员 Passkey')
      run('DELETE FROM webauthn_challenges WHERE id = ?', challenge.id)
      return payload
    })
    createAuthSession(result.userId, req, reply)
    req.user = { id: result.userId, email: result.email, name: result.name, title: '基础设施管理员', role: 'admin', isDemo: false, hasPasskey: true }
    audit(req, { action: 'workspace.initialized', category: 'system', targetType: 'user', targetId: result.userId, targetName: result.name, detail: '创建工作空间并绑定首个管理员 Passkey' })
    audit(req, { action: 'auth.register', category: 'auth', targetType: 'user', targetId: result.userId, targetName: result.name, detail: '管理员 Passkey 注册成功' })
    return reply.send({ ok: true })
  }

  if (kind === 'invite') {
    const rawToken = String(body.token || payload.token)
    const invite = get<any>('SELECT * FROM invites WHERE token = ?', rawToken)
    if (!invite || invite.id !== payload.inviteId) throw notFound('邀请链接无效')
    if (invite.used_at) throw conflict('该邀请已被使用', 'invite_used')
    if (new Date(invite.expires_at).getTime() < Date.now()) throw badRequest('该邀请已过期', 'invite_expired')
    if (get('SELECT id FROM users WHERE email = ?', invite.email)) throw conflict('该邮箱已注册，请直接登录', 'email_exists')
    const now = nowIso()
    tx(() => {
      run(
        "INSERT INTO users (id, email, name, title, role, status, is_demo, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, 'active', 0, ?, ?)",
        payload.userId,
        invite.email,
        payload.name,
        invite.title || '',
        invite.role || 'member',
        now,
        now,
      )
      persistCredential(payload.userId, verification, ua, '首次注册 Passkey')
      for (const groupId of payload.groupIds || []) {
        if (get('SELECT id FROM groups WHERE id = ?', groupId)) {
          run('INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)', groupId, payload.userId)
        }
      }
      run('UPDATE invites SET used_at = ? WHERE id = ?', now, invite.id)
      run('DELETE FROM webauthn_challenges WHERE id = ?', challenge.id)
    })
    createAuthSession(payload.userId, req, reply)
    req.user = { id: payload.userId, email: invite.email, name: payload.name, title: invite.title || '', role: invite.role || 'member', isDemo: false, hasPasskey: true }
    audit(req, { action: 'auth.invite.accepted', category: 'auth', targetType: 'user', targetId: payload.userId, targetName: payload.name, detail: '通过邀请链接注册账号并绑定 Passkey' })
    return reply.send({ ok: true })
  }

  // add_passkey
  const user = requireUser(req)
  if (challenge.user_id !== user.id) throw forbidden('Passkey 注册请求与当前用户不匹配')
  const credId = persistCredential(user.id, verification, ua, payload.name)
  run('DELETE FROM webauthn_challenges WHERE id = ?', challenge.id)
  audit(req, { action: 'auth.passkey.added', category: 'auth', targetType: 'user', targetId: user.id, targetName: user.name, detail: '新增一个 Passkey 凭据' })
  return reply.send({ ok: true, id: credId })
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const limited = { onRequest: createAuthLimit() }
  app.get('/api/meta', async (req, reply) => {
    const count = Number(get<{ c: number }>('SELECT COUNT(*) AS c FROM users')?.c || 0)
    return reply.send({
      needsSetup: count === 0,
      ...(DEMO_MODE && { demoMode: true }),
      ...(req.user && { workspaceName: getSetting('workspace.name', '') }),
    })
  })

  app.get('/api/auth/session', async (req, reply) => {
    if (!req.user) return reply.send({ user: null })
    return reply.send({
      user: req.user,
      workspaceName: getSetting('workspace.name', '工作空间'),
      demoMode: DEMO_MODE,
    })
  })

  app.get('/api/auth/me', async (req, reply) => {
    try {
      return reply.send({ user: requireUser(req), workspaceName: getSetting('workspace.name', '工作空间'), demoMode: DEMO_MODE })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // ---- First-run setup ----
  app.post('/api/auth/setup/options', limited, async (req, reply) => {
    try {
      return await registerPasskey(req, reply, req.body || {}, 'setup')
    } catch (err) {
      return replyError(reply, err)
    }
  })
  app.post('/api/auth/setup/verify', limited, async (req, reply) => {
    try {
      return await verifyPasskeyRegistration(req, reply, req.body || {}, 'setup')
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // ---- Passkey-only login (discoverable credentials, no username field) ----
  app.post('/api/auth/login/options', limited, async (req, reply) => {
    try {
      const { origin, rpID } = rpFromRequest(req)
      const options = await generateAuthenticationOptions({
        rpID,
        allowCredentials: [],
        userVerification: 'required',
        timeout: 60000,
      })
      const challengeId = storeChallenge({ challenge: options.challenge, type: 'login', userId: null, payload: {}, origin, rpID })
      return reply.send({ challengeId, options })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/auth/login/verify', limited, async (req, reply) => {
    try {
      const body = (req.body || {}) as any
      const challenge = loadChallenge(body.challengeId, 'login')
      const credId = String(body.response?.id || '')
      const cred = get<any>('SELECT * FROM webauthn_credentials WHERE id = ?', credId)
      if (!cred) throw unauthorized('该 Passkey 尚未在此工作空间注册', 'passkey_unknown')
      const userRow = get<any>('SELECT * FROM users WHERE id = ?', cred.user_id)
      if (!userRow || (userRow.is_demo && !DEMO_MODE)) throw unauthorized('账号不存在', 'user_missing')
      if (userRow.status !== 'active') {
        run('DELETE FROM webauthn_challenges WHERE id = ?', challenge.id)
        audit(null, { actorId: userRow.id, actorName: userRow.name, action: 'auth.login', category: 'auth', targetType: 'user', targetId: userRow.id, targetName: userRow.name, detail: '账号已停用，Passkey 登录被拒绝', status: 'denied', ip: clientIp(req) })
        throw forbidden('账号已停用，请联系管理员', 'user_disabled')
      }
      let verification: any
      try {
        verification = await verifyAuthenticationResponse({
          response: body.response,
          expectedChallenge: challenge.challenge,
          expectedOrigin: challenge.origin,
          expectedRPID: challenge.rp_id,
          credential: {
            id: cred.id,
            publicKey: Buffer.from(cred.public_key, 'base64url'),
            counter: Number(cred.counter || 0),
            transports: JSON.parse(cred.transports || '[]'),
          },
          requireUserVerification: true,
        })
      } catch (err) {
        audit(null, { actorId: userRow.id, actorName: userRow.name, action: 'auth.login', category: 'auth', targetType: 'user', targetId: userRow.id, targetName: userRow.name, detail: `Passkey 验证失败：${safeError(err)}`, status: 'failed', ip: clientIp(req) })
        throw new ApiError(401, 'Passkey 验证失败，请重试', 'passkey_verification_failed')
      }
      if (!verification.verified) throw unauthorized('Passkey 验证失败，请重试', 'passkey_verification_failed')
      const now = nowIso()
      run('UPDATE webauthn_credentials SET counter = ?, last_used_at = ? WHERE id = ?', verification.authenticationInfo.newCounter, now, cred.id)
      run('UPDATE users SET last_login_at = ? WHERE id = ?', now, userRow.id)
      run('DELETE FROM webauthn_challenges WHERE id = ?', challenge.id)
      createAuthSession(userRow.id, req, reply)
      req.user = toSessionUser(userRow, true)
      audit(req, { action: 'auth.login', category: 'auth', targetType: 'user', targetId: userRow.id, targetName: userRow.name, detail: `Passkey 验证通过 · ${cred.name}` })
      return reply.send({ ok: true, user: req.user })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.user) audit(req, { action: 'auth.logout', category: 'auth', targetType: 'user', targetId: req.user.id, targetName: req.user.name, detail: '退出登录' })
    destroyAuthSession(req, reply)
    return reply.send({ ok: true })
  })

  // ---- Invite acceptance ----
  app.get('/api/invites/:token', limited, async (req, reply) => {
    try {
      const { token } = req.params as { token: string }
      const invite = get<any>('SELECT * FROM invites WHERE token = ?', token)
      if (!invite) throw notFound('邀请链接无效或已被撤销')
      if (invite.used_at) throw conflict('该邀请已被使用，请联系管理员重新邀请', 'invite_used')
      if (new Date(invite.expires_at).getTime() < Date.now()) throw badRequest('该邀请已过期，请联系管理员重新发送', 'invite_expired')
      const groupIds: string[] = JSON.parse(invite.group_ids || '[]')
      const groups = groupIds.map((id) => get<{ name: string }>('SELECT name FROM groups WHERE id = ?', id)?.name).filter(Boolean)
      return reply.send({
        name: invite.name,
        email: invite.email,
        title: invite.title,
        role: invite.role,
        groups,
        expiresAt: invite.expires_at,
        workspaceName: getSetting('workspace.name', '工作空间'),
      })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/invites/:token/register/options', limited, async (req, reply) => {
    try {
      const { token } = req.params as { token: string }
      return await registerPasskey(req, reply, { ...(req.body || {}), token }, 'invite')
    } catch (err) {
      return replyError(reply, err)
    }
  })
  app.post('/api/invites/:token/register/verify', limited, async (req, reply) => {
    try {
      const { token } = req.params as { token: string }
      return await verifyPasskeyRegistration(req, reply, { ...(req.body || {}), token }, 'invite')
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // ---- Manage own passkeys ----
  app.get('/api/auth/passkeys', async (req, reply) => {
    try {
      const user = requireUser(req)
      const rows = all<any>('SELECT * FROM webauthn_credentials WHERE user_id = ? ORDER BY created_at DESC', user.id)
      const items: PasskeyDTO[] = rows.map((r) => ({
        id: r.id,
        name: r.name,
        deviceType: r.device_type,
        backedUp: !!r.backed_up,
        transports: JSON.parse(r.transports || '[]'),
        createdAt: r.created_at,
        lastUsedAt: r.last_used_at,
      }))
      return reply.send({ passkeys: items })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.post('/api/auth/passkeys/options', async (req, reply) => {
    try {
      requireUser(req)
      return await registerPasskey(req, reply, req.body || {}, 'add_passkey')
    } catch (err) {
      return replyError(reply, err)
    }
  })
  app.post('/api/auth/passkeys/verify', async (req, reply) => {
    try {
      requireUser(req)
      return await verifyPasskeyRegistration(req, reply, req.body || {}, 'add_passkey')
    } catch (err) {
      return replyError(reply, err)
    }
  })

  app.delete('/api/auth/passkeys/:id', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const row = get<{ id: string; user_id: string; name: string }>('SELECT id, user_id, name FROM webauthn_credentials WHERE id = ?', id)
      if (!row || row.user_id !== user.id) throw notFound('Passkey 不存在')
      const count = Number(get<{ c: number }>('SELECT COUNT(*) AS c FROM webauthn_credentials WHERE user_id = ?', user.id)?.c || 0)
      if (count <= 1 && !user.isDemo) throw badRequest('至少需要保留一个 Passkey，避免无法登录')
      run('DELETE FROM webauthn_credentials WHERE id = ?', id)
      audit(req, { action: 'auth.passkey.removed', category: 'auth', targetType: 'user', targetId: user.id, targetName: user.name, detail: `移除 Passkey：${row.name}` })
      return reply.send({ ok: true })
    } catch (err) {
      return replyError(reply, err)
    }
  })

  // ---- Developer preview (only when JUMP_DEMO_MODE=1, never in production mode) ----
  app.post('/api/demo/login', async (req, reply) => {
    try {
      if (!DEMO_MODE) throw forbidden('演示模式未开启', 'demo_disabled')
      const body = (req.body || {}) as any
      const wantAdmin = body.role !== 'member'
      const userId = wantAdmin ? 'usr_admin' : 'usr_chen'
      const row = get<any>('SELECT * FROM users WHERE id = ? AND is_demo = 1', userId)
      if (!row) throw notFound('演示账号尚未初始化')
      const now = nowIso()
      run('UPDATE users SET last_login_at = ? WHERE id = ?', now, userId)
      createAuthSession(userId, req, reply)
      req.user = toSessionUser(row, userHasPasskey(userId))
      audit(req, { action: 'auth.demo_login', category: 'auth', targetType: 'user', targetId: userId, targetName: row.name, detail: wantAdmin ? '演示模式：以管理员身份进入工作台' : '演示模式：以普通成员身份进入工作台' })
      return reply.send({ ok: true, user: req.user })
    } catch (err) {
      return replyError(reply, err)
    }
  })
}
