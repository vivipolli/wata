/**
 * Route access control: every business route must reject unauthenticated calls, and
 * operational routes must reject non-MANAGER users. Routes are enumerated from the router
 * stacks, so a newly added unprotected route makes this suite fail.
 */
import express, { Router } from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))
jest.mock('../../src/services/hedera', () => ({ HederaService: class {} }))
jest.mock('../../src/services/hcs', () => ({ hcsService: {} }))

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

import agreementRoutes from '../../src/routes/agreements'
import agreementOperationRoutes from '../../src/routes/agreementOperations'
import paymentRoutes from '../../src/routes/payments'
import oracleRoutes from '../../src/routes/oracle'
import certificateRoutes from '../../src/routes/certificates'
import measurementRoutes from '../../src/routes/measurements'
import periodRoutes from '../../src/routes/periods'
import decisionRoutes from '../../src/routes/decisions'

type Role = 'PRODUCER' | 'INVESTOR' | 'MANAGER'

const USERS: Record<number, { id: number; email: string; name: string; role: Role; is_active: boolean }> = {
  1: { id: 1, email: 'producer@test.local', name: 'Producer', role: 'PRODUCER', is_active: true },
  2: { id: 2, email: 'investor@test.local', name: 'Investor', role: 'INVESTOR', is_active: true },
  3: { id: 3, email: 'manager@test.local', name: 'Manager', role: 'MANAGER', is_active: true },
  4: { id: 4, email: 'inactive@test.local', name: 'Inactive', role: 'MANAGER', is_active: false }
}

// Any data access beyond auth throws, so a request that reaches a handler yields 500, never 2xx
const fakeDb: any = new Proxy(
  { getUserById: async (id: number) => USERS[id] ?? null },
  {
    get(target, prop) {
      if (prop in target) return (target as any)[prop]
      return async () => { throw new Error(`db.${String(prop)} not available in security tests`) }
    }
  }
)
// Throws synchronously so it also works for sync service methods (e.g. scheduler.stop())
const fakeService: any = new Proxy({}, {
  get: () => () => { throw new Error('service not available in security tests') }
})

function signAccess(userId: number, overrides: jwt.SignOptions = {}, secret = JWT_SECRET): string {
  const user = USERS[userId]
  return jwt.sign({ userId: user.id, email: user.email, role: user.role }, secret, {
    algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users', ...overrides
  })
}

function signRefresh(userId: number): string {
  const user = USERS[userId]
  return jwt.sign({ userId: user.id, email: user.email, type: 'refresh' }, JWT_SECRET, {
    algorithm: 'HS256', expiresIn: '7d', issuer: 'wata-chain', audience: 'wata-users'
  })
}

const MOUNTS: Array<{ base: string; router: Router }> = [
  { base: '/api/agreements', router: agreementOperationRoutes(fakeService, fakeDb) },
  { base: '/api/agreements', router: agreementRoutes(fakeService, fakeDb) },
  { base: '/api/payments', router: paymentRoutes(fakeService, fakeDb) },
  { base: '/api/oracle', router: oracleRoutes(fakeDb, fakeService) },
  { base: '/api/certificates', router: certificateRoutes(fakeService, fakeDb) },
  { base: '/api/measurements', router: measurementRoutes(fakeDb) },
  { base: '/api/periods', router: periodRoutes(fakeDb) },
  { base: '/api/decisions', router: decisionRoutes(fakeDb) }
]

const app = express()
app.use(express.json())
for (const { base, router } of MOUNTS) app.use(base, router)

interface RouteDef { method: 'get' | 'post' | 'put' | 'delete'; path: string }

function listRoutes(): RouteDef[] {
  const routes: RouteDef[] = []
  for (const { base, router } of MOUNTS) {
    for (const layer of (router as any).stack) {
      if (!layer.route) continue
      const concrete = String(layer.route.path).replace(/:([A-Za-z]+)/g, '1')
      for (const method of Object.keys(layer.route.methods)) {
        routes.push({ method: method as RouteDef['method'], path: `${base}${concrete}` })
      }
    }
  }
  return routes
}

const ALL_ROUTES = listRoutes()
const MUTATING_ROUTES = ALL_ROUTES.filter(r => r.method !== 'get')

// Operational routes: spend operator funds, write readings/scores or change payout basis
const MANAGER_ONLY = [
  'post /api/agreements/',
  'post /api/agreements/1/link-onchain',
  'post /api/payments/trigger-check/1',
  'post /api/payments/process/1',
  'post /api/payments/reconcile',
  'post /api/decisions/call/1/1',
  'post /api/decisions/reopen/1/1',
  'post /api/decisions/confirm',
  'post /api/certificates/payment/1/prepare',
  'post /api/certificates/1/confirm',
  'post /api/certificates/1/deliver',
  'post /api/agreements/1/periods/1/expire',
  'post /api/agreements/1/admin-call',
  'post /api/agreements/1/sync-funder',
  'post /api/measurements/',
  'post /api/measurements/import-inea',
  'post /api/oracle/score-period',
  'post /api/oracle/score-period/preview',
]

// Investor wallet flows: the investor's own deposit, prepared and confirmed
const INVESTOR_ONLY = [
  'post /api/payments/deposit-call/1',
  'post /api/payments/deposits/confirm'
]

// Producer wallet flow: the producer's own withdrawal of payouts the contract kept
const PRODUCER_ONLY = ['post /api/payments/withdraw-call']

// Routes that are intentionally disabled regardless of role
const DISABLED = ['post /api/payments/contribute/1']

const key = (r: RouteDef) => `${r.method} ${r.path}`

describe('route inventory', () => {
  it('discovers the routes of every router', () => {
    // A floor that catches a broken discovery; the classification tests below check every route individually.
    expect(ALL_ROUTES.length).toBeGreaterThan(30)
  })

  it('classifies every mutating route', () => {
    const known = new Set([...MANAGER_ONLY, ...DISABLED, ...INVESTOR_ONLY, ...PRODUCER_ONLY])
    const unclassified = MUTATING_ROUTES.map(key).filter(k => !known.has(k))
    expect(unclassified).toEqual([])
  })
})

describe('authentication is required on every route', () => {
  it.each(ALL_ROUTES.map(r => [key(r), r] as const))('%s → 401 without token', async (_k, r) => {
    const res = await (request(app) as any)[r.method](r.path).send({})
    expect(res.status).toBe(401)
  })

  it.each(MUTATING_ROUTES.map(r => [key(r), r] as const))('%s → 401 with a refresh token', async (_k, r) => {
    const res = await (request(app) as any)[r.method](r.path)
      .set('Authorization', `Bearer ${signRefresh(3)}`).send({})
    expect(res.status).toBe(401)
  })

  it.each([
    ['wrong secret', () => signAccess(3, {}, 'another-secret-that-is-long-enough-0123456789')],
    ['wrong issuer', () => signAccess(3, { issuer: 'someone-else' })],
    ['wrong audience', () => signAccess(3, { audience: 'someone-else' })],
    ['inactive user', () => signAccess(4)]
  ])('rejects %s', async (_label, makeToken) => {
    const res = await request(app).post('/api/oracle/process')
      .set('Authorization', `Bearer ${makeToken()}`).send({})
    expect(res.status).toBe(401)
  })

  it('rejects unsigned (alg: none) tokens', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
    const payload = Buffer.from(JSON.stringify({
      userId: 3, email: USERS[3].email, role: 'MANAGER', iss: 'wata-chain', aud: 'wata-users'
    })).toString('base64url')
    const res = await request(app).post('/api/oracle/process')
      .set('Authorization', `Bearer ${header}.${payload}.`).send({})
    expect(res.status).toBe(401)
  })
})

describe('operational routes require MANAGER', () => {
  const byKey = new Map(ALL_ROUTES.map(r => [key(r), r]))

  it.each(MANAGER_ONLY)('%s → 403 for PRODUCER and INVESTOR', async (k) => {
    const r = byKey.get(k)!
    expect(r).toBeDefined()
    for (const userId of [1, 2]) {
      const res = await (request(app) as any)[r.method](r.path)
        .set('Authorization', `Bearer ${signAccess(userId)}`).send({})
      expect(res.status).toBe(403)
    }
  })

  // P4: the refusal names no policy (required roles) and no role; the detail is logged under the request id
  it.each(MANAGER_ONLY)('%s → 403 body carries only a stable code and the request id', async (k) => {
    const r = byKey.get(k)!
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const res = await (request(app) as any)[r.method](r.path).set('Authorization', `Bearer ${signAccess(1)}`).send({})
      expect(res.status).toBe(403)
      if (res.body.code === 'FORBIDDEN_ROLE') {
        expect(Object.keys(res.body).sort()).toEqual(['code', 'error', 'requestId', 'success'])
        expect(JSON.stringify(res.body)).not.toMatch(/MANAGER|PRODUCER|INVESTOR|required|current/)
        expect(warn.mock.calls.map(c => String(c[0])).some(l => l.includes(res.body.requestId) && l.includes('"required":["MANAGER"]'))).toBe(true)
      } else {
        // Routes that refuse through their own read rule still must not echo roles
        expect(JSON.stringify(res.body)).not.toMatch(/"required"|"current"/)
      }
    } finally {
      warn.mockRestore()
    }
  })

  it.each(MANAGER_ONLY)('%s → passes the access check for MANAGER', async (k) => {
    const r = byKey.get(k)!
    const res = await (request(app) as any)[r.method](r.path)
      .set('Authorization', `Bearer ${signAccess(3)}`).send({})
    expect([401, 403]).not.toContain(res.status)
  })

  it.each(PRODUCER_ONLY)('%s is restricted to PRODUCER', async route => {
    const [method, path] = route.split(' ')
    for (const userId of [2, 3]) {
      const res = await (request(app) as any)[method](path).set('Authorization', `Bearer ${signAccess(userId)}`).send({})
      expect(res.status).toBe(403)
    }
  })

  it.each(INVESTOR_ONLY)('%s is restricted to INVESTOR', async route => {
    const [method, path] = route.split(' ')
    for (const userId of [1, 3]) {
      const res = await (request(app) as any)[method](path).set('Authorization', `Bearer ${signAccess(userId)}`).send({})
      expect(res.status).toBe(403)
    }
  })
})

describe('removed and disabled fund-moving routes', () => {
  it('POST /api/hedera/transfer no longer exists', async () => {
    const res = await request(app).post('/api/hedera/transfer')
      .set('Authorization', `Bearer ${signAccess(3)}`).send({ toAddress: '0.0.1', amount: 1 })
    expect(res.status).toBe(404)
  })

  it('POST /api/payments/contribute is disabled even for authenticated users', async () => {
    for (const userId of [1, 2, 3]) {
      const res = await request(app).post('/api/payments/contribute/1')
        .set('Authorization', `Bearer ${signAccess(userId)}`).send({ amount: 1, investorAddress: '0.0.1' })
      expect(res.status).toBe(410)
    }
  })

  it('POST /api/payments/process never reports success without the ledger', async () => {
    const res = await request(app).post('/api/payments/process/1')
      .set('Authorization', `Bearer ${signAccess(3)}`).send({})
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(res.body.success).toBe(false)
  })
})
