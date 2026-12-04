/**
 * Certificate reads: only the producer of the payment, the funder of its agreement or a manager
 * read a certificate; anyone else gets the same 404 as a missing payment. The metadata served is
 * the stored HIP-412 JSON, checked against its recorded SHA-256. Errors never leak internals.
 *
 * A party (producer or investor) reads only through an address proven by a wallet signature:
 * req.user.addressVerified, which the auth middleware of fix/backend-access-hardening sets from
 * users.address_verified_at. The base auth middleware here does not set it, so this suite wraps it
 * to attach the flag the same way; certificateAddressProof.test.ts runs the real middleware.
 */
import crypto from 'crypto'
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))
jest.mock('../../src/services/hedera', () => ({ HederaService: class {} }))
jest.mock('../../src/middleware/auth', () => {
  const actual = jest.requireActual('../../src/middleware/auth')
  class WithProof extends actual.AuthMiddleware {
    constructor(db: any) {
      super(db)
      const base = this.authenticate
      this.authenticate = (req: any, res: any, next: any) => base(req, res, async () => {
        const user = await db.getUserById(req.user.id)
        req.user.addressVerified = Boolean(user?.address && user?.address_verified_at)
        next()
      })
    }
  }
  return { ...actual, AuthMiddleware: WithProof }
})

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

import certificateRoutes, { canReadCertificate, certificateView } from '../../src/routes/certificates'

const PRODUCER_ADDR = '0x742D35Cc6639C0532fEb217F5e4B9af48Bf9bA2A'
const FUNDER_ADDR = '0x2222222222222222222222222222222222222222'
const PROVEN = new Date('2026-10-01T00:00:00Z')
const MANAGER = { id: 3, email: 'manager@test.local', name: 'Manager', role: 'MANAGER', is_active: true }
const OWNER = { id: 4, email: 'owner@test.local', name: 'Owner', role: 'PRODUCER', is_active: true, address: PRODUCER_ADDR.toLowerCase(), address_verified_at: PROVEN }
const OTHER = { id: 5, email: 'other@test.local', name: 'Other', role: 'PRODUCER', is_active: true, address: '0x1111111111111111111111111111111111111111', address_verified_at: PROVEN }
const FUNDER = { id: 6, email: 'funder@test.local', name: 'Funder', role: 'INVESTOR', is_active: true, address: FUNDER_ADDR, address_verified_at: PROVEN }
const INVESTOR = { id: 7, email: 'investor@test.local', name: 'Investor', role: 'INVESTOR', is_active: true, address: '0x3333333333333333333333333333333333333333', address_verified_at: PROVEN }
const NOADDR = { id: 8, email: 'noaddr@test.local', name: 'No address', role: 'PRODUCER', is_active: true }
// Funder address held by a producer account: the role must match too
const FUNDER_AS_PRODUCER = { id: 9, email: 'fp@test.local', name: 'FP', role: 'PRODUCER', is_active: true, address: FUNDER_ADDR, address_verified_at: PROVEN }
const AUDITOR = { id: 10, email: 'auditor@test.local', name: 'Auditor', role: 'AUDITOR', is_active: true, address: PRODUCER_ADDR, address_verified_at: PROVEN }
// The producer and funder addresses typed in without a signature: never trusted
const TYPED_PRODUCER = { id: 11, email: 'typed@test.local', name: 'Typed', role: 'PRODUCER', is_active: true, address: PRODUCER_ADDR }
const TYPED_FUNDER = { id: 12, email: 'typedf@test.local', name: 'TypedF', role: 'INVESTOR', is_active: true, address: FUNDER_ADDR }
const USERS: Record<number, object> = { 3: MANAGER, 4: OWNER, 5: OTHER, 6: FUNDER, 7: INVESTOR, 8: NOADDR, 9: FUNDER_AS_PRODUCER, 10: AUDITOR, 11: TYPED_PRODUCER, 12: TYPED_FUNDER }
const sign = (u: { id: number; email: string; role: string }) => jwt.sign({ userId: u.id, email: u.email, role: u.role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})

const METADATA = {
  attributes: [{ trait_type: 'period', value: 2 }], creator: 'W.A.T.A.', format: 'HIP412@2.0.0',
  image: 'ipfs://bafyimage', name: 'W.A.T.A. PSA certificate - agreement 17, period 2', type: 'image/png',
  properties: { agreementId: 17, amountTinybar: '200000000', periodId: 2, producerAddress: PRODUCER_ADDR, score: 0.82 }
}
const JSON_TEXT = JSON.stringify(METADATA)

const agreement = (o: Record<string, unknown> = {}) => ({
  id: 17, producer_address: PRODUCER_ADDR, investor_address: FUNDER_ADDR, station_code: '00RJ24MC0010', score_threshold: 70, ...o
})
const payment = (o: Record<string, unknown> = {}) => ({ id: 41, agreement_id: 17, batch_id: 9, amount: '200000000', status: 'completed', ...o })
const batch = { id: 9, period_start: new Date('2026-03-01T00:00:00Z'), period_end: new Date('2026-04-01T00:00:00Z') }
const certificate = (o: Record<string, unknown> = {}) => ({
  id: 5, payment_id: 41, status: 'minted', metadata_json: JSON_TEXT,
  metadata_sha256: crypto.createHash('sha256').update(JSON_TEXT).digest('hex'),
  metadata_cid: 'bafymeta', metadata_uri: 'ipfs://bafymeta', token_id: '0.0.5000', schedule_id: '0.0.6000',
  scheduled_transaction_id: '0.0.2@1.2', serial_number: 12, mint_transaction_hash: 'ab'.repeat(48),
  created_at: new Date('2026-04-02T10:00:00Z'), minted_at: new Date('2026-04-02T11:00:00Z'), ...o
})

let db: any
let app: express.Application

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  db = {
    getUserById: jest.fn(async (id: number) => USERS[id] ?? null),
    getPayment: jest.fn(async (id: number) => (id === 41 ? payment() : null)),
    getAgreement: jest.fn(async () => agreement()),
    getBatch: jest.fn(async () => batch),
    getCertificateByPayment: jest.fn(async () => certificate()),
    listAgreementParties: jest.fn(async () => []),
    listCertificatesWithPayment: jest.fn(async () => [])
  }
  app = express()
  app.use(express.json())
  app.use('/api/certificates', certificateRoutes({} as any, db, { service: { prepare: jest.fn(), confirm: jest.fn() } as any }))
})

afterEach(() => jest.restoreAllMocks())

const get = (path: string, user: { id: number; email: string; role: string }) =>
  request(app).get(`/api/certificates/${path}`).set('Authorization', `Bearer ${sign(user)}`)

describe('GET /api/certificates/payment/:id', () => {
  it('requires a session', async () => {
    expect((await request(app).get('/api/certificates/payment/41')).status).toBe(401)
    expect(db.getPayment).not.toHaveBeenCalled()
  })

  it.each([['manager', MANAGER], ['producer of the payment', OWNER], ['funder of the agreement', FUNDER]])('serves the %s', async (_, user) => {
    const res = await get('payment/41', user)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({
      id: 5, paymentId: 41, agreementId: 17, status: 'minted', metadata: METADATA,
      metadataSha256: certificate().metadata_sha256, metadataUri: 'ipfs://bafymeta', tokenId: '0.0.5000', serialNumber: 12,
      scheduleId: '0.0.6000', mintTransactionHash: 'ab'.repeat(48),
      createdAt: '2026-04-02T10:00:00.000Z', mintedAt: '2026-04-02T11:00:00.000Z', scheduleExpiresAt: null, deliveredAt: null,
      stationCode: '00RJ24MC0010', scoreThreshold: 70, periodStart: '2026-03-01T00:00:00.000Z', periodEnd: '2026-04-01T00:00:00.000Z'
    })
  })

  it.each([
    ['another producer', OTHER], ['an investor who is not the funder', INVESTOR],
    ['a producer holding the funder address', FUNDER_AS_PRODUCER], ['another role holding the producer address', AUDITOR]
  ])('answers %s with the same 404 as a missing payment, without reading the certificate', async (_, user) => {
    const denied = await get('payment/41', user)
    const missing = await get('payment/999', user)
    expect(denied.status).toBe(404)
    expect(denied.body).toEqual(missing.body)
    expect(denied.body).toEqual({ success: false, error: 'Payment not found', data: { code: 'NOT_FOUND' } })
    expect(db.getCertificateByPayment).not.toHaveBeenCalled()
  })

  it.each([
    ['the producer address typed in without a signature', TYPED_PRODUCER], ['the funder address typed in without a signature', TYPED_FUNDER],
    ['a producer without an address', NOADDR]
  ])('refuses %s before any lookup, the same way for any payment', async (_, user) => {
    const existing = await get('payment/41', user)
    const missing = await get('payment/999', user)
    expect(existing.status).toBe(403)
    expect(existing.body).toEqual(missing.body)
    expect(existing.body.data).toEqual({ code: 'ADDRESS_NOT_VERIFIED' })
    expect(db.getPayment).not.toHaveBeenCalled()
    expect(db.getCertificateByPayment).not.toHaveBeenCalled()
  })

  it('denies an investor when the agreement has no funder address', async () => {
    db.getAgreement.mockResolvedValue(agreement({ investor_address: null }))
    expect((await get('payment/41', FUNDER)).status).toBe(404)
  })

  it('tells an allowed reader that the payment has no certificate yet', async () => {
    db.getCertificateByPayment.mockResolvedValue(null)
    const res = await get('payment/41', OWNER)
    expect(res.status).toBe(404)
    expect(res.body.data.code).toBe('NOT_ISSUED')
  })

  it('serves an unminted certificate with null ledger fields and no batch', async () => {
    db.getPayment.mockResolvedValue(payment({ batch_id: null }))
    db.getCertificateByPayment.mockResolvedValue(certificate({ status: 'prepared', metadata_uri: null, token_id: null, serial_number: null, schedule_id: null, mint_transaction_hash: null, minted_at: null }))
    const res = await get('payment/41', MANAGER)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ status: 'prepared', tokenId: null, serialNumber: null, metadataUri: null, mintedAt: null, periodStart: null })
    expect(db.getBatch).not.toHaveBeenCalled()
  })

  it('refuses metadata that no longer matches its recorded SHA-256', async () => {
    db.getCertificateByPayment.mockResolvedValue(certificate({ metadata_json: JSON_TEXT.replace('200000000', '900000000') }))
    const res = await get('payment/41', MANAGER)
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ success: false, error: 'Certificate record failed its integrity check', requestId: expect.any(String), data: { code: 'INTEGRITY_FAILED' } })
    expect(console.error).toHaveBeenCalled()
  })

  it.each(['abc', '-1', '1.5', '12abc', '9007199254740993'])('rejects the id %s', async (id) => {
    expect((await get(`payment/${id}`, MANAGER)).status).toBe(400)
    expect(db.getPayment).not.toHaveBeenCalled()
  })

  it('does not leak database errors', async () => {
    db.getPayment.mockRejectedValue(new Error('SQLITE_BUSY: /srv/secret/path.db'))
    const res = await get('payment/41', MANAGER)
    expect(res.status).toBe(500)
    expect(JSON.stringify(res.body)).not.toContain('SQLITE')
  })
})

describe('GET /api/certificates/mine', () => {
  const row = (id: number, ag: Record<string, unknown>, o: Record<string, unknown> = {}) => ({
    ...certificate({ id, payment_id: id, ...o }),
    payment: { ...payment({ id, agreement_id: (ag.id as number) ?? 17 }), agreement: agreement(ag), batch }
  })
  const PARTIES = [
    { id: 17, producer_address: PRODUCER_ADDR, investor_address: FUNDER_ADDR },
    { id: 18, producer_address: OTHER.address, investor_address: INVESTOR.address },
    { id: 19, producer_address: PRODUCER_ADDR.toUpperCase().replace('0X', '0x'), investor_address: null }
  ]
  const ROWS = [
    row(3, { id: 19, producer_address: PARTIES[2].producer_address, investor_address: null }),
    row(2, { id: 18, producer_address: OTHER.address, investor_address: INVESTOR.address }),
    row(1, { id: 17 })
  ]
  // In-memory stand-in for the database query: same where, order and take as Prisma
  const query = jest.fn(async (input: { agreementIds: number[] | null; beforeId?: number; take: number }) => ROWS
    .filter(r => input.agreementIds == null || input.agreementIds.includes(r.payment.agreement_id))
    .filter(r => input.beforeId == null || r.id < input.beforeId)
    .slice(0, input.take))
  const ids = (res: request.Response) => res.body.data.certificates.map((c: { id: number }) => c.id)

  beforeEach(() => {
    db.listAgreementParties.mockResolvedValue(PARTIES)
    db.listCertificatesWithPayment.mockImplementation(query)
  })

  it.each([
    ['manager', MANAGER, [3, 2, 1]], ['producer', OWNER, [3, 1]], ['other producer', OTHER, [2]],
    ['funder', FUNDER, [1]], ['investor', INVESTOR, [2]], ['auditor', AUDITOR, []]
  ])('lists for the %s only what they may read', async (_, user, expected) => {
    const res = await get('mine', user)
    expect(res.status).toBe(200)
    expect(ids(res)).toEqual(expected)
    expect(res.body.data.unreadable).toEqual([])
    expect(res.body.data.nextBefore).toBeNull()
  })

  it('filters in the database query by the agreements of the reader, not after loading every row', async () => {
    await get('mine', OWNER)
    expect(db.listCertificatesWithPayment).toHaveBeenCalledWith({ agreementIds: [17, 19], beforeId: undefined, take: 51 })
    await get('mine', MANAGER)
    expect(db.listCertificatesWithPayment).toHaveBeenLastCalledWith({ agreementIds: null, beforeId: undefined, take: 51 })
  })

  it('does not query certificates for a reader with no agreements', async () => {
    db.listAgreementParties.mockResolvedValue([PARTIES[1]])
    const res = await get('mine', OWNER)
    expect(res.body.data).toEqual({ certificates: [], unreadable: [], nextBefore: null })
    expect(db.listCertificatesWithPayment).not.toHaveBeenCalled()
  })

  it('never serves a row the reader may not read, even if the query returned it', async () => {
    db.listCertificatesWithPayment.mockResolvedValue(ROWS)
    const res = await get('mine', FUNDER)
    expect(ids(res)).toEqual([1])
  })

  it.each([['typed producer address', TYPED_PRODUCER], ['typed funder address', TYPED_FUNDER], ['no address', NOADDR]])(
    'refuses a party with a %s before reading anything', async (_, user) => {
      const res = await get('mine', user)
      expect(res.status).toBe(403)
      expect(res.body.data).toEqual({ code: 'ADDRESS_NOT_VERIFIED' })
      expect(db.listAgreementParties).not.toHaveBeenCalled()
      expect(db.listCertificatesWithPayment).not.toHaveBeenCalled()
    })

  it('pages with limit and before', async () => {
    const first = await get('mine?limit=2', MANAGER)
    expect(ids(first)).toEqual([3, 2])
    expect(first.body.data.nextBefore).toBe(2)
    const second = await get('mine?limit=2&before=2', MANAGER)
    expect(ids(second)).toEqual([1])
    expect(second.body.data.nextBefore).toBeNull()
  })

  it.each(['limit=0', 'limit=101', 'limit=abc', 'before=-1', 'before=12abc', 'limit=1&limit=2'])('rejects %s', async (q) => {
    expect((await get(`mine?${q}`, MANAGER)).status).toBe(400)
    expect(db.listCertificatesWithPayment).not.toHaveBeenCalled()
  })

  it.each([
    ['altered metadata', { metadata_sha256: '0'.repeat(64) }], ['no stored metadata', { metadata_json: null }],
    ['an invalid date', { created_at: 'not a date' }]
  ])('reports a row with %s by id and still serves the others', async (_, broken) => {
    db.listCertificatesWithPayment.mockResolvedValue([row(4, {}, broken), ROWS[2]])
    const res = await get('mine', MANAGER)
    expect(res.status).toBe(200)
    expect(ids(res)).toEqual([1])
    expect(res.body.data.unreadable).toEqual([{ id: 4, paymentId: 4, agreementId: 17 }])
    expect(console.error).toHaveBeenCalled()
  })

  it('fails the page without details when the database fails', async () => {
    db.listCertificatesWithPayment.mockRejectedValue(new Error('SQLITE_CORRUPT: /srv/secret/path.db'))
    const res = await get('mine', MANAGER)
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ success: false, error: 'Failed to list certificates', requestId: expect.any(String) })
  })
})

describe('canReadCertificate', () => {
  it('rejects malformed stored addresses even when they are equal', () => {
    expect(canReadCertificate({ role: 'PRODUCER', address: 'abc', addressVerified: true }, { producer_address: 'abc' })).toBe(false)
    expect(canReadCertificate(undefined, { producer_address: PRODUCER_ADDR })).toBe(false)
  })

  it('matches a party only through a proven address', () => {
    expect(canReadCertificate({ role: 'PRODUCER', address: PRODUCER_ADDR }, { producer_address: PRODUCER_ADDR })).toBe(false)
    expect(canReadCertificate({ role: 'PRODUCER', address: PRODUCER_ADDR, addressVerified: false }, { producer_address: PRODUCER_ADDR })).toBe(false)
    expect(canReadCertificate({ role: 'PRODUCER', address: PRODUCER_ADDR, addressVerified: true }, { producer_address: PRODUCER_ADDR })).toBe(true)
  })
})

describe('certificateView', () => {
  it('refuses unparseable stored metadata even when its hash matches', () => {
    const bad = '{not json'
    const sha = crypto.createHash('sha256').update(bad).digest('hex')
    expect(() => certificateView(certificate({ metadata_json: bad, metadata_sha256: sha }), payment(), agreement(), batch)).toThrow('not JSON')
  })
})
