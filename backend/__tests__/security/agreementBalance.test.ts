/**
 * On-chain balance of an agreement (D2). Read only, through the Mirror Node (free, no key);
 * the paid ContractCallQuery path of HederaService must never be used. Producers only see
 * their own agreement; amounts stay exact as decimal strings in tinybar.
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import { Interface } from 'ethers'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))
jest.mock('../../src/services/hedera', () => ({ HederaService: class {} }))

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

import agreementRoutes from '../../src/routes/agreements'

const PRODUCER_ADDR = '0x742d35cc6639c0532feb217f5e4b9af48bf9ba2a'
const MANAGER = { id: 3, email: 'manager@test.local', name: 'Manager', role: 'MANAGER', is_active: true }
const INVESTOR = { id: 2, email: 'investor@test.local', name: 'Investor', role: 'INVESTOR', is_active: true }
const OWNER = { id: 4, email: 'owner@test.local', name: 'Owner', role: 'PRODUCER', is_active: true, address: '0x742D35Cc6639C0532fEb217F5e4B9af48Bf9bA2A', address_verified_at: new Date(0) }
const OTHER = { id: 5, email: 'other@test.local', name: 'Other', role: 'PRODUCER', is_active: true, address: '0x1111111111111111111111111111111111111111', address_verified_at: new Date(0) }
const AUDITOR = { id: 6, email: 'auditor@test.local', name: 'Auditor', role: 'AUDITOR', is_active: true }
const NOADDR = { id: 7, email: 'noaddr@test.local', name: 'No address', role: 'PRODUCER', is_active: true }
// Holds the owner's address but never proved it with a wallet signature
const UNPROVEN = { id: 8, email: 'unproven@test.local', name: 'Unproven', role: 'PRODUCER', is_active: true, address: '0x742d35cc6639c0532feb217f5e4b9af48bf9ba2a', address_verified_at: null }
const USERS: Record<number, object> = { 2: INVESTOR, 3: MANAGER, 4: OWNER, 5: OTHER, 6: AUDITOR, 7: NOADDR, 8: UNPROVEN }
const sign = (u: { id: number; email: string; role: string }) => jwt.sign({ userId: u.id, email: u.email, role: u.role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})

let db: any
let reader: any
let hedera: any
let app: express.Application

function localAgreement(overrides: Record<string, unknown> = {}) {
  return { id: 17, producer_address: '0x742d35Cc6639C0532fEb217F5e4B9af48Bf9bA2A', blockchain_id: 0, is_active: true, ...overrides }
}

function onchain(overrides: Record<string, unknown> = {}) {
  return {
    producer: PRODUCER_ADDR, funder: '0x0000000000000000000000000000000000000000', periodAmount: '200000000',
    scoreThreshold: 70, mode: 'HYBRID', active: true,
    deposited: '600000000', released: '200000000', refunded: '0', committed: '0', periodCount: 12, periodsOpened: 3, ...overrides
  }
}

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  db = {
    getUserById: jest.fn(async (id: number) => USERS[id] ?? null),
    getAgreement: jest.fn(async () => localAgreement())
  }
  reader = { getAgreement: jest.fn(async () => onchain()) }
  hedera = { query: jest.fn(), getEscrowService: jest.fn(() => { throw new Error('paid path') }) }
  app = express()
  app.use(express.json())
  app.use('/api/agreements', agreementRoutes(hedera, db, undefined, reader))
})

afterEach(() => jest.restoreAllMocks())

const get = (path: string, user: { id: number; email: string; role: string } = INVESTOR) =>
  request(app).get(`/api/agreements/${path}`).set('Authorization', `Bearer ${sign(user)}`)

async function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const until = Date.now() + timeoutMs
  while (!cond()) {
    if (Date.now() > until) throw new Error('condition not reached in time')
    await new Promise((r) => setTimeout(r, 5))
  }
}

describe('GET /api/agreements/:id/balance', () => {
  it('returns the balance in tinybar for an investor, with on-chain id 0', async () => {
    const res = await get('17/balance')
    expect(res.status).toBe(200)
    expect(reader.getAgreement).toHaveBeenCalledWith(0)
    expect(res.body.data).toMatchObject({
      agreementId: 17, onchainId: 0, unit: 'tinybar', deposited: '600000000', released: '200000000',
      refunded: '0', committed: '0', free: '400000000', periodAmount: '200000000', scoreThreshold: 70,
      mode: 'HYBRID', active: true, source: 'mirror-node'
    })
  })

  it('returns how many periods the agreement may open and how many it has opened', async () => {
    const res = await get('17/balance')
    expect(res.body.data).toMatchObject({ periodCount: 12, periodsOpened: 3 })
  })

  it('names the on-chain funder, the only account the contract accepts deposits from', async () => {
    reader.getAgreement.mockResolvedValueOnce(onchain({ funder: '0x' + '22'.repeat(20) }))
    const res = await get('17/balance')
    expect(res.body.data.funder).toBe('0x' + '22'.repeat(20))
  })

  it('serves a manager', async () => {
    const res = await get('17/balance', MANAGER)
    expect(res.status).toBe(200)
  })

  it('serves the producer who owns the agreement, whatever the address casing', async () => {
    const res = await get('17/balance', OWNER)
    expect(res.status).toBe(200)
  })

  it('refuses another producer without reading the chain', async () => {
    const res = await get('17/balance', OTHER)
    expect(res.status).toBe(403)
    expect(reader.getAgreement).not.toHaveBeenCalled()
  })

  it('refuses a producer whose matching address was never proven', async () => {
    const res = await get('17/balance', UNPROVEN)
    expect([403, 404]).toContain(res.status)
    expect(reader.getAgreement).not.toHaveBeenCalled()
  })

  it('refuses any other role and a producer without an address', async () => {
    expect((await get('17/balance', AUDITOR)).status).toBe(403)
    expect((await get('17/balance', NOADDR)).status).toBe(403)
    expect(reader.getAgreement).not.toHaveBeenCalled()
  })

  it('shares one Mirror Node read between concurrent requests', async () => {
    let release!: (v: unknown) => void
    reader.getAgreement.mockImplementationOnce(() => new Promise((r) => { release = r }))
    const both = Promise.all([get('17/balance'), get('17/balance', MANAGER)])
    // Wait on the condition, not on a fixed delay: both requests past the database and the one read in flight.
    await waitFor(() => db.getAgreement.mock.calls.length >= 2 && reader.getAgreement.mock.calls.length >= 1)
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
    release(onchain())
    const [a, b] = await both
    expect([a.status, b.status]).toEqual([200, 200])
    expect(reader.getAgreement).toHaveBeenCalledTimes(1)
  })

  it('answers 409 for an agreement that is not linked on-chain', async () => {
    db.getAgreement.mockResolvedValueOnce(localAgreement({ blockchain_id: null }))
    const res = await get('17/balance')
    expect(res.status).toBe(409)
    expect(reader.getAgreement).not.toHaveBeenCalled()
  })

  it('answers 404 for a missing or inactive agreement', async () => {
    db.getAgreement.mockResolvedValueOnce(null)
    expect((await get('17/balance')).status).toBe(404)
    db.getAgreement.mockResolvedValueOnce(localAgreement({ is_active: false }))
    expect((await get('17/balance')).status).toBe(404)
  })

  it.each(['-1', 'abc', '1.5', '9007199254740993'])('rejects id %s with 400', async (id) => {
    const res = await get(`${id}/balance`)
    expect(res.status).toBe(400)
    expect(db.getAgreement).not.toHaveBeenCalled()
  })

  it('answers 502 without leaking internal details when the Mirror Node fails', async () => {
    reader.getAgreement.mockRejectedValueOnce(new Error('connect ECONNREFUSED https://testnet.mirrornode.hedera.com secret-detail'))
    const res = await get('17/balance')
    expect(res.status).toBe(502)
    expect(res.body).toEqual({ success: false, error: 'Could not read the on-chain balance', requestId: expect.any(String) })
    expect(JSON.stringify(res.body)).not.toMatch(/mirrornode|ECONNREFUSED|secret-detail/)
  })

  it('answers 502 without details when the contract returns an unknown enum', async () => {
    const { EscrowError } = require('../../src/services/escrow')
    reader.getAgreement.mockRejectedValueOnce(new EscrowError('INVALID_STATE', 'Unknown governance mode 7 returned by the escrow contract'))
    const res = await get('17/balance')
    expect(res.status).toBe(502)
    expect(JSON.stringify(res.body)).not.toContain('governance mode')
  })

  it('computes the free balance exactly beyond 2^53', async () => {
    reader.getAgreement.mockResolvedValueOnce(onchain({
      deposited: '123456789012345678901234567890', released: '23456789012345678901234567890',
      refunded: '1', committed: '9007199254740993'
    }))
    const res = await get('17/balance')
    expect(res.body.data.free).toBe((123456789012345678901234567890n - 23456789012345678901234567890n - 1n - 9007199254740993n).toString())
  })

  it('serves a repeated read from the short cache', async () => {
    await get('17/balance')
    await get('17/balance', MANAGER)
    expect(reader.getAgreement).toHaveBeenCalledTimes(1)
  })
})

describe('default balance reader', () => {
  const ESCROW = '0x0000000000000000000000000000000000aa8f45'
  const iface = new Interface(['function getAgreement(uint256 agreementId) view returns (tuple(address producer, address funder, uint256 periodAmount, uint8 scoreThreshold, uint8 mode, bool active, uint256 deposited, uint256 released, uint256 refunded, uint256 committed, uint32 periodCount, uint32 periodsOpened))'])
  const saved = { ...process.env }

  afterEach(() => { process.env = { ...saved } })

  it('reads through the Mirror Node and never touches the paid HederaService path', async () => {
    process.env.ESCROW_CONTRACT_ADDRESS = ESCROW
    process.env.HEDERA_NETWORK = 'testnet'
    delete process.env.MIRROR_NODE_URL
    const result = iface.encodeFunctionResult('getAgreement', [[PRODUCER_ADDR, '0x0000000000000000000000000000000000000000', 200000000n, 70, 1, true, 600000000n, 200000000n, 0n, 0n, 12, 3]])
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ result }), { status: 200 }))

    const plain = express()
    plain.use(express.json())
    plain.use('/api/agreements', agreementRoutes(hedera, db))
    const res = await request(plain).get('/api/agreements/17/balance').set('Authorization', `Bearer ${sign(INVESTOR)}`)

    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ deposited: '600000000', released: '200000000', free: '400000000', mode: 'HYBRID' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://testnet.mirrornode.hedera.com/api/v1/contracts/call')
    expect(JSON.parse(String(init.body))).toMatchObject({ to: ESCROW, block: 'latest' })
    expect(hedera.query).not.toHaveBeenCalled()
    expect(hedera.getEscrowService).not.toHaveBeenCalled()
  })
})
