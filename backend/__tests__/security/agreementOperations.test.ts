/**
 * Operations without a screen until now (lacuna 1):
 * - expire: free reads first, the server sends only a period past its deadline, the transaction id is recorded
 *   before sending, and a lost outcome is reconciled from the ledger before anything is resent;
 * - admin-call: closeNoPay, refund, setFunder, deactivateAgreement are never sent; the call is checked against
 *   the chain, simulated as the admin and answered as the exact call to sign;
 * - sync-funder: the funder recorded for the agreement follows the chain after setFunder.
 * Embedded ABI fragments of the new calls match the compiled PESEscrowV3 artifact.
 */
import fs from 'fs'
import path from 'path'
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import { Interface } from 'ethers'
import { ESCROW_ABI, EscrowError, EscrowService } from '../../src/services/escrow'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))

const SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = SECRET
// eslint-disable-next-line @typescript-eslint/no-var-requires
const agreementOperationRoutes = require('../../src/routes/agreementOperations').default

const ESCROW = '0x' + 'ab'.repeat(20)
const ADMIN = '0x' + 'ad'.repeat(20)
const PRODUCER = '0x' + '11'.repeat(20)
const FUNDER = '0x' + '22'.repeat(20)
const NEW_FUNDER = '0x' + '33'.repeat(20)
const NOW_S = 1_800_000_000
const TX = '0.0.1002@1799999990.000000001'
const MANAGER = { id: 3, email: 'm@t.l', name: 'M', role: 'MANAGER', is_active: true }
const PRODUCER_USER = { id: 4, email: 'p@t.l', name: 'P', role: 'PRODUCER', is_active: true }
const tokenOf = (u: any) => jwt.sign({ userId: u.id, email: u.email, role: u.role }, SECRET, { algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users' })

const artifact = new Interface(JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'contracts', 'artifacts', 'contracts', 'PESEscrowV3.sol', 'PESEscrowV3.json'), 'utf8')).abi)

let db: any
let reader: any
let writer: any
let app: express.Application
const encoder = new EscrowService({ execute: async () => { throw new Error('no') }, query: async () => '0x', lookup: async () => null }, ESCROW)

function onchain(o: Record<string, unknown> = {}) {
  return { producer: PRODUCER, funder: FUNDER, periodAmount: '100', scoreThreshold: 70, mode: 'HYBRID', active: true, deposited: '0', released: '0', refunded: '0', committed: '0', ...o }
}

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  db = {
    getUserById: async (id: number) => (id === 3 ? MANAGER : id === 4 ? PRODUCER_USER : null),
    getAgreement: jest.fn(async (id: number) => (id === 1 ? { id: 1, blockchain_id: 0, producer_address: PRODUCER, investor_address: FUNDER } : id === 2 ? { id: 2, blockchain_id: null } : null)),
    getBatch: jest.fn(async (id: number) => (id === 21 ? { id: 21, agreement_id: 1 } : id === 22 ? { id: 22, agreement_id: 9 } : null)),
    createOracleLog: jest.fn(async () => 1),
    getOracleLogForBatchAction: jest.fn(async () => null),
    updateAgreementFunder: jest.fn(async () => undefined)
  }
  reader = {
    contractAddress: ESCROW,
    getAgreement: jest.fn(async () => onchain()),
    getPeriod: jest.fn(async () => ({ state: 'PendingApproval', auditHash: 'aa'.repeat(32), score: 80, scoreVersion: 1, approvalDeadline: NOW_S - 10 })),
    freeBalance: jest.fn(async () => '500'),
    getAdmin: jest.fn(async () => ADMIN),
    simulateAs: jest.fn(async () => null),
    encodeAdminCall: (c: any) => encoder.encodeAdminCall(c)
  }
  writer = {
    expire: jest.fn(async (_a: number, _p: number, onPrepared: (id: string) => Promise<void>) => { await onPrepared(TX); return { transactionId: TX, transactionHash: '0x' + 'cd'.repeat(48) } }),
    transactionOutcome: jest.fn(async () => ({ status: 'not_found' }))
  }
  app = express()
  app.use(express.json())
  app.use('/api/agreements', agreementOperationRoutes({ getEscrowService: () => { throw new Error('not in tests') } }, db, { reader, writer, now: () => NOW_S * 1000 }))
})
afterEach(() => jest.restoreAllMocks())

const post = (p: string, body: object = {}, user: any = MANAGER) => request(app).post(p).set('Authorization', `Bearer ${tokenOf(user)}`).send(body)

describe('embedded ABI of the new calls', () => {
  it('matches the compiled artifact', () => {
    const embedded = new Interface(ESCROW_ABI)
    for (const name of ['expire', 'closeNoPay', 'refund', 'setFunder', 'deactivateAgreement', 'admin', 'freeBalance']) {
      expect(embedded.getFunction(name)!.format('full')).toBe(artifact.getFunction(name)!.format('full'))
    }
    expect(embedded.getEvent('PeriodExpired')!.format('full')).toBe(artifact.getEvent('PeriodExpired')!.format('full'))
    for (const e of ['InvalidState', 'ExceedsFree', 'SameAccount', 'DeadlineNotReached', 'NotAdmin']) {
      expect(embedded.getError(e)!.selector).toBe(artifact.getError(e)!.selector)
    }
  })
})

describe('POST /:id/periods/:periodId/expire', () => {
  it('sends expire for a pending period past its deadline, recording the id before sending', async () => {
    const res = await post('/api/agreements/1/periods/21/expire')
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ outcome: 'expired', state: 'InReview', transactionId: TX, transactionHash: '0x' + 'cd'.repeat(48) })
    expect(writer.expire).toHaveBeenCalledWith(0, 21, expect.any(Function))
    expect(db.createOracleLog).toHaveBeenCalledWith({ batchId: 21, action: 'period_expire_prepared', details: JSON.stringify({ transactionId: TX }) })
  })

  it.each([
    ['deadline not reached', { state: 'PendingApproval', approvalDeadline: NOW_S + 10 }, 409, 'DEADLINE_NOT_REACHED'],
    ['not pending', { state: 'Approved', approvalDeadline: 0 }, 409, 'NOT_PENDING']
  ])('refuses %s and sends nothing', async (_l, period, status, code) => {
    reader.getPeriod.mockResolvedValueOnce({ auditHash: 'aa'.repeat(32), score: 80, scoreVersion: 1, ...period })
    const res = await post('/api/agreements/1/periods/21/expire')
    expect(res.status).toBe(status)
    expect(res.body.data.code).toBe(code)
    expect(writer.expire).not.toHaveBeenCalled()
  })

  it('answers already for a period in review, without sending', async () => {
    reader.getPeriod.mockResolvedValueOnce({ state: 'InReview', approvalDeadline: NOW_S - 10 })
    expect((await post('/api/agreements/1/periods/21/expire')).body.data).toEqual({ outcome: 'already', state: 'InReview' })
    expect(writer.expire).not.toHaveBeenCalled()
  })

  it.each([
    ['/api/agreements/2/periods/21/expire', 409, 'NOT_LINKED'],
    ['/api/agreements/1/periods/22/expire', 404, 'NOT_FOUND'],
    ['/api/agreements/1/periods/x/expire', 400, 'INVALID_INPUT'],
    ['/api/agreements/7/periods/21/expire', 404, 'NOT_FOUND']
  ])('%s -> %s %s', async (p, status, code) => {
    const res = await post(p)
    expect(res.status).toBe(status)
    expect(res.body.data.code).toBe(code)
    expect(writer.expire).not.toHaveBeenCalled()
  })

  it('a simulated revert is 409 WOULD_REVERT; nothing sent', async () => {
    writer.expire.mockRejectedValueOnce(new EscrowError('WOULD_REVERT', 'x'))
    const res = await post('/api/agreements/1/periods/21/expire')
    expect(res.status).toBe(409)
    expect(res.body.data.code).toBe('WOULD_REVERT')
  })

  it('an outcome lost after sending is 202 unknown with the transaction id', async () => {
    writer.expire.mockImplementationOnce(async (_a: number, _p: number, onPrepared: (id: string) => Promise<void>) => { await onPrepared(TX); throw new EscrowError('RECORD_PENDING', 'x') })
    const res = await post('/api/agreements/1/periods/21/expire')
    expect(res.status).toBe(202)
    expect(res.body.data).toEqual({ outcome: 'unknown', transactionId: TX })
  })

  describe('after a lost outcome', () => {
    beforeEach(() => { db.getOracleLogForBatchAction.mockResolvedValue({ details: JSON.stringify({ transactionId: TX }) }) })

    it('a transaction found on the ledger answers already, without reading stale state or resending', async () => {
      writer.transactionOutcome.mockResolvedValueOnce({ status: 'success', transactionHash: null })
      expect((await post('/api/agreements/1/periods/21/expire')).body.data).toMatchObject({ outcome: 'already', transactionId: TX })
      expect(writer.expire).not.toHaveBeenCalled()
    })

    it('stays unknown while the earlier transaction may still reach consensus', async () => {
      const res = await post('/api/agreements/1/periods/21/expire')
      expect(res.status).toBe(202)
      expect(writer.expire).not.toHaveBeenCalled()
      expect(reader.getPeriod).not.toHaveBeenCalled()
    })
  })
})

describe('POST /:id/admin-call', () => {
  const call = (body: object) => post('/api/agreements/1/admin-call', body)

  it('answers the exact closeNoPay call to sign, simulated as the admin, and sends nothing', async () => {
    reader.getPeriod.mockResolvedValueOnce({ state: 'InReview', approvalDeadline: NOW_S - 10 })
    const res = await call({ function: 'closeNoPay', periodId: 21 })
    expect(res.status).toBe(200)
    const callData = new Interface(ESCROW_ABI).encodeFunctionData('closeNoPay', [0, 21])
    expect(res.body.data).toMatchObject({ function: 'closeNoPay', args: { agreementId: 0, periodId: 21 }, to: ESCROW, callData, signer: ADMIN })
    expect(reader.simulateAs).toHaveBeenCalledWith(ADMIN, callData)
    expect(Object.keys(res.body.data.args)).toEqual(['agreementId', 'periodId'])
  })

  it('closeNoPay of a pending period past its deadline says to expire it first', async () => {
    const res = await call({ function: 'closeNoPay', periodId: 21 })
    expect(res.status).toBe(409)
    expect(res.body.data).toEqual({ code: 'INVALID_STATE', state: 'PendingApproval', expired: true })
  })

  it('refund within the free balance; above it EXCEEDS_FREE with the free amount', async () => {
    expect((await call({ function: 'refund', amount: '500' })).body.data).toMatchObject({ function: 'refund', args: { agreementId: 0, amount: '500' }, checks: { free: '500' } })
    const res = await call({ function: 'refund', amount: '501' })
    expect(res.status).toBe(409)
    expect(res.body.data).toEqual({ code: 'EXCEEDS_FREE', free: '500' })
  })

  it.each([
    [{ newFunder: PRODUCER }, 'SAME_ACCOUNT', {}],
    [{ newFunder: FUNDER }, 'UNCHANGED', {}],
    [{ newFunder: NEW_FUNDER }, 'INVALID_STATE', { deposited: '1' }]
  ])('setFunder refusal %#', async (body, code, chain) => {
    reader.getAgreement.mockResolvedValueOnce(onchain(chain))
    const res = await call({ function: 'setFunder', ...body })
    expect(res.status).toBe(409)
    expect(res.body.data.code).toBe(code)
    expect(db.updateAgreementFunder).not.toHaveBeenCalled()
  })

  it('setFunder before any deposit answers the call and leaves the database alone', async () => {
    const res = await call({ function: 'setFunder', newFunder: NEW_FUNDER.toUpperCase().replace('0X', '0x') })
    expect(res.body.data).toMatchObject({ function: 'setFunder', args: { agreementId: 0, newFunder: NEW_FUNDER } })
    expect(db.updateAgreementFunder).not.toHaveBeenCalled()
  })

  it('deactivate an active agreement; an inactive one is ALREADY_INACTIVE', async () => {
    expect((await call({ function: 'deactivateAgreement' })).status).toBe(200)
    reader.getAgreement.mockResolvedValueOnce(onchain({ active: false }))
    expect((await call({ function: 'deactivateAgreement' })).body.data.code).toBe('ALREADY_INACTIVE')
  })

  it('a simulated revert as the admin is WOULD_REVERT with the custom error name', async () => {
    reader.simulateAs.mockResolvedValueOnce('ContractPaused')
    const res = await call({ function: 'deactivateAgreement' })
    expect(res.status).toBe(409)
    expect(res.body.data).toEqual({ code: 'WOULD_REVERT', reason: 'ContractPaused' })
  })

  it.each([
    [{ function: 'withdrawExcess' }, 'function'], [{ function: 'refund', amount: 5 }, 'amount'], [{ function: 'refund', amount: '0' }, 'amount'],
    [{ function: 'closeNoPay', periodId: -1 }, 'periodId'], [{ function: 'setFunder', newFunder: '0x12' }, 'newFunder']
  ])('400 INVALID_INPUT for %j before any read', async (body, field) => {
    const res = await call(body)
    expect(res.status).toBe(400)
    expect(res.body.data).toEqual({ code: 'INVALID_INPUT', field })
    expect(reader.getAgreement).not.toHaveBeenCalled()
  })

  it('a ledger read failure is 502 LEDGER_UNAVAILABLE with a request id', async () => {
    reader.getAgreement.mockRejectedValueOnce(new Error('mirror down'))
    const res = await call({ function: 'deactivateAgreement' })
    expect(res.status).toBe(502)
    expect(res.body).toMatchObject({ data: { code: 'LEDGER_UNAVAILABLE' }, requestId: expect.any(String) })
  })

  it('is for managers only', async () => {
    expect((await post('/api/agreements/1/admin-call', { function: 'deactivateAgreement' }, PRODUCER_USER)).status).toBe(403)
  })
})

describe('POST /:id/sync-funder', () => {
  it('copies the on-chain funder when it changed, and only then', async () => {
    reader.getAgreement.mockResolvedValueOnce(onchain({ funder: NEW_FUNDER }))
    expect((await post('/api/agreements/1/sync-funder')).body.data).toEqual({ funder: NEW_FUNDER, changed: true })
    expect(db.updateAgreementFunder).toHaveBeenCalledWith(1, NEW_FUNDER)
    db.updateAgreementFunder.mockClear()
    expect((await post('/api/agreements/1/sync-funder')).body.data).toEqual({ funder: FUNDER, changed: false })
    expect(db.updateAgreementFunder).not.toHaveBeenCalled()
  })
})

describe('EscrowService.simulateAs', () => {
  it('names the custom error of a simulated revert and passes the signer to the Mirror Node', async () => {
    const iface = new Interface(ESCROW_ABI)
    const query = jest.fn(async () => { throw Object.assign(new Error('reverted'), { code: 'REVERTED', revertData: iface.encodeErrorResult('ExceedsFree', []) }) })
    const escrow = new EscrowService({ execute: jest.fn(), lookup: jest.fn(), query } as any, ESCROW)
    await expect(escrow.simulateAs(ADMIN, '0x1234')).resolves.toBe('ExceedsFree')
    expect(query).toHaveBeenCalledWith(ESCROW, '0x1234', { from: ADMIN, gas: 300000 })
    query.mockImplementationOnce(async () => { throw new Error('timeout') })
    await expect(escrow.simulateAs(ADMIN, '0x1234')).rejects.toThrow('timeout')
  })
})
