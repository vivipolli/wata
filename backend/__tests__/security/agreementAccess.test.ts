/**
 * One read-access rule across every read route keyed by agreement, address or global list.
 * A producer reads only its own agreement and address, and only with a proven address; an
 * investor reads agreements and global lists but only its own address-scoped data; a manager
 * reads everything; any other role reads nothing. A refusal never touches the data.
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))
jest.mock('../../src/services/hedera', () => ({ HederaService: class {} }))
jest.mock('../../src/services/hcs', () => ({ hcsService: {} }))

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

import agreementRoutes from '../../src/routes/agreements'
import paymentRoutes from '../../src/routes/payments'
import oracleRoutes from '../../src/routes/oracle'
import certificateRoutes from '../../src/routes/certificates'
import { canReadAddress, canReadAgreement, canReadGlobal } from '../../src/middleware/agreementAccess'

const OWNER_ADDR = '0x742d35cc6639c0532feb217f5e4b9af48bf9ba2a'
const OTHER_ADDR = '0x1111111111111111111111111111111111111111'
const verified = new Date(0)
const USERS: Record<number, any> = {
  1: { id: 1, email: 'm@t', name: 'M', role: 'MANAGER', is_active: true },
  2: { id: 2, email: 'i@t', name: 'I', role: 'INVESTOR', is_active: true, address: OTHER_ADDR, address_verified_at: verified },
  3: { id: 3, email: 'own@t', name: 'Own', role: 'PRODUCER', is_active: true, address: OWNER_ADDR.toUpperCase().replace('0X', '0x'), address_verified_at: verified },
  4: { id: 4, email: 'oth@t', name: 'Oth', role: 'PRODUCER', is_active: true, address: OTHER_ADDR, address_verified_at: verified },
  5: { id: 5, email: 'unp@t', name: 'Unp', role: 'PRODUCER', is_active: true, address: OWNER_ADDR, address_verified_at: null },
  6: { id: 6, email: 'aud@t', name: 'Aud', role: 'AUDITOR', is_active: true }
}
const [MANAGER, INVESTOR, OWNER, OTHER, UNPROVEN, AUDITOR] = [1, 2, 3, 4, 5, 6].map(i => USERS[i])
const token = (u: any) => jwt.sign({ userId: u.id, email: u.email, role: u.role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})

const AGREEMENT = { id: 17, producer_address: OWNER_ADDR, blockchain_id: 0, is_active: true }
let db: any
let app: express.Application

beforeEach(() => {
  const data = jest.fn(async () => [])
  db = {
    getUserById: jest.fn(async (id: number) => USERS[id] ?? null),
    getAgreement: jest.fn(async (id: number) => (id === 17 ? AGREEMENT : null)),
    getBatch: jest.fn(async (id: number) => (id === 9 ? { id: 9, agreement_id: 17 } : null)),
    getPayment: jest.fn(async (id: number) => (id === 5 ? { id: 5, agreement_id: 17 } : null)),
    getReadingsByAgreement: data, getPaymentsByAgreement: data, getInvestmentsByAgreement: data,
    getBatchesByAgreement: data, getOracleLogsByBatch: data, getRecentOracleLogs: data, getPendingBatches: data,
    getPendingPayments: data, getPaymentHistory: data, getPaymentsByProducerAddress: data, getInvestmentsByUser: data,
    getPaymentsWithBlockchainData: data, getRecentReadings: data, getAgreementsByProducer: data, getReadingsSince: data,
    getOracleLogForBatchAction: jest.fn(async () => null),
    getCertificateByPayment: jest.fn(async () => ({ id: 1, payment_id: 5 }))
  }
  const hedera: any = {}
  app = express()
  app.use(express.json())
  app.use('/api/agreements', agreementRoutes(hedera, db))
  app.use('/api/payments', paymentRoutes(hedera, db, { audit: {} as any }))
  app.use('/api/oracle', oracleRoutes(db, hedera, { scorePeriod: { scorePeriod: jest.fn() } as any }))
  app.use('/api/certificates', certificateRoutes(hedera, db, { service: {} as any }))
})

// Data methods a refused request must never call
const DATA = ['getReadingsByAgreement', 'getPaymentsByAgreement', 'getInvestmentsByAgreement', 'getBatchesByAgreement',
  'getOracleLogsByBatch', 'getRecentOracleLogs', 'getPendingBatches', 'getPendingPayments', 'getPaymentHistory',
  'getPaymentsByProducerAddress', 'getInvestmentsByUser', 'getPaymentsWithBlockchainData', 'getRecentReadings',
  'getAgreementsByProducer', 'getCertificateByPayment']

const AGREEMENT_ROUTES = ['/api/agreements/17', '/api/agreements/17/payments', '/api/payments/agreement/17',
  '/api/payments/investments/17', '/api/oracle/batches/agreement/17', '/api/oracle/batch/9',
  '/api/oracle/contract/17/status', '/api/oracle/contract/17/batches']
const ADDRESS_ROUTES = (a: string) => [`/api/agreements/producer/${a}`, `/api/payments/user-payments/${a}`,
  `/api/payments/user-investments/${a}`, `/api/payments/blockchain-records?userAddress=${a}`, `/api/oracle/producer/${a}/status`]
const GLOBAL_ROUTES = ['/api/payments/pending', '/api/payments/history', '/api/payments/stats', '/api/oracle/logs',
  '/api/oracle/stats']

async function status(path: string, user: any) {
  return (await request(app).get(path).set('Authorization', `Bearer ${token(user)}`)).status
}
function expectNoDataRead() {
  for (const m of DATA) expect(db[m]).not.toHaveBeenCalled()
}

describe('routes keyed by agreement', () => {
  it.each(AGREEMENT_ROUTES)('%s: manager, investor and the owning producer read it', async (path) => {
    for (const u of [MANAGER, INVESTOR, OWNER]) expect(await status(path, u)).toBe(200)
  })
  it.each(AGREEMENT_ROUTES)('%s: another producer, an unproven address and other roles are refused untouched', async (path) => {
    for (const u of [OTHER, UNPROVEN, AUDITOR]) expect(await status(path, u)).toBe(403)
    expectNoDataRead()
  })
})

describe('routes keyed by address', () => {
  it.each(ADDRESS_ROUTES(OWNER_ADDR))('%s: the owner (any letter case) and the manager read it', async (path) => {
    for (const u of [OWNER, MANAGER]) expect(await status(path, u)).toBe(200)
  })
  it.each(ADDRESS_ROUTES(OWNER_ADDR))("%s: another producer, an investor and an unproven address are refused untouched", async (path) => {
    for (const u of [OTHER, INVESTOR, UNPROVEN, AUDITOR]) expect(await status(path, u)).toBe(403)
    expectNoDataRead()
  })
})

describe('global lists', () => {
  it.each(GLOBAL_ROUTES)('%s: manager and investor read it; producers and other roles do not', async (path) => {
    for (const u of [MANAGER, INVESTOR]) expect(await status(path, u)).toBe(200)
    db.getRecentOracleLogs.mockClear(); db.getPendingBatches.mockClear(); db.getPendingPayments.mockClear()
    db.getPaymentHistory.mockClear(); db.getRecentReadings.mockClear()
    for (const u of [OWNER, AUDITOR]) expect(await status(path, u)).toBe(403)
    expectNoDataRead()
  })
})

describe('id and limit parsing', () => {
  it.each(['/api/agreements/abc', '/api/agreements/-1', '/api/agreements/1.5', '/api/agreements/12abc',
    '/api/payments/agreement/9007199254740993', '/api/oracle/batch/x', '/api/certificates/payment/-3',
    '/api/payments/history?limit=0', '/api/oracle/logs?limit=abc'])('%s answers 400', async (path) => {
    expect(await status(path, MANAGER)).toBe(400)
  })

  it.each([
    ['/api/payments/history?status=bogus', 'INVALID_STATUS'], ['/api/payments/history?status=completed&status=failed', 'INVALID_STATUS'],
    [`/api/payments/user-payments/${OWNER_ADDR}?status=COMPLETED`, 'INVALID_STATUS'], ['/api/payments/history?limit=-1', 'INVALID_LIMIT'],
    [`/api/payments/blockchain-records?userAddress=${OWNER_ADDR}&limit=x`, 'INVALID_LIMIT']
  ])('%s answers 400 with code %s and reads nothing', async (path, code) => {
    const res = await request(app).get(path).set('Authorization', `Bearer ${token(MANAGER)}`)
    expect(res.status).toBe(400)
    expect(res.body.data).toEqual({ code })
    expect(db.getPaymentHistory).not.toHaveBeenCalled()
    expect(db.getPaymentsByProducerAddress).not.toHaveBeenCalled()
  })

  it('passes a known status filter to the query', async () => {
    expect(await status('/api/payments/history?status=deferred', MANAGER)).toBe(200)
    expect(db.getPaymentHistory).toHaveBeenCalledWith({ limit: 50, status: 'deferred' })
  })

  it('clamps a huge limit instead of reading the whole table', async () => {
    expect(await status('/api/payments/history?limit=1000000000', MANAGER)).toBe(200)
    expect(db.getPaymentHistory).toHaveBeenCalledWith({ limit: 200, status: undefined })
  })
})

describe('the rule itself', () => {
  it('compares addresses case-insensitively and needs a viewer', () => {
    expect(canReadAgreement({ role: 'PRODUCER', address: OWNER_ADDR.toUpperCase() }, { producer_address: OWNER_ADDR })).toBe(true)
    expect(canReadAgreement({ role: 'PRODUCER' }, { producer_address: OWNER_ADDR })).toBe(false)
    expect(canReadAgreement(undefined, { producer_address: OWNER_ADDR })).toBe(false)
    expect(canReadAddress({ role: 'INVESTOR', address: OTHER_ADDR }, OTHER_ADDR.toUpperCase())).toBe(true)
    expect(canReadGlobal({ role: 'PRODUCER', address: OWNER_ADDR })).toBe(false)
  })
})

describe('guard: every read route is classified', () => {
  // Read routes covered elsewhere, with the reason
  const ELSEWHERE: Record<string, string> = {
    'agreements GET /': 'blockProducersFromAllAgreements (routeAccess.test.ts)',
    'agreements GET /:id/balance': 'agreementBalance.test.ts',
    'agreements GET /verify/:transactionHash': 'reads a public ledger transaction by hash',
    // Stricter than the shared rule (investors only for agreements they fund, verified address), answered as 404
    'certificates GET /payment/:id': 'certificateRead.test.ts and certificateAddressProof.test.ts',
    'certificates GET /mine': 'certificateRead.test.ts and certificateAddressProof.test.ts',
    // Manager or the verified producer (not the funder), answered as 404; manager only for the counter
    'certificates GET /:id/delivery': 'certificateDelivery.test.ts (delivery routes)',
    'certificates GET /:id/signatures': 'certificateDelivery.test.ts (delivery routes)'
  }
  const CLASSIFIED = new Set([
    'agreements GET /:id', 'agreements GET /:id/payments', 'agreements GET /producer/:address',
    'payments GET /agreement/:agreementId', 'payments GET /investments/:agreementId', 'payments GET /pending',
    'payments GET /history', 'payments GET /user-payments/:userAddress', 'payments GET /stats',
    'payments GET /user-investments/:userAddress', 'payments GET /blockchain-records',
    'oracle GET /producer/:producerAddress/status', 'oracle GET /contract/:agreementId/status',
    'oracle GET /contract/:agreementId/batches', 'oracle GET /batch/:batchId', 'oracle GET /batches/agreement/:agreementId',
    'oracle GET /batch/:batchId/audit-document', 'oracle GET /logs', 'oracle GET /stats'
  ])

  it('finds no GET route outside the access matrix', () => {
    const hedera: any = {}
    const routers: Record<string, any> = {
      agreements: agreementRoutes(hedera, db), payments: paymentRoutes(hedera, db, { audit: {} as any }),
      oracle: oracleRoutes(db, hedera, { scorePeriod: {} as any }),
      certificates: certificateRoutes(hedera, db, { service: {} as any })
    }
    const found: string[] = []
    for (const [name, router] of Object.entries(routers)) {
      for (const layer of router.stack) {
        if (layer.route?.methods?.get) found.push(`${name} GET ${layer.route.path}`)
      }
    }
    const unclassified = found.filter(r => !CLASSIFIED.has(r) && !(r in ELSEWHERE))
    expect(unclassified).toEqual([])
    // Every classified route still exists, so the matrix does not silently shrink
    expect([...CLASSIFIED].filter(r => !found.includes(r))).toEqual([])
  })
})
