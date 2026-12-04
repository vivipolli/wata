/**
 * No route answers an internal error message. Every router is mounted on a database and a ledger
 * whose every call throws an error carrying a sentinel; each route is called as a manager and as an
 * investor. The sentinel must never reach a response body, and every 5xx must carry a request id
 * (the full error is in the server log under it). A source scan blocks the old leaking patterns.
 */
import fs from 'fs'
import path from 'path'
import express, { type Router } from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'

const SENTINEL = 'INTERNAL-SENTINEL-db-row-7-socket'
const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

const USERS: Record<number, any> = {
  1: { id: 1, email: 'm@t', name: 'M', role: 'MANAGER', is_active: true },
  2: { id: 2, email: 'i@t', name: 'I', role: 'INVESTOR', is_active: true, address: '0x' + '22'.repeat(20), address_verified_at: new Date(0) }
}
const boom = () => { throw new Error(`${SENTINEL} failed`) }
const failing = (keep: Record<string, unknown> = {}): any => new Proxy(keep, {
  get: (target, prop) => (prop in target ? (target as any)[prop] : prop === 'then' ? undefined : async () => boom())
})

jest.mock('../../src/services/orm/prismaDatabase', () => ({
  PrismaDatabase: class {
    constructor() {
      return failing({ initialize: async () => undefined, getUserById: async (id: number) => USERS[id] ?? null })
    }
  }
}))
jest.mock('../../src/services/hedera', () => ({ HederaService: class {} }))
jest.mock('../../src/services/hcs', () => ({ hcsService: failing() }))

import agreementRoutes from '../../src/routes/agreements'
import paymentRoutes from '../../src/routes/payments'
import oracleRoutes from '../../src/routes/oracle'
import certificateRoutes from '../../src/routes/certificates'
import measurementRoutes from '../../src/routes/measurements'
import authRoutes from '../../src/routes/auth'
import { PrismaDatabase } from '../../src/services/orm/prismaDatabase'

const db: any = new (PrismaDatabase as any)()
const ledger: any = failing({ getEscrowService: () => failing() })
const MOUNTS: Array<{ base: string; router: Router }> = [
  { base: '/api/agreements', router: agreementRoutes(ledger, db, failing(), failing()) },
  { base: '/api/payments', router: paymentRoutes(ledger, db, { escrow: failing(), audit: failing() }) },
  { base: '/api/oracle', router: oracleRoutes(db, ledger, { scorePeriod: failing() }) },
  { base: '/api/certificates', router: certificateRoutes(ledger, db, { service: failing() }) },
  { base: '/api/measurements', router: measurementRoutes(db) },
  { base: '/api/auth', router: authRoutes }
]
const app = express()
app.use(express.json())
for (const { base, router } of MOUNTS) app.use(base, router)

const ROUTES = MOUNTS.flatMap(({ base, router }) => (router as any).stack
  .filter((l: any) => l.route)
  .flatMap((l: any) => Object.keys(l.route.methods).map(method => ({
    method, path: `${base}${String(l.route.path).replace(/:([A-Za-z]+)/g, (_: string, name: string) => (/address/i.test(name) ? USERS[2].address : '1'))}`
  }))))

// A body that gets past input validation where a route needs one, so the failing data layer is reached
const BODY = {
  agreementId: 1, from: '2024-01-01', to: '2024-12-31', onchainAgreementId: 0, transactionId: '0.0.1@1.2',
  decision: 'approve', amountTinybar: '100', address: USERS[2].address, name: 'Nome', email: 'x@y.z',
  password: 'Str0ng-pass!', role: 'PRODUCER', measurements: [], producerName: 'P', producerAddress: USERS[2].address,
  baseValue: 1, hectares: 1, topicId: '0.0.5', message: 'm', content: 'c'
}

const QUERY = `station=00RJ24MC0010&from=2024-01-01&to=2024-12-31&userAddress=${USERS[2].address}`

describe('no internal error message reaches a response', () => {
  it('finds the routes of every router', () => {
    expect(ROUTES.length).toBeGreaterThan(40)
  })

  it.each([1, 2])('user %i: every route hides the internal error and 5xx carry a request id', async (userId) => {
    const token = jwt.sign({ userId, email: USERS[userId].email, role: USERS[userId].role }, JWT_SECRET, {
      algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
    })
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const leaks: string[] = []
    const missingId: string[] = []
    let failures = 0
    for (const { method, path: url } of ROUTES) {
      // Query values that pass validation, so GET routes reach the data layer too
      const target = method === 'get' ? `${url}${url.includes('?') ? '&' : '?'}${QUERY}` : url
      const res = await (request(app) as any)[method](target).set('Authorization', `Bearer ${token}`).send(BODY)
      const text = JSON.stringify(res.body) + (res.text ?? '')
      if (text.includes(SENTINEL)) leaks.push(`${method.toUpperCase()} ${url} -> ${res.status}`)
      if (res.status >= 500) {
        failures++
        if (typeof res.body?.requestId !== 'string' && typeof res.body?.data?.requestId !== 'string') missingId.push(`${method.toUpperCase()} ${url} -> ${res.status}`)
      }
    }
    spy.mockRestore()
    expect(leaks).toEqual([])
    expect(missingId).toEqual([])
    // The failing data layer is actually reached by many routes, so the check is not vacuous
    expect(failures).toBeGreaterThan(10)
  }, 60000)
})

describe('source scan', () => {
  it('no router copies an error message into a response', () => {
    const dir = path.join(__dirname, '..', '..', 'src', 'routes')
    const found: string[] = []
    for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.ts'))) {
      fs.readFileSync(path.join(dir, file), 'utf8').split('\n').forEach((line, i) => {
        // Errors are logged only through logServerError/sendServerError (request id, redaction)
        if (/instanceof Error \? (error|err)\.message|String\((error|err)\)|res\.status\(5\d\d\)|console\.error\(/.test(line)) found.push(`${file}:${i + 1}`)
      })
    }
    expect(found).toEqual([])
  })
})
