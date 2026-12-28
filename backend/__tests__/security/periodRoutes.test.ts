/**
 * On-chain period states of an agreement (producer dashboard). Read only, through the Mirror Node
 * (free, no key). Same access rule as the balance: a producer only reads their own agreement.
 */
import fs from 'fs'
import path from 'path'
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import { Interface } from 'ethers'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

import periodRoutes, { createMirrorPeriodReader, MAX_PERIODS, PENDING_WITHDRAWALS_ABI } from '../../src/routes/periods'
import { ESCROW_ABI } from '../../src/services/escrow'

const PRODUCER_ADDR = '0x742d35cc6639c0532feb217f5e4b9af48bf9ba2a'
const MANAGER = { id: 3, email: 'manager@test.local', name: 'Manager', role: 'MANAGER', is_active: true }
const INVESTOR = { id: 2, email: 'investor@test.local', name: 'Investor', role: 'INVESTOR', is_active: true }
const OWNER = { id: 4, email: 'owner@test.local', name: 'Owner', role: 'PRODUCER', is_active: true, address: '0x742D35Cc6639C0532fEb217F5e4B9af48Bf9bA2A', address_verified_at: new Date(0) }
const OTHER = { id: 5, email: 'other@test.local', name: 'Other', role: 'PRODUCER', is_active: true, address: '0x1111111111111111111111111111111111111111', address_verified_at: new Date(0) }
const AUDITOR = { id: 6, email: 'auditor@test.local', name: 'Auditor', role: 'AUDITOR', is_active: true }
const NOADDR = { id: 7, email: 'noaddr@test.local', name: 'No address', role: 'PRODUCER', is_active: true }
// The owner's address typed in but never proven by a signature: it must not open the agreement
const UNPROVEN = { id: 8, email: 'unproven@test.local', name: 'Unproven', role: 'PRODUCER', is_active: true, address: '0x742D35Cc6639C0532fEb217F5e4B9af48Bf9bA2A' }
const USERS: Record<number, object> = { 2: INVESTOR, 3: MANAGER, 4: OWNER, 5: OTHER, 6: AUDITOR, 7: NOADDR, 8: UNPROVEN }
const sign = (u: { id: number; email: string; role: string }) => jwt.sign({ userId: u.id, email: u.email, role: u.role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})
const HASH = 'ab'.repeat(32)

let db: any
let reader: { getAgreement: jest.Mock; getPeriod: jest.Mock; getReopenings: jest.Mock; pendingWithdrawal: jest.Mock }
let app: express.Application

const localAgreement = (o: Record<string, unknown> = {}) =>
  ({ id: 17, producer_address: '0x742d35Cc6639C0532fEb217F5e4B9af48Bf9bA2A', blockchain_id: 0, is_active: true, ...o })
const batch = (id: number, period_id: number | null, audit_hash: string, period_start: string | null, period_end: string | null = period_start === null ? null : '2017-12-31T23:59:59Z') => ({ id, period_id, audit_hash, period_start, period_end })
const period = (o: Record<string, unknown> = {}) => ({ state: 'Released', auditHash: HASH, score: 82, scoreVersion: 1, approvalDeadline: 0, ...o })

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  db = {
    getUserById: jest.fn(async (id: number) => USERS[id] ?? null),
    getAgreement: jest.fn(async () => localAgreement()),
    // Newest first, as the database returns them
    getBatchesByAgreement: jest.fn(async () => [
      batch(30, 2, 'cd'.repeat(32), '2017-01-01T00:00:00Z'), batch(20, 1, HASH, '2016-01-01T00:00:00Z'), batch(10, 2, HASH, '2016-12-01T00:00:00Z'), batch(5, null, 'ef'.repeat(32), null)
    ])
  }
  reader = {
    getAgreement: jest.fn(async () => ({ producer: PRODUCER_ADDR })),
    getPeriod: jest.fn(async (_a: number, p: number) => (p === 1 ? period() : period({ state: 'BelowThreshold', score: 40 }))),
    getReopenings: jest.fn(async () => 1),
    pendingWithdrawal: jest.fn(async () => '0')
  }
  app = express()
  app.use(express.json())
  app.use('/api/periods', periodRoutes(db, { reader }))
})

afterEach(() => jest.restoreAllMocks())

const get = (id: string, user: { id: number; email: string; role: string } = OWNER) =>
  request(app).get(`/api/periods/agreement/${id}`).set('Authorization', `Bearer ${sign(user)}`)

describe('GET /api/periods/agreement/:id', () => {
  it('returns every distinct batch period with its on-chain state, oldest first', async () => {
    const res = await get('17')
    expect(res.status).toBe(200)
    expect(reader.getPeriod.mock.calls).toEqual([[0, 1], [0, 2]])
    expect(res.body.data).toMatchObject({
      agreementId: 17, onchainId: 0, unit: 'tinybar', source: 'mirror-node', truncated: false,
      periods: [
        { periodId: 1, state: 'Released', score: 82, scoreVersion: 1, auditHash: HASH, approvalDeadline: null, expired: false },
        { periodId: 2, state: 'BelowThreshold', score: 40 }
      ],
      pendingWithdrawal: { address: PRODUCER_ADDR, amount: '0', matchesRegistered: true }
    })
  })

  it('says how many times a below-threshold or reopened period was reopened, and reads it for those only', async () => {
    reader.getPeriod.mockImplementation(async (_a: number, p: number) => (p === 1 ? period() : period({ state: 'Reopened', score: 40 })))
    const res = await get('17')
    expect(reader.getReopenings.mock.calls).toEqual([[0, 2]])
    expect(res.body.data.periods.map((p: { reopenings: unknown }) => p.reopenings)).toEqual([null, 1])
    reader.getPeriod.mockImplementation(async (_a: number, p: number) => (p === 1 ? period() : period({ state: 'BelowThreshold', score: 40 })))
    reader.getReopenings.mockClear()
    // The answer is cached for a few seconds per period: a new agreement id reads again
    db.getAgreement.mockResolvedValue(localAgreement({ id: 19, blockchain_id: 5 }))
    expect((await get('19')).body.data.periods[1]).toMatchObject({ state: 'BelowThreshold', reopenings: 1 })
  })

  it('answers 502 when the reopening count cannot be read', async () => {
    reader.getReopenings.mockRejectedValue(new Error('mirror down'))
    db.getAgreement.mockResolvedValue(localAgreement({ id: 20, blockchain_id: 6 }))
    expect((await get('20')).status).toBe(502)
  })

  it('joins each period to the batch whose audit hash the contract holds, else to the newest one', async () => {
    const res = await get('17')
    // Period 2 holds HASH: the older batch 10, not the newer resubmission 30
    expect(res.body.data.periods.map((p: { batch: unknown }) => p.batch)).toEqual([
      { id: 20, periodStart: '2016-01-01T00:00:00.000Z', periodEnd: '2017-12-31T23:59:59.000Z' },
      { id: 10, periodStart: '2016-12-01T00:00:00.000Z', periodEnd: '2017-12-31T23:59:59.000Z' }
    ])
    reader.getPeriod.mockResolvedValue(period({ state: 'None', auditHash: '0'.repeat(64) }))
    db.getAgreement.mockResolvedValue(localAgreement({ id: 18, blockchain_id: 1 }))
    db.getBatchesByAgreement.mockResolvedValue([batch(31, 2, 'cd'.repeat(32), null), batch(11, 2, HASH, '2016-12-01T00:00:00Z')])
    expect((await get('18')).body.data.periods[0].batch).toEqual({ id: 31, periodStart: null, periodEnd: null })
  })

  it('reads the pending withdrawal of the producer the contract pays and flags a different stored address', async () => {
    const onchain = '0x00000000000000000000000000000000000004d2'
    reader.getAgreement.mockResolvedValue({ producer: onchain.toUpperCase().replace('0X', '0x') })
    reader.pendingWithdrawal.mockResolvedValue('200000000')
    const res = await get('17')
    expect(reader.getAgreement).toHaveBeenCalledWith(0)
    expect(reader.pendingWithdrawal).toHaveBeenCalledWith(onchain)
    expect(reader.pendingWithdrawal).not.toHaveBeenCalledWith(PRODUCER_ADDR)
    expect(res.body.data.pendingWithdrawal).toEqual({ address: onchain, amount: '200000000', matchesRegistered: false })
  })

  it('answers 502 when the on-chain agreement cannot be read or has no valid producer', async () => {
    reader.getAgreement.mockRejectedValueOnce(new Error('CONTRACT_REVERT_EXECUTED'))
    expect((await get('17')).status).toBe(502)
    reader.getAgreement.mockResolvedValueOnce({ producer: '0.0.1234' })
    db.getAgreement.mockResolvedValue(localAgreement({ id: 18, blockchain_id: 1 }))
    expect((await get('18')).status).toBe(502)
    expect(reader.pendingWithdrawal).not.toHaveBeenCalled()
  })

  it('reads the pending withdrawal of the agreement producer, never of the caller', async () => {
    reader.pendingWithdrawal.mockResolvedValue('123456789012345678901234567890')
    const res = await get('17', MANAGER)
    expect(reader.pendingWithdrawal).toHaveBeenCalledWith(PRODUCER_ADDR)
    expect(res.body.data.pendingWithdrawal.amount).toBe('123456789012345678901234567890')
  })

  it('hides score, hash and rule version of a period the contract never received', async () => {
    reader.getPeriod.mockResolvedValue(period({ state: 'None', score: 0, scoreVersion: 0, auditHash: '0'.repeat(64) }))
    const res = await get('17')
    expect(res.body.data.periods[0]).toEqual({ periodId: 1, batch: { id: 20, periodStart: '2016-01-01T00:00:00.000Z', periodEnd: '2017-12-31T23:59:59.000Z' }, state: 'None', reopenings: null, score: null, scoreVersion: null, auditHash: null, approvalDeadline: null, expired: false })
  })

  it('returns the approval deadline as an ISO date', async () => {
    reader.getPeriod.mockResolvedValue(period({ state: 'PendingApproval', approvalDeadline: 1_800_000_000 }))
    const res = await get('17')
    expect(res.body.data.periods[0].approvalDeadline).toBe('2027-01-15T08:00:00.000Z')
  })

  // One case per test: the route caches each period read for a few seconds
  it.each([
    ['PendingApproval', -60, true], ['PendingApproval', 3600, false], ['InReview', -60, false], ['Approved', -60, false]
  ])('flags %s with a deadline %s s from now as expired=%s (decided by the server)', async (state, offset, expired) => {
    reader.getPeriod.mockResolvedValue(period({ state, approvalDeadline: Math.floor(Date.now() / 1000) + (offset as number) }))
    expect((await get('17')).body.data.periods[0].expired).toBe(expired)
  })

  it.each(['None', 'PendingApproval', 'Approved', 'Released', 'Rejected', 'InReview', 'ClosedNoPay', 'BelowThreshold'])('passes state %s through', async (state) => {
    reader.getPeriod.mockResolvedValue(period({ state }))
    expect((await get('17')).body.data.periods[0].state).toBe(state)
  })

  it('serves an investor and a manager', async () => {
    expect((await get('17', INVESTOR)).status).toBe(200)
    expect((await get('17', MANAGER)).status).toBe(200)
  })

  // IDOR: another producer, any other role, a producer without an address
  it.each([['another producer', OTHER], ['another role', AUDITOR], ['a producer without address', NOADDR], ['the owner address without proof', UNPROVEN]])('refuses %s without reading the chain', async (_n, user) => {
    const res = await get('17', user)
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ success: false, error: 'Access denied' })
    expect(db.getBatchesByAgreement).not.toHaveBeenCalled()
    expect(reader.getPeriod).not.toHaveBeenCalled()
    expect(reader.pendingWithdrawal).not.toHaveBeenCalled()
  })

  it('refuses a producer who tries the agreement of another producer by id', async () => {
    db.getAgreement.mockResolvedValue(localAgreement({ id: 18, producer_address: OTHER.address }))
    expect((await get('18', OWNER)).status).toBe(403)
    expect(reader.getPeriod).not.toHaveBeenCalled()
  })

  it('requires a token', async () => {
    const res = await request(app).get('/api/periods/agreement/17')
    expect(res.status).toBe(401)
    expect(db.getAgreement).not.toHaveBeenCalled()
  })

  it('answers 404 for a missing or inactive agreement and 409 when not linked', async () => {
    db.getAgreement.mockResolvedValueOnce(null)
    expect((await get('17')).status).toBe(404)
    db.getAgreement.mockResolvedValueOnce(localAgreement({ is_active: false }))
    expect((await get('17')).status).toBe(404)
    db.getAgreement.mockResolvedValueOnce(localAgreement({ blockchain_id: null }))
    expect((await get('17')).status).toBe(409)
    expect(reader.getPeriod).not.toHaveBeenCalled()
  })

  it.each(['-1', 'abc', '1.5', '9007199254740993'])('rejects id %s with 400', async (id) => {
    expect((await get(id)).status).toBe(400)
    expect(db.getAgreement).not.toHaveBeenCalled()
  })

  it('answers 502 without leaking details when the Mirror Node fails', async () => {
    reader.getPeriod.mockRejectedValueOnce(new Error('connect ECONNREFUSED https://testnet.mirrornode.hedera.com secret-detail'))
    const res = await get('17')
    expect(res.status).toBe(502)
    expect(res.body).toEqual({ success: false, error: 'Could not read the on-chain periods', requestId: expect.any(String) })
    expect(console.error).toHaveBeenCalled()
  })

  it('answers 502 when the pending withdrawal read fails', async () => {
    reader.pendingWithdrawal.mockRejectedValueOnce(new Error('rate limited'))
    expect((await get('17')).status).toBe(502)
  })

  it.each([
    ['an unknown state', period({ state: undefined })],
    ['a score above 100', period({ score: 101 })]
  ])('answers 502 for %s instead of guessing', async (_n, p) => {
    reader.getPeriod.mockResolvedValue(p)
    expect((await get('17')).status).toBe(502)
  })

  it('answers 502 for a pending amount that is not an unsigned integer', async () => {
    reader.pendingWithdrawal.mockResolvedValue('-1')
    expect((await get('17')).status).toBe(502)
  })

  it('still reads the on-chain producer when the stored producer is not an EVM address, and flags it', async () => {
    db.getAgreement.mockResolvedValue(localAgreement({ producer_address: '0.0.1234' }))
    const res = await get('17', MANAGER)
    expect(res.status).toBe(200)
    expect(res.body.data.pendingWithdrawal).toEqual({ address: PRODUCER_ADDR, amount: '0', matchesRegistered: false })
  })

  it(`reads only the ${MAX_PERIODS} most recent periods and says so`, async () => {
    db.getBatchesByAgreement.mockResolvedValue(Array.from({ length: MAX_PERIODS + 5 }, (_, i) => batch(i, i, HASH, null)))
    const res = await get('17')
    expect(reader.getPeriod).toHaveBeenCalledTimes(MAX_PERIODS)
    expect(res.body.data.periods[0].periodId).toBe(5)
    expect(res.body.data.truncated).toBe(true)
  })

  it('returns an empty list when no batch reached a period', async () => {
    db.getBatchesByAgreement.mockResolvedValue([batch(1, null, HASH, null)])
    const res = await get('17')
    expect(res.body.data.periods).toEqual([])
    expect(reader.getPeriod).not.toHaveBeenCalled()
  })

  it('serves a repeated read from the short cache', async () => {
    await get('17')
    await get('17', MANAGER)
    expect(reader.getPeriod).toHaveBeenCalledTimes(2)
    expect(reader.getAgreement).toHaveBeenCalledTimes(1)
    expect(reader.pendingWithdrawal).toHaveBeenCalledTimes(1)
  })

  it('keeps at most 4 Mirror Node calls in flight', async () => {
    db.getBatchesByAgreement.mockResolvedValue(Array.from({ length: 12 }, (_, i) => batch(i, i, HASH, null)))
    let now = 0, peak = 0
    reader.getPeriod.mockImplementation(async () => {
      now++; peak = Math.max(peak, now)
      await new Promise(r => setImmediate(r))
      await new Promise(r => setImmediate(r))
      now--
      return period()
    })
    expect((await get('17')).status).toBe(200)
    expect(peak).toBe(4)
  })

  it('answers 502 when the escrow settings are missing, without a crash', async () => {
    const saved = { ...process.env }
    delete process.env.ESCROW_CONTRACT_ADDRESS
    try {
      const plain = express()
      plain.use('/api/periods', periodRoutes(db))
      const res = await request(plain).get('/api/periods/agreement/17').set('Authorization', `Bearer ${sign(OWNER)}`)
      expect(res.status).toBe(502)
      expect(JSON.stringify(res.body)).not.toMatch(/ESCROW_CONTRACT_ADDRESS/)
    } finally {
      process.env = saved
    }
  })
})

describe('Mirror Node period reader', () => {
  const ESCROW = '0x0000000000000000000000000000000000aa8f45'
  const iface = new Interface([...ESCROW_ABI, ...PENDING_WITHDRAWALS_ABI])

  it('matches the compiled PESEscrowV3 artifact', () => {
    const file = path.join(__dirname, '..', '..', '..', 'contracts', 'artifacts', 'contracts', 'PESEscrowV3.sol', 'PESEscrowV3.json')
    const artifact = new Interface(JSON.parse(fs.readFileSync(file, 'utf8')).abi)
    const f = new Interface(PENDING_WITHDRAWALS_ABI).getFunction('pendingWithdrawals')!
    expect(f.format('full')).toBe(artifact.getFunction('pendingWithdrawals')!.format('full'))
  })

  it('reads getPeriod and pendingWithdrawals with free Mirror Node calls to the escrow', async () => {
    const env = { ESCROW_CONTRACT_ADDRESS: ESCROW, HEDERA_NETWORK: 'testnet' } as NodeJS.ProcessEnv
    const fetchMock = jest.fn(async (_url: string, init: RequestInit) => {
      const { data } = JSON.parse(String(init.body))
      const fn = iface.parseTransaction({ data })!
      const result = fn.name === 'getPeriod'
        ? iface.encodeFunctionResult('getPeriod', [[7, '0x' + HASH, 64, 1, '0x0000000000000000000000000000000000000001', 0]])
        : fn.name === 'getAgreement'
          ? iface.encodeFunctionResult('getAgreement', [[PRODUCER_ADDR, '0x0000000000000000000000000000000000000002', 1n, 70, 1, true, 0n, 0n, 0n, 0n, 12, 0]])
          : iface.encodeFunctionResult('pendingWithdrawals', [200000000n])
      return new Response(JSON.stringify({ result }), { status: 200 })
    })
    const r = createMirrorPeriodReader(env, fetchMock as unknown as typeof fetch)
    await expect(r.getPeriod(3, 9)).resolves.toMatchObject({ state: 'BelowThreshold', score: 64, auditHash: HASH })
    await expect(r.pendingWithdrawal(PRODUCER_ADDR)).resolves.toBe('200000000')
    await expect(r.getAgreement(3)).resolves.toMatchObject({ producer: PRODUCER_ADDR })
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe('https://testnet.mirrornode.hedera.com/api/v1/contracts/call')
      expect(JSON.parse(String(init.body))).toMatchObject({ to: ESCROW, block: 'latest' })
    }
    const second = iface.parseTransaction({ data: JSON.parse(String(fetchMock.mock.calls[1][1].body)).data })!
    expect(second.name).toBe('pendingWithdrawals')
    expect(String(second.args[0]).toLowerCase()).toBe(PRODUCER_ADDR)
  })
})
