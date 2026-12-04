/**
 * Hardening of the public auth routes (audit 2026-11-20): what an answer may reveal, what a malformed body
 * may cause, and which sessions survive a password change.
 */
import express from 'express'
import request from 'supertest'
import { cookieOf, sessionStore } from './helpers/refreshSessions'

const ORIGINAL_ENV = { ...process.env }

beforeEach(() => {
  process.env.JWT_SECRET = 'd'.repeat(48)
  process.env.BCRYPT_SALT_ROUNDS = '4'
  process.env.NODE_ENV = 'test'
})

afterEach(() => {
  process.env = { ...ORIGINAL_ENV }
  jest.resetModules()
})

// A fresh router (and fresh rate limiters) over the given database double
function buildApp(db: Record<string, unknown>) {
  jest.doMock('../../src/services/orm/prismaDatabase', () => ({
    PrismaDatabase: class {
      constructor() { Object.assign(this, db) }
      async initialize() {}
    }
  }))
  const authRoutes = require('../../src/routes/auth').default
  const app = express()
  app.use(express.json())
  app.use('/api/auth', authRoutes)
  return app
}

describe('validation answers', () => {
  it('never echo a submitted password', async () => {
    const app = buildApp({ getUserByEmail: async () => null })
    const weak = 'onlylowercaseletters'
    const res = await request(app).post('/api/auth/register')
      .send({ email: 'new@test.local', name: 'New User', password: weak, role: 'PRODUCER' })
    expect(res.status).toBe(400)
    expect(res.body.details.some((d: { field: string }) => d.field === 'password')).toBe(true)
    expect(JSON.stringify(res.body)).not.toContain(weak)
  })
})

describe('malformed auth bodies', () => {
  it.each([
    ['an array', ['a@test.local']],
    ['an object', { $ne: 'x' }],
    ['a number', 42]
  ])('answers 400 (not 500) when email is %s', async (_label, email) => {
    const app = buildApp({ getUserByEmail: async () => { throw new Error('the database must not be reached') } })
    for (const path of ['/api/auth/login', '/api/auth/register']) {
      const res = await request(app).post(path)
        .send({ email, name: 'New User', password: 'Strong-pass-1!', role: 'PRODUCER' })
      expect(res.status).toBe(400)
      expect(res.body.details).toEqual([{ field: 'email', message: 'email must be text' }])
    }
  })
})

describe('login answers', () => {
  const bcrypt = require('bcrypt')
  const load = () => require('../../src/services/auth').AuthService

  it('do not reveal that an account is deactivated to someone without its password', async () => {
    const AuthService = load()
    const user = { id: 7, email: 'off@test.local', name: 'Off', role: 'PRODUCER', is_active: false, password: await bcrypt.hash('Right-pass-1!', 4) }
    const service = new AuthService({ getUserByEmail: async () => user, updateUserLastLogin: async () => {} } as never)
    await expect(service.login({ email: user.email, password: 'Wrong-pass-1!' }))
      .resolves.toEqual({ success: false, error: 'Invalid email or password' })
    await expect(service.login({ email: user.email, password: 'Right-pass-1!' }))
      .resolves.toEqual({ success: false, error: 'Account is deactivated' })
  })

  it('spend the same bcrypt comparison on an unknown email as on a known one', async () => {
    const AuthService = load()
    const compare = jest.spyOn(require('bcrypt'), 'compare')
    const service = new AuthService({ getUserByEmail: async () => null } as never)
    await expect(service.login({ email: 'nobody@test.local', password: 'Any-pass-1!' }))
      .resolves.toEqual({ success: false, error: 'Invalid email or password' })
    expect(compare).toHaveBeenCalledTimes(1)
    compare.mockRestore()
  })
})

describe('access token answers', () => {
  it('tell an expired token apart from an invalid one', async () => {
    const jwt = require('jsonwebtoken')
    const app = buildApp({ getUserById: async () => ({ id: 1, email: 'a@test.local', name: 'A', role: 'PRODUCER', is_active: true }) })
    const opts = { algorithm: 'HS256', issuer: 'wata-chain', audience: 'wata-users' }
    const expired = jwt.sign({ userId: 1, email: 'a@test.local', role: 'PRODUCER' }, process.env.JWT_SECRET, { ...opts, expiresIn: -10 })
    const res = await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${expired}`)
    expect(res.status).toBe(401)
    expect(res.body.error).toBe('Token expired')
    const forged = await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${expired}x`)
    expect(forged.body.error).toBe('Invalid token')
  })
})

const SAME_ORIGIN = { 'X-Requested-With': 'wata' }

describe('refresh endpoint', () => {
  it('blocks the 6th failed refresh from the same IP', async () => {
    const app = buildApp({})
    const statuses: number[] = []
    for (let i = 0; i < 6; i++) {
      statuses.push((await request(app).post('/api/auth/refresh').set(SAME_ORIGIN).set('Cookie', `__Host-wata_refresh=forged.${i}.token`)).status)
    }
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401])
    expect(statuses[5]).toBe(429)
  })
})

describe('a password change ends earlier sessions', () => {
  const jwt = require('jsonwebtoken')
  const opts = { algorithm: 'HS256', issuer: 'wata-chain', audience: 'wata-users', expiresIn: '1h' }
  const nowSeconds = () => Math.floor(Date.now() / 1000)
  const userChangedAt = (changedAt: Date | null) =>
    ({ id: 3, email: 'p@test.local', name: 'P', role: 'PRODUCER', is_active: true, password: 'x', password_changed_at: changedAt })
  const access = (iat: number) => jwt.sign({ userId: 3, email: 'p@test.local', role: 'PRODUCER', iat }, process.env.JWT_SECRET, opts)
  const refresh = (iat: number) => jwt.sign({ userId: 3, email: 'p@test.local', type: 'refresh', jti: 'j-old', fam: 'f-old', iat }, process.env.JWT_SECRET, opts)

  it('refuses an access token issued before the change and accepts one issued after it', async () => {
    const user = userChangedAt(new Date())
    const app = buildApp({ getUserById: async () => user })
    const old = await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${access(nowSeconds() - 60)}`)
    expect(old.status).toBe(401)
    expect(old.body.error).toBe('Session ended by a password change')
    const fresh = await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${access(nowSeconds())}`)
    expect(fresh.status).toBe(200)
  })

  it('refuses a refresh token issued before the change', async () => {
    const user = userChangedAt(new Date())
    const app = buildApp({ getUserById: async () => user, ...sessionStore() })
    const res = await request(app).post('/api/auth/refresh').set(SAME_ORIGIN).set('Cookie', `__Host-wata_refresh=${refresh(nowSeconds() - 60)}`)
    expect(res.status).toBe(401)
    expect(res.body.error).toBe('Session ended by a password change')
  })

  it('leaves sessions alone on an account whose password never changed', async () => {
    const app = buildApp({ getUserById: async () => userChangedAt(null) })
    const res = await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${access(nowSeconds() - 600)}`)
    expect(res.status).toBe(200)
  })

  it('stamps the change, revokes every refresh family and hands the caller a new session', async () => {
    const bcrypt = require('bcrypt')
    const store = sessionStore()
    const user: any = userChangedAt(null)
    user.password = await bcrypt.hash('Old-pass-1!', 4)
    const db = {
      ...store,
      getUserById: async () => user,
      updateUserPassword: jest.fn(async (_id: number, hash: string, at: Date) => { user.password = hash; user.password_changed_at = at })
    }
    const app = buildApp(db)
    await store.createRefreshSession({ jti: 'other-device', familyId: 'fam-other', userId: 3, expiresAt: new Date(Date.now() + 3600e3) })
    const before = access(nowSeconds() - 60)
    const res = await request(app).post('/api/auth/change-password').set('Authorization', `Bearer ${before}`)
      .send({ currentPassword: 'Old-pass-1!', newPassword: 'New-pass-2!', confirmPassword: 'New-pass-2!' })
    expect(res.status).toBe(200)
    expect(db.updateUserPassword).toHaveBeenCalledTimes(1)
    expect(await store.isRefreshFamilyRevoked('fam-other')).toBe(true)
    expect(res.body.data.refreshToken).toBeUndefined()
    expect((await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${before}`)).status).toBe(401)
    expect((await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${res.body.data.token}`)).status).toBe(200)
    const cookie = cookieOf(res)
    expect(cookie).toBeDefined()
    expect((await request(app).post('/api/auth/refresh').set(SAME_ORIGIN).set('Cookie', cookie!)).status).toBe(200)
  })
})
