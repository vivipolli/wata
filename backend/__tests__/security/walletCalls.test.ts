/**
 * Wallet-signed escrow calls (F2c). The server never signs approve, reject or deposit: it prepares
 * the call after checking the on-chain state, the wallet signs and sends it, and a deposit is
 * recorded only after the ledger record proves it came from the investor's own address.
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))
jest.mock('../../src/services/hedera', () => ({ HederaService: class {} }))

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

import paymentRoutes from '../../src/routes/payments'
import { EscrowError } from '../../src/services/escrow'

const INVESTOR_ADDRESS = '0x' + '22'.repeat(20)
const USERS: Record<number, any> = {
  2: { id: 2, email: 'investor@test.local', name: 'Investor', role: 'INVESTOR', is_active: true, address: INVESTOR_ADDRESS, address_verified_at: new Date(0) },
  3: { id: 3, email: 'manager@test.local', name: 'Manager', role: 'MANAGER', is_active: true },
  5: { id: 5, email: 'nokey@test.local', name: 'No address', role: 'INVESTOR', is_active: true, address: '0.0.5555', address_verified_at: new Date(0) }
}
const sign = (id: number) => jwt.sign({ userId: id, email: USERS[id].email, role: USERS[id].role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})

const ESCROW = '0x00000000000000000000000000000000000004d2'
const TX_ID = '0.0.1002@1700000000.000000001'
const TX_HASH = '0x' + 'cd'.repeat(48)
const NOW = Math.floor(Date.now() / 1000)

let db: any
let escrow: any
let app: express.Application

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  db = {
    getUserById: jest.fn(async (id: number) => USERS[id] ?? null),
    getAgreement: jest.fn(async () => ({ id: 1, blockchain_id: 0, is_active: true })),
    getBatchesByAgreement: jest.fn(async () => [{ id: 9, audit_hash: 'ab'.repeat(32), period_id: 9 }]),
    createInvestment: jest.fn(async () => 31)
  }
  escrow = {
    contractAddress: ESCROW,
    encodeCall: jest.fn((name: string, a: number, p?: number) => `0xcall-${name}-${a}${p === undefined ? '' : '-' + p}`),
    getPeriod: jest.fn(async () => ({ state: 'PendingApproval', auditHash: 'ab'.repeat(32), score: 80, scoreVersion: 1, approvalDeadline: NOW + 3600 })),
    getAgreement: jest.fn(async () => ({ funder: INVESTOR_ADDRESS, active: true })),
    findDeposit: jest.fn(async () => ({ status: 'deposited', funder: INVESTOR_ADDRESS, amount: '1000000000', transactionId: TX_ID, transactionHash: TX_HASH }))
  }
  app = express()
  app.use(express.json())
  app.use('/api/payments', paymentRoutes({} as any, db, { escrow }))
})

afterEach(() => jest.restoreAllMocks())

const post = (path: string, user: number, body: object) =>
  request(app).post(path).set('Authorization', `Bearer ${sign(user)}`).send(body)

describe('POST /api/payments/deposit-call/:agreementId', () => {
  it('prepares the deposit call with the exact payable amount', async () => {
    const res = await post('/api/payments/deposit-call/1', 2, { amountTinybar: '1000000000' })

    expect(res.status).toBe(200)
    expect(escrow.getAgreement).toHaveBeenCalledWith(0)
    expect(res.body.data).toEqual({
      contract: ESCROW, function: 'deposit', args: { agreementId: 0 }, payableTinybar: '1000000000',
      callData: '0xcall-deposit-0', signer: INVESTOR_ADDRESS
    })
  })

  it('refuses an investor who is not the funder set on-chain (the contract would revert)', async () => {
    escrow.getAgreement.mockResolvedValueOnce({ funder: '0x' + '99'.repeat(20), active: true })
    expect((await post('/api/payments/deposit-call/1', 2, { amountTinybar: '1' })).status).toBe(403)
  })

  it('never offers a deposit to anyone when the on-chain funder is unset', async () => {
    escrow.getAgreement.mockResolvedValueOnce({ funder: '0x0000000000000000000000000000000000000000', active: true })
    expect((await post('/api/payments/deposit-call/1', 2, { amountTinybar: '1' })).status).toBe(403)
  })

  it('allows further deposits by the same funder', async () => {
    escrow.getAgreement.mockResolvedValueOnce({ funder: INVESTOR_ADDRESS.toUpperCase().replace('0X', '0x'), active: true })
    expect((await post('/api/payments/deposit-call/1', 2, { amountTinybar: '1' })).status).toBe(200)
  })

  it.each([
    ['zero', { amountTinybar: '0' }],
    ['a JSON number', { amountTinybar: 1000 }],
    ['decimals', { amountTinybar: '1.5' }]
  ])('rejects an amount given as %s', async (_label, body) => {
    expect((await post('/api/payments/deposit-call/1', 2, body)).status).toBe(400)
  })

  it('refuses inactive or unlinked agreements and investors without an EVM address', async () => {
    escrow.getAgreement.mockResolvedValueOnce({ funder: INVESTOR_ADDRESS, active: false })
    expect((await post('/api/payments/deposit-call/1', 2, { amountTinybar: '1' })).status).toBe(409)
    db.getAgreement.mockResolvedValueOnce({ id: 1, blockchain_id: null })
    expect((await post('/api/payments/deposit-call/1', 2, { amountTinybar: '1' })).status).toBe(409)
    expect((await post('/api/payments/deposit-call/1', 5, { amountTinybar: '1' })).status).toBe(409)
  })

  it('is restricted to INVESTOR', async () => {
    expect((await post('/api/payments/deposit-call/1', 3, { amountTinybar: '1' })).status).toBe(403)
  })
})

describe('POST /api/payments/deposit-call/:agreementId reasons', () => {
  it('names the reason of each refusal', async () => {
    const reason = async (user: number, body: object) => (await post('/api/payments/deposit-call/1', user, body)).body.data?.reason
    expect(await reason(2, { amountTinybar: '0' })).toBe('invalid_amount')
    expect(await reason(5, { amountTinybar: '1' })).toBe('no_wallet')
    db.getAgreement.mockResolvedValueOnce(null)
    expect(await reason(2, { amountTinybar: '1' })).toBe('not_found')
    db.getAgreement.mockResolvedValueOnce({ id: 1, blockchain_id: null, is_active: true })
    expect(await reason(2, { amountTinybar: '1' })).toBe('not_linked')
    escrow.getAgreement.mockResolvedValueOnce({ funder: INVESTOR_ADDRESS, active: false })
    expect(await reason(2, { amountTinybar: '1' })).toBe('inactive')
    escrow.getAgreement.mockResolvedValueOnce({ funder: '0x' + '99'.repeat(20), active: true })
    expect(await reason(2, { amountTinybar: '1' })).toBe('not_funder')
  })
})

describe('POST /api/payments/deposits/confirm', () => {
  const confirm = (user = 2, body: object = { agreementId: 1, transactionId: TX_ID }) => post('/api/payments/deposits/confirm', user, body)

  it('records the deposit read from the ledger, with its exact amount, id and hash', async () => {
    const res = await confirm()

    expect(res.status).toBe(201)
    expect(escrow.findDeposit).toHaveBeenCalledWith(TX_ID, 0)
    expect(db.createInvestment).toHaveBeenCalledWith({
      agreementId: 1, investorAddress: INVESTOR_ADDRESS, amount: '1000000000',
      transactionId: TX_ID, transactionHash: TX_HASH, status: 'confirmed'
    })
    expect(res.body.data).toMatchObject({ investmentId: 31, amount: '1000000000', transactionHash: TX_HASH })
  })

  it('accepts the 0x hash a browser wallet gets from the relay, and still refuses anything else', async () => {
    const hash = '0x' + 'ab'.repeat(32)
    escrow.findDeposit.mockResolvedValueOnce({ status: 'deposited', funder: INVESTOR_ADDRESS, amount: '1000000000', transactionId: hash, transactionHash: hash })
    expect((await confirm(2, { agreementId: 1, transactionId: hash })).status).toBe(201)
    expect(escrow.findDeposit).toHaveBeenCalledWith(hash, 0)
    for (const bad of ['0x' + 'ab'.repeat(31), 'ab'.repeat(32), '0x' + 'zz'.repeat(32), '0.0.1@abc']) {
      expect((await confirm(2, { agreementId: 1, transactionId: bad })).status).toBe(400)
    }
  })

  it('refuses a deposit made by another address', async () => {
    escrow.findDeposit.mockResolvedValueOnce({ status: 'deposited', funder: '0x' + '99'.repeat(20), amount: '1', transactionId: TX_ID, transactionHash: TX_HASH })
    expect((await confirm()).status).toBe(403)
    expect(db.createInvestment).not.toHaveBeenCalled()
  })

  it('reports unknown and failed transactions without recording anything', async () => {
    escrow.findDeposit.mockResolvedValueOnce({ status: 'not_found' })
    expect((await confirm()).status).toBe(404)
    escrow.findDeposit.mockResolvedValueOnce({ status: 'failed', ledgerStatus: 'CONTRACT_REVERT_EXECUTED' })
    expect((await confirm()).status).toBe(409)
    escrow.findDeposit.mockRejectedValueOnce(new EscrowError('MISSING_EVENT', 'no Deposited event'))
    expect((await confirm()).status).toBe(409)
    expect(db.createInvestment).not.toHaveBeenCalled()
  })

  it('records a deposit transaction only once', async () => {
    db.createInvestment.mockRejectedValueOnce(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }))
    expect((await confirm()).status).toBe(409)
  })

  it('rejects a malformed transaction id before reading the ledger', async () => {
    expect((await confirm(2, { agreementId: 1, transactionId: 'abc' })).status).toBe(400)
    // 31 bytes and a non-hex 32-byte value are not Ethereum transaction hashes
    expect((await confirm(2, { agreementId: 1, transactionId: '0x' + 'ab'.repeat(31) })).status).toBe(400)
    expect((await confirm(2, { agreementId: 1, transactionId: '0x' + 'zz'.repeat(32) })).status).toBe(400)
    expect(escrow.findDeposit).not.toHaveBeenCalled()
  })

  it('accepts the Ethereum transaction hash a wallet reports and records the resolved Hedera id', async () => {
    const evmHash = '0x' + 'ab'.repeat(32)
    const res = await confirm(2, { agreementId: 1, transactionId: evmHash })

    expect(res.status).toBe(201)
    expect(escrow.findDeposit).toHaveBeenCalledWith(evmHash, 0)
    expect(db.createInvestment).toHaveBeenCalledWith(expect.objectContaining({ transactionId: TX_ID }))
  })

  it('never sends the escrow error text of a refused deposit, only a fixed message and the reason', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    escrow.findDeposit.mockRejectedValueOnce(new EscrowError('MISSING_EVENT', `Transaction ${TX_ID} has no Deposited event for agreement 0 from the escrow contract`))
    const res = await confirm()
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('The transaction has no deposit event for this agreement')
    expect(JSON.stringify(res.body)).not.toContain(TX_ID)
  })

  it('names the reason of each refusal so the wallet screen can tell them apart', async () => {
    escrow.findDeposit.mockResolvedValueOnce({ status: 'not_found' })
    expect((await confirm()).body.data).toEqual({ reason: 'not_found' })
    escrow.findDeposit.mockResolvedValueOnce({ status: 'failed', ledgerStatus: 'CONTRACT_REVERT_EXECUTED' })
    expect((await confirm()).body.data).toEqual({ reason: 'ledger_failed', ledgerStatus: 'CONTRACT_REVERT_EXECUTED' })
    escrow.findDeposit.mockRejectedValueOnce(new EscrowError('MISSING_EVENT', 'no Deposited event'))
    expect((await confirm()).body.data).toEqual({ reason: 'not_a_deposit' })
    escrow.findDeposit.mockResolvedValueOnce({ status: 'deposited', funder: '0x' + '99'.repeat(20), amount: '1', transactionId: TX_ID, transactionHash: TX_HASH })
    expect((await confirm()).body.data).toEqual({ reason: 'other_funder' })
    db.createInvestment.mockRejectedValueOnce(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }))
    expect((await confirm()).body.data).toEqual({ reason: 'already_recorded', transactionId: TX_ID })
  })

  it('answers 502, not a refusal, when the ledger cannot be read', async () => {
    escrow.findDeposit.mockRejectedValueOnce(new Error('Mirror Node returned 503 for Ethereum transaction 0xab'))
    const res = await confirm()

    expect(res.status).toBe(502)
    expect(res.body.data).toEqual({ reason: 'ledger_unavailable' })
    expect(JSON.stringify(res.body)).not.toContain('503')
    expect(db.createInvestment).not.toHaveBeenCalled()
  })

  it('refuses as not_a_deposit a hash that resolves to a record that is not an Ethereum transaction', async () => {
    escrow.findDeposit.mockRejectedValueOnce(new EscrowError('NOT_ETHEREUM_TX', 'The record is CONTRACTCALL'))
    const res = await confirm()
    expect(res.status).toBe(409)
    expect(res.body.data).toEqual({ reason: 'not_a_deposit' })
  })

  it('keeps an incomplete record (no transaction hash) as unknown, never as not_a_deposit', async () => {
    escrow.findDeposit.mockRejectedValueOnce(new EscrowError('MISSING_HASH', 'The transaction record did not include a transaction hash'))
    const res = await confirm()
    expect(res.status).toBe(502)
    expect(res.body.data).toEqual({ reason: 'ledger_unavailable' })
    expect(db.createInvestment).not.toHaveBeenCalled()
  })
})
