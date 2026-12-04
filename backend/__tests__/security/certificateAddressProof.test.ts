/**
 * End to end through the real auth middleware. Two layers: PUT /api/auth/update-address refuses a
 * party address typed in without a signed challenge, and an address that sits in the database
 * without proof (a legacy row) never grants a certificate read either: ADDRESS_NOT_VERIFIED.
 */
import crypto from 'crypto'
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

const VICTIM_PRODUCER = '0x742d35cc6639c0532feb217f5e4b9af48bf9ba2a'
const VICTIM_FUNDER = '0x2222222222222222222222222222222222222222'
const JSON_TEXT = JSON.stringify({ name: 'cert', image: 'ipfs://bafyimage', type: 'image/png', properties: { amountTinybar: '200000000' } })

// One in-memory store shared by the auth routes (which build their own PrismaDatabase) and the
// certificate routes
const users: Record<number, any> = {
  20: { id: 20, email: 'attacker-p@test.local', name: 'P', role: 'PRODUCER', is_active: true, address: null },
  21: { id: 21, email: 'attacker-i@test.local', name: 'I', role: 'INVESTOR', is_active: true, address: null }
}
const store = {
  initialize: async () => undefined,
  getUserById: async (id: number) => users[id] ?? null,
  getUserByEmail: async (email: string) => Object.values(users).find(u => u.email === email) ?? null,
  updateUserAddress: async (id: number, address: string) => { users[id].address = address },
  getPayment: async (id: number) => (id === 41 ? { id: 41, agreement_id: 17, batch_id: null } : null),
  getAgreement: async () => ({ id: 17, producer_address: VICTIM_PRODUCER, investor_address: VICTIM_FUNDER }),
  getBatch: async () => null,
  getCertificateByPayment: async () => ({
    id: 5, payment_id: 41, status: 'minted', metadata_json: JSON_TEXT,
    metadata_sha256: crypto.createHash('sha256').update(JSON_TEXT).digest('hex')
  }),
  listAgreementParties: async () => [{ id: 17, producer_address: VICTIM_PRODUCER, investor_address: VICTIM_FUNDER }],
  listCertificatesWithPayment: jest.fn(async () => [])
}

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class { constructor() { return store } } }))
jest.mock('../../src/services/hedera', () => ({ HederaService: class {} }))

import authRoutes from '../../src/routes/auth'
import certificateRoutes from '../../src/routes/certificates'

const sign = (u: { id: number; email: string; role: string }) => jwt.sign({ userId: u.id, email: u.email, role: u.role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})

const app = express()
app.use(express.json())
app.use('/api/auth', authRoutes)
app.use('/api/certificates', certificateRoutes({} as any, store as any, { service: { prepare: jest.fn(), confirm: jest.fn() } as any }))

beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => { jest.restoreAllMocks(); users[20].address = null; users[21].address = null })

it.each([
  ['producer', 20, VICTIM_PRODUCER],
  ['investor', 21, VICTIM_FUNDER]
])('a %s who types in a party address without a signature reads no certificate', async (_, id, address) => {
  const auth = `Bearer ${sign(users[id])}`
  const linked = await request(app).put('/api/auth/update-address').set('Authorization', auth).send({ address })
  // Without nonce and signature the address is refused and nothing is stored
  expect(linked.status).toBe(400)
  expect(users[id].address).toBeNull()

  // A legacy row that holds the address without proof must not open anything either
  users[id].address = address
  users[id].address_verified_at = null

  const one = await request(app).get('/api/certificates/payment/41').set('Authorization', auth)
  expect(one.status).toBe(403)
  expect(one.body.data).toEqual({ code: 'ADDRESS_NOT_VERIFIED' })
  expect(JSON.stringify(one.body)).not.toContain('ipfs://')

  const mine = await request(app).get('/api/certificates/mine').set('Authorization', auth)
  expect(mine.status).toBe(403)
  expect(store.listCertificatesWithPayment).not.toHaveBeenCalled()
})
