/**
 * Linking reads the on-chain agreement through the Mirror Node by default (free, no key),
 * never through HederaService (ContractCallQuery, paid). Every link reads fresh state, and an
 * agreement the Mirror Node does not show yet is never linked.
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

const MANAGER = { id: 3, email: 'manager@test.local', name: 'Manager', role: 'MANAGER', is_active: true }
const token = jwt.sign({ userId: MANAGER.id, email: MANAGER.email, role: MANAGER.role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})
const ESCROW = '0x0000000000000000000000000000000000aa8f45'
const PRODUCER = '0x742d35cc6639c0532feb217f5e4b9af48bf9ba2a'
const AMOUNT = '200000000'
// The admin fixes the funder when creating the agreement; the link must match it
const FUNDER = '0x5aeda56215b167893e80b4fe645ba6d5bab767de'
const iface = new Interface(['function getAgreement(uint256 agreementId) view returns (tuple(address producer, address funder, uint256 periodAmount, uint8 scoreThreshold, uint8 mode, bool active, uint256 deposited, uint256 released, uint256 refunded, uint256 committed, uint32 periodCount, uint32 periodsOpened))'])
const encoded = (funder: string) => iface.encodeFunctionResult('getAgreement', [[PRODUCER, funder, BigInt(AMOUNT), 70, 0, true, 0n, 0n, 0n, 0n, 12, 0]])
const ENCODED = encoded(FUNDER)
const saved = { ...process.env }

let db: any
let hedera: any
let fetchMock: jest.SpyInstance
let app: express.Application

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  process.env.ESCROW_CONTRACT_ADDRESS = ESCROW
  process.env.HEDERA_NETWORK = 'testnet'
  delete process.env.MIRROR_NODE_URL
  db = {
    getUserById: jest.fn(async () => MANAGER),
    getAgreement: jest.fn(async () => ({
      id: 17, producer_address: PRODUCER, investor_address: FUNDER, period_amount: AMOUNT, score_threshold: 70, governance_mode: 'AUTO', blockchain_id: null
    })),
    linkAgreementOnchain: jest.fn(async () => true)
  }
  hedera = { query: jest.fn(), getEscrowService: jest.fn(() => { throw new Error('paid path') }) }
  fetchMock = jest.spyOn(globalThis, 'fetch')
  app = express()
  app.use(express.json())
  app.use('/api/agreements', agreementRoutes(hedera, db))
})

afterEach(() => {
  process.env = { ...saved }
  jest.restoreAllMocks()
})

const link = () => request(app).post('/api/agreements/17/link-onchain').set('Authorization', `Bearer ${token}`).send({ onchainAgreementId: 0 })

describe('POST /api/agreements/:id/link-onchain, default reader', () => {
  it('reads through the Mirror Node and never touches the paid HederaService path', async () => {
    fetchMock.mockResolvedValue(json({ result: ENCODED }))
    const res = await link()
    expect(res.status).toBe(200)
    expect(db.linkAgreementOnchain).toHaveBeenCalledWith(17, 0, null)
    expect(fetchMock.mock.calls[0][0]).toBe('https://testnet.mirrornode.hedera.com/api/v1/contracts/call')
    expect(hedera.query).not.toHaveBeenCalled()
    expect(hedera.getEscrowService).not.toHaveBeenCalled()
  })

  it('reads fresh state on every link attempt (no cache)', async () => {
    fetchMock.mockResolvedValue(json({ result: ENCODED }))
    db.linkAgreementOnchain.mockResolvedValueOnce(false)
    await link()
    await link()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not link an agreement the Mirror Node does not show yet, and says to retry', async () => {
    fetchMock.mockResolvedValue(json({ _status: { messages: [{ message: 'CONTRACT_REVERT_EXECUTED', detail: '', data: '0x9cc59cb9' }] } }, 400))
    const res = await link()
    expect(res.status).toBe(409)
    expect(res.headers['retry-after']).toBe('5')
    expect(res.body.data).toEqual({ code: 'NOT_VISIBLE_YET', retryAfterSeconds: 5 })
    expect(res.body.error).toMatch(/not visible on the Mirror Node yet/)
    expect(db.linkAgreementOnchain).not.toHaveBeenCalled()
  })

  it('does not link when the Mirror Node fails, and leaks no internal detail', async () => {
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED internal-host'))
    const res = await link()
    expect(res.status).toBe(502)
    expect(res.body).toEqual({ success: false, error: 'Could not read the on-chain agreement', requestId: expect.any(String), data: { code: 'LEDGER_UNAVAILABLE' } })
    expect(db.linkAgreementOnchain).not.toHaveBeenCalled()
  })

  it('does not link when the on-chain funder read from the Mirror Node is not the expected one', async () => {
    fetchMock.mockResolvedValue(json({ result: encoded('0x0000000000000000000000000000000000000bad') }))
    const res = await link()
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/funder/)
    expect(db.linkAgreementOnchain).not.toHaveBeenCalled()
  })

  it('does not link when the on-chain funder read from the Mirror Node is not the expected one', async () => {
    fetchMock.mockResolvedValue(json({ result: encoded('0x0000000000000000000000000000000000000bad') }))
    const res = await link()
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/funder/)
    expect(db.linkAgreementOnchain).not.toHaveBeenCalled()
  })

  it('treats any other revert as a read failure, not as "not visible yet"', async () => {
    fetchMock.mockResolvedValue(json({ _status: { messages: [{ message: 'CONTRACT_REVERT_EXECUTED', detail: '', data: '0x12345678' }] } }, 400))
    const res = await link()
    expect(res.status).toBe(502)
    expect(db.linkAgreementOnchain).not.toHaveBeenCalled()
  })
})
