/**
 * Refresh sessions (audit 2026-11-20, approved by the owner): the refresh token travels only in a __Host- HttpOnly
 * cookie, rotates on every use, a reused token revokes its whole family, sign-out revokes on the server, and the
 * cookie-authenticated routes accept same-origin requests only.
 */
import express from 'express'
import request from 'supertest'
import { cookieOf, sessionStore } from './helpers/refreshSessions'

const ORIGINAL_ENV = { ...process.env }
const SAME_ORIGIN = { 'X-Requested-With': 'wata' }
const PASSWORD = 'Right-pass-1!'

beforeEach(() => {
  process.env.JWT_SECRET = 'e'.repeat(48)
  process.env.BCRYPT_SALT_ROUNDS = '4'
  process.env.NODE_ENV = 'test'
  process.env.ALLOWED_ORIGINS = 'https://app.wata.example'
})
afterEach(() => {
  process.env = { ...ORIGINAL_ENV }
  jest.resetModules()
  jest.useRealTimers()
})

async function setup() {
  const bcrypt = require('bcrypt')
  const store = sessionStore()
  const user = { id: 5, email: 'u@test.local', name: 'U', role: 'INVESTOR', is_active: true, password: await bcrypt.hash(PASSWORD, 4), password_changed_at: null }
  const db = { ...store, getUserByEmail: async () => user, getUserById: async () => user, updateUserLastLogin: async () => {} }
  jest.doMock('../../src/services/orm/prismaDatabase', () => ({
    PrismaDatabase: class { constructor() { Object.assign(this, db) } async initialize() {} }
  }))
  const app = express()
  app.use(express.json())
  app.use('/api/auth', require('../../src/routes/auth').default)
  const login = await request(app).post('/api/auth/login').send({ email: user.email, password: PASSWORD })
  return { app, store, login, cookie: cookieOf(login)! }
}
const refresh = (app: express.Express, cookie: string) => request(app).post('/api/auth/refresh').set(SAME_ORIGIN).set('Cookie', cookie)

describe('sign-in', () => {
  it('sets the refresh token only in a __Host- HttpOnly Secure SameSite=Strict cookie', async () => {
    const { login, store } = await setup()
    expect(login.status).toBe(200)
    expect(login.body.data.token).toEqual(expect.any(String))
    expect(login.body.data.refreshToken).toBeUndefined()
    const raw = ([] as string[]).concat(login.headers['set-cookie'] as unknown as string[]).find(c => c.startsWith('__Host-wata_refresh='))!
    expect(raw).toMatch(/; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/)
    expect(raw).not.toMatch(/Domain=/i)
    expect(store.rows).toHaveLength(1)
  })
})

describe('refresh', () => {
  it('rotates: answers a new access token and the user, sets the next cookie, consumes the old one', async () => {
    const { app, store, cookie } = await setup()
    const res = await refresh(app, cookie)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ token: expect.any(String), user: { id: 5, role: 'INVESTOR' } })
    expect(cookieOf(res)).toBeDefined()
    expect(cookieOf(res)).not.toBe(cookie)
    expect(store.rows).toHaveLength(2)
    expect(store.rows[0].rotated_at).not.toBeNull()
  })

  it('treats the old token used again right away as a concurrent tab: 409, nothing revoked', async () => {
    const { app, store, cookie } = await setup()
    expect((await refresh(app, cookie)).status).toBe(200)
    const again = await refresh(app, cookie)
    expect(again.status).toBe(409)
    expect(again.body.code).toBe('REFRESH_RACE')
    expect(store.rows.some(r => r.revoked_at)).toBe(false)
  })

  it('revokes the whole family when a rotated token comes back later, and ends its access tokens', async () => {
    const { app, store, cookie, login } = await setup()
    const first = await refresh(app, cookie)
    const latest = cookieOf(first)!
    store.rows[0].rotated_at = new Date(Date.now() - 60_000) // the copy shows up a minute after rotation
    const reuse = await refresh(app, cookie)
    expect(reuse.status).toBe(401)
    expect(reuse.body.code).toBe('REFRESH_REUSE')
    expect(store.rows.every(r => r.revoked_at)).toBe(true)
    expect((await refresh(app, latest)).status).toBe(401)
    const verify = await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${first.body.data.token}`)
    expect(verify.status).toBe(401)
    expect((await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${login.body.data.token}`)).status).toBe(401)
  })

  it('ignores a refresh token sent in the body', async () => {
    const { app, cookie } = await setup()
    const res = await request(app).post('/api/auth/refresh').set(SAME_ORIGIN).send({ refreshToken: cookie.split('=')[1] })
    expect(res.status).toBe(401)
    expect(res.body.code).toBe('NO_SESSION')
  })

  it('refuses a refresh token from before rotation existed (no jti or family)', async () => {
    const { app } = await setup()
    const jwt = require('jsonwebtoken')
    const legacy = jwt.sign({ userId: 5, email: 'u@test.local', type: 'refresh' }, process.env.JWT_SECRET, { algorithm: 'HS256', issuer: 'wata-chain', audience: 'wata-users', expiresIn: '1h' })
    const res = await refresh(app, `__Host-wata_refresh=${legacy}`)
    expect(res.status).toBe(401)
    expect(res.body.code).toBe('INVALID')
  })
})

describe('sign-out', () => {
  it('revokes the family on the server, clears the cookie and ends the access token', async () => {
    const { app, store, cookie, login } = await setup()
    const res = await request(app).post('/api/auth/logout').set(SAME_ORIGIN).set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(([] as string[]).concat(res.headers['set-cookie'] as unknown as string[]).some(c => /^__Host-wata_refresh=;.*Max-Age=0/.test(c))).toBe(true)
    expect(store.rows.every(r => r.revoked_at && r.revoked_reason === 'logout')).toBe(true)
    expect((await refresh(app, cookie)).status).toBe(401)
    expect((await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${login.body.data.token}`)).status).toBe(401)
  })
})

describe('CSRF on the cookie routes', () => {
  it.each([
    ['without the X-Requested-With header', {}],
    ['from another origin', { ...SAME_ORIGIN, Origin: 'https://attacker.example' }],
    ['marked cross-site by the browser', { ...SAME_ORIGIN, 'Sec-Fetch-Site': 'cross-site' }]
  ])('refuses refresh and logout %s', async (_label, headers) => {
    const { app, store, cookie } = await setup()
    for (const path of ['/api/auth/refresh', '/api/auth/logout']) {
      const res = await request(app).post(path).set(headers as Record<string, string>).set('Cookie', cookie)
      expect(res.status).toBe(403)
      expect(res.body.code).toBe('CSRF')
    }
    expect(store.rows.some(r => r.rotated_at || r.revoked_at)).toBe(false)
  })

  it('accepts the deployment origin and a same-origin fetch', async () => {
    const { app, cookie } = await setup()
    const res = await request(app).post('/api/auth/refresh')
      .set({ ...SAME_ORIGIN, Origin: 'https://app.wata.example', 'Sec-Fetch-Site': 'same-origin' }).set('Cookie', cookie)
    expect(res.status).toBe(200)
  })
})
