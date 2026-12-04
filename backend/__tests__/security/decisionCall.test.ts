/**
 * Manager decisions through the CoorRe mandate gate. The server prepares the decision document and
 * the exact gate call, only for a linked wallet that is a human delegate of the active mandate, only
 * for a period awaiting a decision, and only after a free simulation as that delegate succeeds. It
 * never signs or spends. Reconciliation accepts only a DecisionAnchored event from this gate that
 * matches the prepared document.
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))
jest.mock('../../src/services/hedera', () => ({ HederaService: class {} }))

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

import decisionRoutes from '../../src/routes/decisions'
import { CoorReGateClient } from '../../src/services/coorreGate'
import { GATE_IFACE, buildDecisionDocument, encodeDecide, jcs, sha256Hex } from '../../src/lib/coorreDecision'

const GATE = '0x00000000000000000000000000000000000c0ffe'
const ESCROW = '0x0000000000000000000000000000000000aa8f45'
const DELEGATE = '0x3a64e56bc635ef3dcd716ae2580d632fd1f57efa'
const OTHER = '0x969a25e77253faf63951791d3d83b454ee759f40'
const MANDATE_ID = '0x' + '03'.repeat(32)
const AUDIT = 'ab'.repeat(32)
const NOW = 1_800_000_000
const TX = '0x' + '4b'.repeat(32)

// Addresses count only when proven by a wallet signature (address_verified_at), as in the auth middleware
const VERIFIED_AT = new Date('2026-10-31T00:00:00Z')
const MANAGER = { id: 3, email: 'manager@test.local', name: 'Manager', role: 'MANAGER', is_active: true, address: DELEGATE, address_verified_at: VERIFIED_AT }
const INVESTOR = { id: 2, email: 'investor@test.local', name: 'Investor', role: 'INVESTOR', is_active: true, address: OTHER, address_verified_at: VERIFIED_AT }
const sign = (u: { id: number; email: string; role: string }) => jwt.sign({ userId: u.id, email: u.email, role: u.role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})

interface GateState {
  boundEscrow: string
  mandate: { validFrom: number; validUntil: number; quorum: number; allAgreements: boolean; allowApprove: boolean; allowReject: boolean; allowReview: boolean; registered: boolean; revoked: boolean }
  kinds: Record<string, number>
  inScope: Record<number, boolean>
  simulateRevert: string | null
  calls: { data: string; from?: string }[]
  results: Record<string, any>
}

let users: Record<number, any>
let db: any
let escrow: any
let gateState: GateState
let fetchMock: jest.Mock
let app: express.Application

function mandateResult() {
  const m = gateState.mandate
  return GATE_IFACE.encodeFunctionResult('getMandate', [[
    [m.validFrom, m.validUntil, m.quorum, m.allAgreements, m.allowApprove, m.allowReject, m.allowReview, false, 0],
    '0x0000000000000000000000000000000000aa7e44', m.registered, m.revoked, 0
  ]])
}

function fakeMirror(url: string, init?: any) {
  const json = (status: number, body: unknown) => Promise.resolve({ status, ok: status >= 200 && status < 300, json: async () => body } as any)
  if (url.endsWith('/api/v1/contracts/call')) {
    const body = JSON.parse(init.body)
    gateState.calls.push({ data: body.data, from: body.from })
    expect(body.to).toBe(GATE)
    const fn = GATE_IFACE.parseTransaction({ data: body.data })!
    switch (fn.name) {
      case 'escrow': return json(200, { result: GATE_IFACE.encodeFunctionResult('escrow', [gateState.boundEscrow]) })
      case 'getMandate': return json(200, { result: mandateResult() })
      case 'delegateKind': return json(200, { result: GATE_IFACE.encodeFunctionResult('delegateKind', [gateState.kinds[String(fn.args[1]).toLowerCase()] ?? 0]) })
      case 'agreementInScope': return json(200, { result: GATE_IFACE.encodeFunctionResult('agreementInScope', [gateState.inScope[Number(fn.args[1])] ?? false]) })
      case 'decide':
        if (gateState.simulateRevert) {
          return json(400, { _status: { messages: [{ message: 'CONTRACT_REVERT_EXECUTED', data: GATE_IFACE.encodeErrorResult(gateState.simulateRevert, []) }] } })
        }
        return json(200, { result: GATE_IFACE.encodeFunctionResult('decide', [true]) })
    }
  }
  const m = url.match(/\/api\/v1\/contracts\/results\/(0x[0-9a-f]+)$/)
  if (m) {
    const r = gateState.results[m[1]]
    return r ? json(200, r) : json(404, { _status: { messages: [{ message: 'Not found' }] } })
  }
  throw new Error(`unexpected request ${url}`)
}

function anchoredResult(doc: { evidenceHash: string; delegate?: string; agreementId?: number; periodId?: number; from?: string }) {
  const ev = GATE_IFACE.getEvent('DecisionAnchored')!
  const encoded = GATE_IFACE.encodeEventLog(ev, [
    MANDATE_ID, doc.agreementId ?? 0, doc.periodId ?? 5, '0x' + AUDIT, 1, doc.delegate ?? DELEGATE, 1, '0x' + doc.evidenceHash, NOW, true
  ])
  return { result: 'SUCCESS', logs: [{ address: doc.from ?? GATE, topics: encoded.topics, data: encoded.data }] }
}

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  users = { 3: { ...MANAGER }, 2: { ...INVESTOR } }
  const stored: Record<string, any> = {}
  db = {
    getUserById: jest.fn(async (id: number) => users[id] ?? null),
    getAgreement: jest.fn(async (id: number) => (id === 17 ? { id: 17, blockchain_id: 0, is_active: true } : null)),
    saveDecisionDocument: jest.fn(async (d: any) => {
      stored[d.evidenceHash] ??= { evidence_hash: d.evidenceHash, status: 'prepared', delegate: d.delegate, mandate_id: d.mandateId, onchain_agreement_id: d.onchainAgreementId, period_id: d.periodId, transaction_hash: null, executed_on_escrow: null }
      return stored[d.evidenceHash]
    }),
    getDecisionDocument: jest.fn(async (h: string) => stored[h] ?? null),
    settleDecisionDocument: jest.fn(async (h: string, d: any) => {
      if (stored[h]?.status !== 'prepared') return false
      Object.assign(stored[h], { status: d.status, transaction_hash: d.transactionHash, executed_on_escrow: d.executedOnEscrow })
      return true
    })
  }
  escrow = {
    contractAddress: ESCROW,
    getPeriod: jest.fn(async () => ({ state: 'PendingApproval', auditHash: AUDIT, score: 82, scoreVersion: 1, approvalDeadline: NOW + 3600 }))
  }
  gateState = {
    boundEscrow: ESCROW,
    mandate: { validFrom: NOW - 3600, validUntil: NOW + 86400, quorum: 1, allAgreements: true, allowApprove: true, allowReject: true, allowReview: true, registered: true, revoked: false },
    kinds: { [DELEGATE]: 1 },
    inScope: {},
    simulateRevert: null,
    calls: [],
    results: {}
  }
  fetchMock = jest.fn(fakeMirror)
  const client = new CoorReGateClient('https://mirror.test', GATE, fetchMock as any)
  app = express()
  app.use(express.json())
  app.use('/api/decisions', decisionRoutes(db, { escrow, gate: { client, mandateId: MANDATE_ID, chainId: 296 }, now: () => NOW }))
})

afterEach(() => jest.restoreAllMocks())

const call = (verdict: unknown = 'approve', user: any = MANAGER, path = '/api/decisions/call/17/5') =>
  request(app).post(path).set('Authorization', `Bearer ${sign(user)}`).send({ verdict })
const confirm = (body: object, user: any = MANAGER) =>
  request(app).post('/api/decisions/confirm').set('Authorization', `Bearer ${sign(user)}`).send(body)

describe('POST /api/decisions/call/:agreementId/:periodId', () => {
  it('prepares the exact gate call and document for a delegate, after a free simulation as that delegate', async () => {
    const res = await call('approve')
    expect(res.status).toBe(200)
    const { document, evidenceHash } = buildDecisionDocument({
      chainId: 296, escrow: ESCROW, agreementId: 0, periodId: 5, auditHash: AUDIT, score: 82, scoreVersion: 1, verdict: 'approve', mandateId: MANDATE_ID, delegate: DELEGATE
    })
    expect(res.body.data).toEqual({ to: GATE, data: encodeDecide(document, evidenceHash), evidenceHash, document, approvalDeadline: NOW + 3600 })
    expect(evidenceHash).toBe(sha256Hex(jcs(res.body.data.document)))
    const simulation = gateState.calls.find(c => GATE_IFACE.parseTransaction({ data: c.data })!.name === 'decide')
    expect(simulation).toEqual({ data: res.body.data.data, from: DELEGATE })
    expect(db.saveDecisionDocument).toHaveBeenCalledWith(expect.objectContaining({ evidenceHash, delegate: DELEGATE, verdict: 'approve', onchainAgreementId: 0, periodId: 5, createdBy: 3 }))
  })

  it('prepares a reject too, with the reject verdict code', async () => {
    const res = await call('reject')
    expect(res.status).toBe(200)
    const tx = GATE_IFACE.parseTransaction({ data: res.body.data.data })!
    expect(Number(tx.args.verdict)).toBe(2)
    expect(res.body.data.document.verdict).toBe('reject')
  })

  it('is restricted to MANAGER', async () => {
    expect((await call('approve', INVESTOR)).status).toBe(403)
    expect((await request(app).post('/api/decisions/call/17/5').send({ verdict: 'approve' })).status).toBe(401)
  })

  it('refuses a manager whose linked wallet is not a delegate of the mandate (attacker manager)', async () => {
    users[3].address = OTHER
    const res = await call()
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('NOT_A_DELEGATE')
    expect(db.saveDecisionDocument).not.toHaveBeenCalled()
  })

  it('refuses agent delegates on this route', async () => {
    gateState.kinds[DELEGATE] = 2
    expect((await call()).body.code).toBe('NOT_A_DELEGATE')
  })

  it('refuses a manager without a linked wallet', async () => {
    users[3].address = null
    const res = await call()
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('WALLET_NOT_VERIFIED')
  })

  it('refuses a delegate address that is declared but not proven by signature, and reads nothing', async () => {
    users[3].address_verified_at = null
    const res = await call()
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('WALLET_NOT_VERIFIED')
    expect(typeof res.body.requestId).toBe('string')
    expect(db.saveDecisionDocument).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('the route itself refuses an unverified address, even if the session layer exposed it', async () => {
    // Defense in depth: load the router with a session layer that (wrongly) passes an unverified address
    let isolatedRoutes: any
    jest.isolateModules(() => {
      jest.doMock('../../src/middleware/auth', () => ({
        AuthMiddleware: class {
          authenticate = (req: any, _res: any, next: any) => { req.user = { id: 3, role: 'MANAGER', address: DELEGATE, addressVerified: false }; next() }
          requireRole = () => (_req: any, _res: any, next: any) => next()
        }
      }))
      isolatedRoutes = require('../../src/routes/decisions').default
    })
    const client = new CoorReGateClient('https://mirror.test', GATE, fetchMock as any)
    const isolated = express()
    isolated.use(express.json())
    isolated.use('/api/decisions', isolatedRoutes(db, { escrow, gate: { client, mandateId: MANDATE_ID, chainId: 296 }, now: () => NOW }))
    const res = await request(isolated).post('/api/decisions/call/17/5').send({ verdict: 'approve' })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('WALLET_NOT_VERIFIED')
    expect(db.saveDecisionDocument).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses when the mandate is revoked, expired, not started or unregistered', async () => {
    for (const patch of [{ revoked: true }, { validUntil: NOW - 1 }, { validFrom: NOW + 1 }, { registered: false }]) {
      Object.assign(gateState.mandate, { validFrom: NOW - 3600, validUntil: NOW + 86400, registered: true, revoked: false }, patch)
      const res = await call()
      expect(res.status).toBe(409)
      expect(res.body.code).toBe('MANDATE_NOT_ACTIVE')
    }
  })

  it('refuses a verdict the mandate does not allow', async () => {
    gateState.mandate.allowReject = false
    expect((await call('reject')).body.code).toBe('VERDICT_NOT_ALLOWED')
  })

  it('refuses an agreement outside the mandate scope', async () => {
    gateState.mandate.allAgreements = false
    expect((await call()).body.code).toBe('OUT_OF_SCOPE')
    gateState.inScope[0] = true
    expect((await call()).status).toBe(200)
  })

  it('refuses a period that is not awaiting a decision, or past its deadline', async () => {
    escrow.getPeriod.mockResolvedValueOnce({ state: 'BelowThreshold', auditHash: AUDIT, score: 40, scoreVersion: 1, approvalDeadline: 0 })
    expect((await call()).body.code).toBe('PERIOD_NOT_PENDING')
    escrow.getPeriod.mockResolvedValueOnce({ state: 'PendingApproval', auditHash: AUDIT, score: 82, scoreVersion: 1, approvalDeadline: NOW - 1 })
    expect((await call()).body.code).toBe('DEADLINE_PASSED')
  })

  it('hands nothing to the wallet when the simulation says the gate would revert, and names the reason', async () => {
    gateState.simulateRevert = 'SubmitterCannotDecide'
    const res = await call()
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ code: 'WOULD_REVERT', reason: 'SubmitterCannotDecide' })
    expect(db.saveDecisionDocument).not.toHaveBeenCalled()
  })

  it('fails closed when the gate is bound to another escrow (misconfiguration), without leaking details', async () => {
    gateState.boundEscrow = OTHER
    const res = await call()
    expect(res.status).toBe(500)
    expect(res.body.code).toBe('INTERNAL')
    expect(typeof res.body.requestId).toBe('string')
    expect(JSON.stringify(res.body)).not.toContain('COORRE_GATE_ADDRESS')
  })

  it('reports an unreadable ledger as 502 with a request id, and changes nothing', async () => {
    fetchMock.mockImplementation(async () => ({ status: 503, ok: false, json: async () => ({}) }))
    const res = await call()
    expect(res.status).toBe(502)
    expect(res.body.code).toBe('LEDGER_UNAVAILABLE')
    expect(db.saveDecisionDocument).not.toHaveBeenCalled()
  })

  it('validates ids and verdict', async () => {
    expect((await call('approve', MANAGER, '/api/decisions/call/x/5')).body.code).toBe('INVALID_ID')
    expect((await call('approve', MANAGER, '/api/decisions/call/17/-1')).body.code).toBe('INVALID_ID')
    expect((await call('maybe')).body.code).toBe('INVALID_VERDICT')
    expect((await call('approve', MANAGER, '/api/decisions/call/99/5')).body.code).toBe('AGREEMENT_NOT_FOUND')
  })

  it('refuses an agreement that is not linked on-chain', async () => {
    db.getAgreement.mockResolvedValueOnce({ id: 17, blockchain_id: null, is_active: true })
    expect((await call()).body.code).toBe('NOT_LINKED')
  })
})

describe('POST /api/decisions/confirm', () => {
  async function prepared() {
    const res = await call()
    return res.body.data.evidenceHash as string
  }

  it('settles the prepared document only from a matching DecisionAnchored event of this gate', async () => {
    const evidenceHash = await prepared()
    gateState.results[TX] = anchoredResult({ evidenceHash })
    const res = await confirm({ evidenceHash, transactionHash: TX })
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ status: 'anchored', transactionHash: TX, executedOnEscrow: true })
    expect(db.settleDecisionDocument).toHaveBeenCalledWith(evidenceHash, { status: 'anchored', transactionHash: TX, executedOnEscrow: true })
  })

  it('is idempotent: confirming again returns the settled state', async () => {
    const evidenceHash = await prepared()
    gateState.results[TX] = anchoredResult({ evidenceHash })
    await confirm({ evidenceHash, transactionHash: TX })
    const again = await confirm({ evidenceHash, transactionHash: '0x' + '99'.repeat(32) })
    expect(again.body.data).toMatchObject({ status: 'anchored', transactionHash: TX })
  })

  it('ignores an event with the right shape emitted by another contract (forged log)', async () => {
    const evidenceHash = await prepared()
    gateState.results[TX] = anchoredResult({ evidenceHash, from: OTHER })
    const res = await confirm({ evidenceHash, transactionHash: TX })
    expect(res.body.code).toBe('NOT_A_DECISION')
    expect(db.settleDecisionDocument).not.toHaveBeenCalled()
  })

  it('refuses a decision anchored for a different document, delegate or period', async () => {
    const evidenceHash = await prepared()
    for (const patch of [{ evidenceHash: 'cd'.repeat(32) }, { evidenceHash, delegate: OTHER }, { evidenceHash, periodId: 6 }]) {
      gateState.results[TX] = anchoredResult(patch)
      expect((await confirm({ evidenceHash, transactionHash: TX })).body.code).toBe('DECISION_MISMATCH')
    }
    expect(db.settleDecisionDocument).not.toHaveBeenCalled()
  })

  it('does not settle on a failed transaction, and asks to retry while the Mirror Node has not seen it', async () => {
    const evidenceHash = await prepared()
    expect((await confirm({ evidenceHash, transactionHash: TX })).body).toMatchObject({ code: 'NOT_VISIBLE_YET', retryAfterSeconds: 5 })
    gateState.results[TX] = { result: 'CONTRACT_REVERT_EXECUTED', logs: [] }
    expect((await confirm({ evidenceHash, transactionHash: TX })).body.code).toBe('TRANSACTION_FAILED')
    expect(db.settleDecisionDocument).not.toHaveBeenCalled()
  })

  it('validates input and refuses unknown documents and non-managers', async () => {
    expect((await confirm({ evidenceHash: 'x', transactionHash: TX })).body.code).toBe('INVALID_EVIDENCE_HASH')
    expect((await confirm({ evidenceHash: 'ab'.repeat(32), transactionHash: 'nope' })).body.code).toBe('INVALID_TRANSACTION_HASH')
    expect((await confirm({ evidenceHash: 'ab'.repeat(32), transactionHash: TX })).body.code).toBe('DECISION_NOT_FOUND')
    expect((await confirm({ evidenceHash: 'ab'.repeat(32), transactionHash: TX }, INVESTOR)).status).toBe(403)
  })
})

describe('never paid, never signed', () => {
  it('the decision routes only read through the Mirror Node and never touch the SDK service', async () => {
    const hedera = jest.requireMock('../../src/services/hedera')
    await call()
    expect(Object.keys(hedera.HederaService.prototype)).toHaveLength(0)
    for (const [url] of fetchMock.mock.calls) expect(String(url)).toMatch(/^https:\/\/mirror\.test\/api\/v1\/contracts\//)
  })
})
