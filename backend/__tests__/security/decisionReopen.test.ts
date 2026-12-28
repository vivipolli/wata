/**
 * Reopening of a below-threshold period through the CoorRe mandate gate (escrow v3.2). The server mirrors the
 * rules of the contract before handing anything to the wallet, keeps the written reason (only its hash goes
 * on-chain) and reconciles the outcome only from a ReopenDecided event of this gate. It never signs or spends.
 * (Harness copied from the decision call test.)
 *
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
import fs from 'fs'
import path from 'path'
import { GATE_IFACE, buildReopenDocument, encodeReopen, jcs, sha256Hex } from '../../src/lib/coorreDecision'
import { MAX_REOPENINGS } from '../../src/services/escrow'

const GATE = '0x00000000000000000000000000000000000c0ffe'
const ESCROW = '0x0000000000000000000000000000000000aa8f45'
const DELEGATE = '0x3a64e56bc635ef3dcd716ae2580d632fd1f57efa'
const ORACLE = '0x00000000000000000000000000000000000a7ac1'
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
      case 'reopen':
        if (gateState.simulateRevert) {
          return json(400, { _status: { messages: [{ message: 'CONTRACT_REVERT_EXECUTED', data: GATE_IFACE.encodeErrorResult(gateState.simulateRevert, []) }] } })
        }
        return json(200, { result: '0x' })
    }
  }
  const m = url.match(/\/api\/v1\/contracts\/results\/(0x[0-9a-f]+)$/)
  if (m) {
    const r = gateState.results[m[1]]
    return r ? json(200, r) : json(404, { _status: { messages: [{ message: 'Not found' }] } })
  }
  throw new Error(`unexpected request ${url}`)
}

const REASON = 'Duas medições de março foram corrigidas pelo laboratório e o período precisa de novo score.'
function reopenedResult(doc: { evidenceHash: string; reasonHash?: string; delegate?: string; agreementId?: number; periodId?: number; from?: string; event?: string; executed?: boolean }) {
  const ev = GATE_IFACE.getEvent(doc.event ?? 'ReopenDecided')!
  const encoded = doc.event === 'DecisionAnchored' ? GATE_IFACE.encodeEventLog(ev, [
    MANDATE_ID, doc.agreementId ?? 0, doc.periodId ?? 5, '0x' + AUDIT, 1, doc.delegate ?? DELEGATE, 1, '0x' + doc.evidenceHash, NOW, true
  ]) : GATE_IFACE.encodeEventLog(ev, [
    MANDATE_ID, doc.agreementId ?? 0, doc.periodId ?? 5, '0x' + AUDIT, '0x' + (doc.reasonHash ?? sha256Hex(REASON)), doc.delegate ?? DELEGATE, '0x' + doc.evidenceHash, NOW, doc.executed ?? true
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
      stored[d.evidenceHash] ??= { evidence_hash: d.evidenceHash, verdict: d.verdict, reason_text: d.reasonText ?? null, reason_hash: d.reasonHash ?? null, status: 'prepared', delegate: d.delegate, mandate_id: d.mandateId, onchain_agreement_id: d.onchainAgreementId, period_id: d.periodId, transaction_hash: null, executed_on_escrow: null }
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
    getPeriod: jest.fn(async () => ({ state: 'BelowThreshold', auditHash: AUDIT, score: 40, scoreVersion: 1, approvalDeadline: 0, submitter: ORACLE })),
    getAgreement: jest.fn(async () => ({ active: true })),
    getReopenings: jest.fn(async () => 0),
    isPaused: jest.fn(async () => false)
  }
  gateState = {
    boundEscrow: ESCROW,
    mandate: { validFrom: NOW - 3600, validUntil: NOW + 86400, quorum: 1, allAgreements: true, allowApprove: false, allowReject: false, allowReview: true, registered: true, revoked: false },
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

const reopen = (reason: unknown = REASON, user: any = MANAGER, path = '/api/decisions/reopen/17/5') =>
  request(app).post(path).set('Authorization', `Bearer ${sign(user)}`).send({ reason })
const confirm = (body: object, user: any = MANAGER) =>
  request(app).post('/api/decisions/confirm').set('Authorization', `Bearer ${sign(user)}`).send(body)

describe('POST /api/decisions/reopen/:agreementId/:periodId', () => {
  it('prepares the exact gate reopen call for a delegate with the review power, and keeps the written reason', async () => {
    const res = await reopen()
    expect(res.status).toBe(200)
    const { document, evidenceHash, reasonHash } = buildReopenDocument({
      chainId: 296, escrow: ESCROW, agreementId: 0, periodId: 5, auditHash: AUDIT, score: 40, scoreVersion: 1, mandateId: MANDATE_ID, delegate: DELEGATE, reason: REASON
    })
    expect(res.body.data).toEqual({ to: GATE, data: encodeReopen(document, evidenceHash), evidenceHash, reasonHash, document })
    expect(evidenceHash).toBe(sha256Hex(jcs(res.body.data.document)))
    const simulation = gateState.calls.find(c => GATE_IFACE.parseTransaction({ data: c.data })!.name === 'reopen')
    expect(simulation).toEqual({ data: res.body.data.data, from: DELEGATE })
    expect(db.saveDecisionDocument).toHaveBeenCalledWith(expect.objectContaining({
      evidenceHash, verdict: 'reopen', delegate: DELEGATE, onchainAgreementId: 0, periodId: 5, createdBy: 3, reasonText: REASON, reasonHash
    }))
  })

  it('hashes the text exactly as sent (UTF-8 bytes, no trimming) and stores that text only in the evidence record', async () => {
    const VETOR = 'Duas medições de março foram corrigidas pelo laboratório.'
    const res = await reopen(VETOR)
    expect(res.body.data.reasonHash).toBe('fd6adf29415bda94779734e9ac1729f8194f0fde2d9c3a428ea505b84876bf8e')
    expect((await reopen(` ${VETOR} `)).body.data.reasonHash).toBe('623ad92b441afe8cd21bf9dec6875efafa12776380de91fb442720593926e196')
    expect(db.saveDecisionDocument).toHaveBeenLastCalledWith(expect.objectContaining({ reasonText: ` ${VETOR} ` }))
    // Neither the answer nor the document carry the text
    expect(JSON.stringify(res.body)).not.toContain('laboratório')
  })

  it('never writes the reason in a log, not even when the preparation fails', async () => {
    const logs: string[] = []
    const capture = (...a: unknown[]) => { logs.push(a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')) }
    ;(console.error as jest.Mock).mockImplementation(capture)
    const warn = jest.spyOn(console, 'warn').mockImplementation(capture)
    const info = jest.spyOn(console, 'log').mockImplementation(capture)
    fetchMock.mockImplementation(async () => ({ status: 503, ok: false, json: async () => ({}) }))
    expect((await reopen()).status).toBe(502)
    gateState.simulateRevert = null
    fetchMock.mockImplementation(fakeMirror)
    gateState.boundEscrow = OTHER
    expect((await reopen()).status).toBe(500)
    expect(logs.length).toBeGreaterThan(0)
    expect(logs.join('\n')).not.toContain('laboratório')
    warn.mockRestore(); info.mockRestore()
  })

  it('is restricted to MANAGER', async () => {
    expect((await reopen(REASON, INVESTOR)).status).toBe(403)
    expect((await request(app).post('/api/decisions/reopen/17/5').send({ reason: REASON })).status).toBe(401)
  })

  it.each([['', 'INVALID_REASON'], ['curto', 'INVALID_REASON'], ['   curto    ', 'INVALID_REASON'], ['x'.repeat(2001), 'INVALID_REASON'], [5, 'INVALID_REASON'], [null, 'INVALID_REASON']])(
    'refuses the reason %p before reading anything', async (reason, code) => {
      const res = await reopen(reason)
      expect(res.status).toBe(400)
      expect(res.body.code).toBe(code)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(db.saveDecisionDocument).not.toHaveBeenCalled()
    })

  it('validates the ids and the agreement', async () => {
    expect((await reopen(REASON, MANAGER, '/api/decisions/reopen/x/5')).body.code).toBe('INVALID_ID')
    expect((await reopen(REASON, MANAGER, '/api/decisions/reopen/99/5')).body.code).toBe('AGREEMENT_NOT_FOUND')
    db.getAgreement.mockResolvedValueOnce({ id: 17, blockchain_id: null, is_active: true })
    expect((await reopen()).body.code).toBe('NOT_LINKED')
  })

  it('refuses a manager whose wallet is not proven, or is not a human delegate of the mandate', async () => {
    users[3].address_verified_at = null
    expect((await reopen()).body.code).toBe('WALLET_NOT_VERIFIED')
    users[3].address_verified_at = VERIFIED_AT
    gateState.kinds[DELEGATE] = 2
    expect((await reopen()).body.code).toBe('NOT_A_DELEGATE')
    users[3].address = OTHER
    expect((await reopen()).body.code).toBe('NOT_A_DELEGATE')
    expect(db.saveDecisionDocument).not.toHaveBeenCalled()
  })

  it('refuses a mandate that is not active, one without the review power, and an agreement outside its scope', async () => {
    gateState.mandate.revoked = true
    expect((await reopen()).body.code).toBe('MANDATE_NOT_ACTIVE')
    gateState.mandate.revoked = false
    gateState.mandate.allowReview = false
    const res = await reopen()
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('VERDICT_NOT_ALLOWED')
    gateState.mandate.allowReview = true
    gateState.mandate.allAgreements = false
    expect((await reopen()).body.code).toBe('OUT_OF_SCOPE')
    gateState.inScope[0] = true
    expect((await reopen()).status).toBe(200)
  })

  it.each(['None', 'PendingApproval', 'Approved', 'Released', 'Rejected', 'InReview', 'ClosedNoPay', 'Reopened'])('refuses a period in state %s: only a score below the threshold is reopened', async (state) => {
    escrow.getPeriod.mockResolvedValueOnce({ state, auditHash: AUDIT, score: 40, scoreVersion: 1, approvalDeadline: 0, submitter: ORACLE })
    const res = await reopen()
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('PERIOD_NOT_BELOW_THRESHOLD')
    expect(db.saveDecisionDocument).not.toHaveBeenCalled()
  })

  it('refuses the account that submitted the score, as the contract does', async () => {
    escrow.getPeriod.mockResolvedValueOnce({ state: 'BelowThreshold', auditHash: AUDIT, score: 40, scoreVersion: 1, approvalDeadline: 0, submitter: DELEGATE })
    const res = await reopen()
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('SUBMITTER_CANNOT_REOPEN')
  })

  it('refuses a period already reopened the most the contract allows, but still lets the first and the last through', async () => {
    escrow.getReopenings.mockResolvedValueOnce(MAX_REOPENINGS)
    const res = await reopen()
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ code: 'REOPEN_LIMIT_REACHED', limit: MAX_REOPENINGS })
    escrow.getReopenings.mockResolvedValueOnce(MAX_REOPENINGS - 1)
    expect((await reopen()).status).toBe(200)
  })

  it('refuses an inactive agreement and a paused contract', async () => {
    escrow.getAgreement.mockResolvedValueOnce({ active: false })
    expect((await reopen()).body.code).toBe('AGREEMENT_INACTIVE')
    escrow.isPaused.mockResolvedValueOnce(true)
    const res = await reopen()
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('CONTRACT_PAUSED')
    expect(db.saveDecisionDocument).not.toHaveBeenCalled()
  })

  it('hands nothing to the wallet when the simulation says the gate would revert, and names the reason', async () => {
    gateState.simulateRevert = 'PeriodNotBelowThreshold'
    const res = await reopen()
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ code: 'WOULD_REVERT', reason: 'PeriodNotBelowThreshold' })
    expect(db.saveDecisionDocument).not.toHaveBeenCalled()
  })

  it('fails closed when the gate is bound to another escrow, and reports an unreadable ledger as 502', async () => {
    gateState.boundEscrow = OTHER
    expect((await reopen()).body.code).toBe('INTERNAL')
    gateState.boundEscrow = ESCROW
    fetchMock.mockImplementation(async () => ({ status: 503, ok: false, json: async () => ({}) }))
    const res = await reopen()
    expect(res.status).toBe(502)
    expect(res.body.code).toBe('LEDGER_UNAVAILABLE')
  })

  it('mirrors the contract limit MAX_REOPENINGS of the Solidity source', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'contracts', 'contracts', 'PESEscrowV3.sol'), 'utf8')
    expect(Number(/uint8 public constant MAX_REOPENINGS = (\d+);/.exec(source)![1])).toBe(MAX_REOPENINGS)
  })
})

describe('POST /api/decisions/confirm for a reopening', () => {
  async function prepared() {
    return (await reopen()).body.data as { evidenceHash: string; reasonHash: string }
  }

  it('settles the prepared reopening only from a matching ReopenDecided event of this gate', async () => {
    const { evidenceHash, reasonHash } = await prepared()
    gateState.results[TX] = reopenedResult({ evidenceHash, reasonHash })
    const res = await confirm({ evidenceHash, transactionHash: TX })
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ status: 'anchored', transactionHash: TX, executedOnEscrow: true })
    expect(db.settleDecisionDocument).toHaveBeenCalledWith(evidenceHash, { status: 'anchored', transactionHash: TX, executedOnEscrow: true })
  })

  it('records a vote that did not reach the quorum as anchored but not executed on the escrow', async () => {
    const { evidenceHash, reasonHash } = await prepared()
    gateState.results[TX] = reopenedResult({ evidenceHash, reasonHash, executed: false })
    const res = await confirm({ evidenceHash, transactionHash: TX })
    expect(res.body.data).toMatchObject({ status: 'anchored', executedOnEscrow: false })
  })

  it('ignores a forged log from another contract, and a decide event where a reopening was prepared', async () => {
    const { evidenceHash, reasonHash } = await prepared()
    gateState.results[TX] = reopenedResult({ evidenceHash, reasonHash, from: OTHER })
    expect((await confirm({ evidenceHash, transactionHash: TX })).body.code).toBe('NOT_A_DECISION')
    gateState.results[TX] = reopenedResult({ evidenceHash, reasonHash, event: 'DecisionAnchored' })
    expect((await confirm({ evidenceHash, transactionHash: TX })).body.code).toBe('NOT_A_DECISION')
    expect(db.settleDecisionDocument).not.toHaveBeenCalled()
  })

  it('refuses an event for another reason, document, delegate or period', async () => {
    const { evidenceHash, reasonHash } = await prepared()
    for (const patch of [{ reasonHash: 'ee'.repeat(32) }, { evidenceHash: 'cd'.repeat(32) }, { delegate: OTHER }, { periodId: 6 }]) {
      gateState.results[TX] = reopenedResult({ evidenceHash, reasonHash, ...patch })
      expect((await confirm({ evidenceHash, transactionHash: TX })).body.code).toBe('DECISION_MISMATCH')
    }
    expect(db.settleDecisionDocument).not.toHaveBeenCalled()
  })
})
