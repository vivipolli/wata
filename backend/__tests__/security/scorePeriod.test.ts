/**
 * Period score from measurements (F3c). The oracle scores an agreement's station over a period with
 * the pilot rule, keeps a canonical audit document whose SHA-256 goes on-chain, and never scores the
 * same data twice: overlapping periods of one agreement are refused, and only a period that was not
 * submitted yet can be retried. No score means nothing goes on-chain.
 */
import crypto from 'crypto'

// The HFS/HCS modules build SDK clients from the environment on import (route test below)
jest.mock('../../src/services/hcs', () => ({ hcsService: {} }))
import fs from 'fs'
import path from 'path'
import { ScorePeriodOracle, ScorePeriodError } from '../../src/services/scorePeriod'
import { PILOT_RULE } from '../../src/score/rules'
import { ineaRowsToMeasurementInputs } from '../../src/score/inea'

// Real RH-VIII measurements (MC0002, 2024) from the INEA fixture, shaped as stored rows
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'inea-rh8-pilot.json'), 'utf8')).rows
const stored = ineaRowsToMeasurementInputs(
  fixture.filter((r: any) => r.estacao === '00RJ04MC0002' && r.data.startsWith('2024')).map((r: any, i: number) => ({ ...r, aba: '2024', linha: String(i) })),
  'b930b9e0'
).map((m, i) => ({
  id: i + 1, station_code: m.stationCode, parameter: m.parameter, value: m.value, unit: m.unit,
  qualifier: m.qualifier, sampled_at: new Date(m.sampledAt), source: m.source, source_ref: m.sourceRef
}))

const FROM = new Date('2024-01-01T00:00:00Z')
const TO = new Date('2024-12-31T23:59:59Z')
const TX_ID = '0.0.1013@1700000000.000000001'
const TX_HASH = '0x' + 'cd'.repeat(48)

let db: any
let escrow: any
let audit: any
let oracle: ScorePeriodOracle
let logFailure: jest.Mock

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  db = {
    getAgreement: jest.fn(async () => ({ id: 1, blockchain_id: 0, station_code: 'MC0002', producer_address: '0x' + '11'.repeat(20) })),
    getMeasurements: jest.fn(async () => stored),
    reserveScoreBatch: jest.fn(async () => ({ batchId: 21, resumed: false })),
    updateBatchStatus: jest.fn(async () => undefined),
    createOracleLog: jest.fn(async () => 1),
    attachBatchLedgerReferences: jest.fn(async () => undefined),
    getOracleLogForBatchAction: jest.fn(async () => null)
  }
  escrow = {
    submitBatch: jest.fn(async (_input: unknown, onPrepared?: (id: string) => Promise<void>) => {
      if (onPrepared) await onPrepared(TX_ID)
      return { transactionId: TX_ID, transactionHash: TX_HASH, state: 'Approved' }
    }),
    getPeriod: jest.fn(async () => ({ state: 'None', auditHash: '00'.repeat(32), score: 0, scoreVersion: 0, approvalDeadline: 0 })),
    transactionOutcome: jest.fn(async () => ({ status: 'not_found' }))
  }
  audit = { publishAuditRecord: jest.fn(async () => '0.0.7@1.2') }
  oracle = new ScorePeriodOracle(db, () => escrow, async () => audit)
  logFailure = jest.fn()
})

afterEach(() => jest.restoreAllMocks())

describe('ScorePeriodOracle.previewPeriod', () => {
  it('gives the same score as the submission without reserving a batch or touching the ledger', async () => {
    const preview: any = await oracle.previewPeriod(1, FROM, TO)
    expect(preview.status).toBe('preview')
    expect(preview.measurements).toBe(stored.length)
    expect(db.reserveScoreBatch).not.toHaveBeenCalled()
    expect(escrow.submitBatch).not.toHaveBeenCalled()
    expect(audit.publishAuditRecord).not.toHaveBeenCalled()
    const submitted: any = await oracle.scorePeriod(1, FROM, TO, logFailure)
    expect(preview.report.onchainScore).toBe(submitted.onchainScore)
  })

  it('refuses a preview with the same checks as the submission', async () => {
    db.getAgreement.mockResolvedValueOnce({ id: 1, blockchain_id: null, station_code: 'MC0002' })
    await expect(oracle.previewPeriod(1, FROM, TO)).rejects.toMatchObject({ code: 'NOT_READY' })
    await expect(oracle.previewPeriod(1, TO, FROM)).rejects.toMatchObject({ code: 'INVALID_PERIOD' })
  })
})

describe('ScorePeriodOracle.scorePeriod', () => {
  it('scores the station period with the pilot rule and submits it with the rule version', async () => {
    const outcome = await oracle.scorePeriod(1, FROM, TO, logFailure)

    expect(db.getMeasurements).toHaveBeenCalledWith('MC0002', FROM, TO)
    expect(outcome).toMatchObject({ status: 'submitted', batchId: 21, periodId: 21, transactionId: TX_ID })
    const submitted = escrow.submitBatch.mock.calls[0][0]
    expect(submitted).toMatchObject({ agreementId: 0, periodId: 21, scoreVersion: PILOT_RULE.version })
    expect(submitted.score).toBe((outcome as any).onchainScore)
    expect(db.updateBatchStatus).toHaveBeenCalledWith(21, 'submitted', expect.any(Date), 21)
  })

  it('puts on-chain the SHA-256 of the stored canonical audit document', async () => {
    const outcome: any = await oracle.scorePeriod(1, FROM, TO, logFailure)

    const reserved = db.reserveScoreBatch.mock.calls[0][0]
    const digest = crypto.createHash('sha256').update(reserved.auditDocument).digest('hex')
    expect(reserved.auditHash).toBe(digest)
    expect(escrow.submitBatch.mock.calls[0][0].auditHash).toBe(digest)
    expect(outcome.auditHash).toBe(digest)

    const document = JSON.parse(reserved.auditDocument)
    expect(document).toMatchObject({ agreementId: 1, onchainAgreementId: 0, station: 'MC0002', rule: { version: 1 } })
    expect(document.measurements).toHaveLength(stored.length)
    expect(document.measurements[0]).toMatchObject({ ref: expect.stringContaining('xlsx:b930b9e0') })
    expect(reserved).toMatchObject({ agreementId: 1, periodStart: FROM, periodEnd: TO, scoreVersion: 1, readingsCount: stored.length })
  })

  it('gives the same audit hash for the same measurements in any order', async () => {
    await oracle.scorePeriod(1, FROM, TO, logFailure)
    db.getMeasurements.mockResolvedValueOnce([...stored].reverse())
    await oracle.scorePeriod(1, FROM, TO, logFailure)
    expect(db.reserveScoreBatch.mock.calls[1][0].auditHash).toBe(db.reserveScoreBatch.mock.calls[0][0].auditHash)
  })

  it('sends nothing on-chain when the period has no score', async () => {
    db.getMeasurements.mockResolvedValueOnce(stored.filter((m: any) => m.parameter !== 'nitrato_mg_L_N'))

    const outcome: any = await oracle.scorePeriod(1, FROM, TO, logFailure)

    expect(outcome.status).toBe('no_score')
    expect(outcome.report.status).toBe('insufficient_coverage')
    expect(db.reserveScoreBatch).not.toHaveBeenCalled()
    expect(escrow.submitBatch).not.toHaveBeenCalled()
  })

  it('refuses a period overlapping another period of the agreement', async () => {
    db.reserveScoreBatch.mockResolvedValueOnce({ overlap: 9 })
    await expect(oracle.scorePeriod(1, FROM, TO, logFailure)).rejects.toMatchObject({ code: 'OVERLAP' })
    expect(escrow.submitBatch).not.toHaveBeenCalled()
  })

  it.each([
    ['agreement without a station', { id: 1, blockchain_id: 0, station_code: null }],
    ['agreement not linked on-chain', { id: 1, blockchain_id: null, station_code: 'MC0002' }]
  ])('refuses an %s', async (_label, agreement) => {
    db.getAgreement.mockResolvedValueOnce(agreement)
    await expect(oracle.scorePeriod(1, FROM, TO, logFailure)).rejects.toMatchObject({ code: 'NOT_READY' })
    expect(db.getMeasurements).not.toHaveBeenCalled()
  })

  it('refuses an inverted period', async () => {
    await expect(oracle.scorePeriod(1, TO, FROM, logFailure)).rejects.toBeInstanceOf(ScorePeriodError)
    expect(db.getMeasurements).not.toHaveBeenCalled()
  })

  it('leaves the batch unsubmitted when the escrow call fails, so the same period can be retried', async () => {
    escrow.submitBatch.mockRejectedValueOnce(new Error('CONTRACT_REVERT_EXECUTED'))
    await expect(oracle.scorePeriod(1, FROM, TO, logFailure)).rejects.toMatchObject({ code: 'LEDGER' })
    expect(db.updateBatchStatus).not.toHaveBeenCalled()
  })

  it('publishes the audit hash to HCS without undoing the submission when HCS fails', async () => {
    await oracle.scorePeriod(1, FROM, TO, logFailure)
    expect(audit.publishAuditRecord).toHaveBeenCalledWith(expect.objectContaining({ batchId: 21, auditHash: expect.any(String), transactionHash: TX_HASH }))
    expect(db.attachBatchLedgerReferences).toHaveBeenCalledWith(21, { hcsTransactionId: '0.0.7@1.2' })

    audit.publishAuditRecord.mockRejectedValueOnce(new Error('hcs down'))
    await expect(oracle.scorePeriod(1, FROM, TO, logFailure)).resolves.toMatchObject({ status: 'submitted', hcsPublished: false })
    // The failure goes to the request logger (request id), never to a bare console line or nowhere
    expect(logFailure).toHaveBeenCalledWith(expect.stringContaining('hcs'), expect.objectContaining({ message: 'hcs down' }))
    expect(console.error).not.toHaveBeenCalled()
  })

  it('records the transaction id before sending, so a lost outcome can be found on the ledger', async () => {
    await oracle.scorePeriod(1, FROM, TO, logFailure)
    expect(db.createOracleLog).toHaveBeenCalledWith({ batchId: 21, action: 'score_period_prepared', details: JSON.stringify({ transactionId: TX_ID }) })
  })
})

describe('ScorePeriodOracle.scorePeriod for a period the manager reopened', () => {
  const REOPENED = { state: 'Reopened', auditHash: 'aa'.repeat(32), score: 40, scoreVersion: 1, approvalDeadline: 0 }
  const OLD_BATCH = { id: 4, period_id: 7, period_start: FROM, period_end: TO }
  beforeEach(() => {
    escrow.getPeriod.mockResolvedValue(REOPENED)
    db.getBatchOfPeriod = jest.fn(async () => OLD_BATCH)
  })

  it('submits the new score to the same on-chain period id, not to the id of the new batch', async () => {
    const out: any = await oracle.scorePeriod(1, FROM, TO, logFailure, Date.now, 7)
    expect(out.status).toBe('submitted')
    expect(out.periodId).toBe(7)
    expect(escrow.submitBatch).toHaveBeenCalledWith(expect.objectContaining({ agreementId: 0, periodId: 7 }), expect.any(Function))
    expect(db.reserveScoreBatch).toHaveBeenCalledWith(expect.objectContaining({ reopenPeriodId: 7 }))
    expect(db.updateBatchStatus).toHaveBeenCalledWith(21, 'submitted', expect.any(Date), 7)
  })

  it('refuses when the period is not Reopened on-chain, before reserving anything', async () => {
    escrow.getPeriod.mockResolvedValue({ ...REOPENED, state: 'BelowThreshold' })
    await expect(oracle.scorePeriod(1, FROM, TO, logFailure, Date.now, 7)).rejects.toMatchObject({ code: 'NOT_REOPENED' })
    expect(db.reserveScoreBatch).not.toHaveBeenCalled()
    expect(escrow.submitBatch).not.toHaveBeenCalled()
  })

  it('refuses dates other than those of the period being reopened', async () => {
    db.getBatchOfPeriod.mockResolvedValue({ ...OLD_BATCH, period_end: new Date('2024-06-30T00:00:00Z') })
    await expect(oracle.scorePeriod(1, FROM, TO, logFailure, Date.now, 7)).rejects.toMatchObject({ code: 'PERIOD_MISMATCH' })
    expect(db.reserveScoreBatch).not.toHaveBeenCalled()
  })

  it('refuses a period id that has no batch of this agreement', async () => {
    db.getBatchOfPeriod.mockResolvedValue(null)
    await expect(oracle.scorePeriod(1, FROM, TO, logFailure, Date.now, 7)).rejects.toMatchObject({ code: 'PERIOD_MISMATCH' })
  })

  it('says nothing changed when the measurements give the audit hash already on-chain', async () => {
    db.reserveScoreBatch.mockResolvedValue({ unchanged: 4 })
    await expect(oracle.scorePeriod(1, FROM, TO, logFailure, Date.now, 7)).rejects.toMatchObject({ code: 'NO_CHANGE' })
    expect(escrow.submitBatch).not.toHaveBeenCalled()
  })

  it('stops with LEDGER and reserves nothing when the period cannot be read', async () => {
    escrow.getPeriod.mockRejectedValue(new Error('mirror down'))
    await expect(oracle.scorePeriod(1, FROM, TO, logFailure, Date.now, 7)).rejects.toMatchObject({ code: 'LEDGER' })
    expect(db.reserveScoreBatch).not.toHaveBeenCalled()
  })

  it('a resumed new batch is sent again when the period still holds the old score', async () => {
    db.reserveScoreBatch.mockResolvedValue({ batchId: 22, resumed: true })
    const out: any = await oracle.scorePeriod(1, FROM, TO, logFailure, Date.now, 7)
    expect(out.status).toBe('submitted')
    expect(out.reconciled).toBe(false)
    expect(escrow.submitBatch).toHaveBeenCalledTimes(1)
  })

  it('without a reopening the id of the batch is still the period id', async () => {
    escrow.getPeriod.mockResolvedValue({ state: 'None', auditHash: '00'.repeat(32), score: 0, scoreVersion: 0, approvalDeadline: 0 })
    const out: any = await oracle.scorePeriod(1, FROM, TO, logFailure)
    expect(out.periodId).toBe(21)
    expect(db.reserveScoreBatch).toHaveBeenCalledWith(expect.not.objectContaining({ reopenPeriodId: expect.anything() }))
  })
})

describe('ScorePeriodOracle.scorePeriod after a lost outcome', () => {
  const NOW = 1_800_000_000_000
  const preparedLog = (id: string) => ({ details: JSON.stringify({ transactionId: id }) })
  const hashOf = () => db.reserveScoreBatch.mock.calls[0][0].auditHash

  beforeEach(() => {
    db.reserveScoreBatch.mockResolvedValue({ batchId: 21, resumed: true })
  })

  it('reconciles a period already on-chain with this audit hash instead of sending it again', async () => {
    db.getOracleLogForBatchAction.mockResolvedValue(preparedLog(TX_ID))
    escrow.transactionOutcome.mockResolvedValue({ status: 'success', transactionHash: TX_HASH })
    escrow.getPeriod.mockImplementation(async () => ({ state: 'PendingApproval', auditHash: hashOf(), score: 80, scoreVersion: 1, approvalDeadline: 1 }))

    const outcome: any = await oracle.scorePeriod(1, FROM, TO, logFailure, () => NOW)

    expect(escrow.submitBatch).not.toHaveBeenCalled()
    expect(escrow.getPeriod).toHaveBeenCalledWith(0, 21)
    expect(outcome).toMatchObject({ status: 'submitted', reconciled: true, transactionId: TX_ID, transactionHash: TX_HASH, onchainState: 'PendingApproval' })
    expect(db.updateBatchStatus).toHaveBeenCalledWith(21, 'submitted', expect.any(Date), 21)
    expect(db.createOracleLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'score_period_reconciled', transactionHash: TX_HASH }))
  })

  it('refuses when the on-chain period carries another audit hash', async () => {
    escrow.getPeriod.mockResolvedValue({ state: 'Approved', auditHash: 'ab'.repeat(32), score: 80, scoreVersion: 1, approvalDeadline: 0 })
    await expect(oracle.scorePeriod(1, FROM, TO, logFailure, () => NOW)).rejects.toMatchObject({ code: 'LEDGER_MISMATCH' })
    expect(escrow.submitBatch).not.toHaveBeenCalled()
    expect(db.updateBatchStatus).not.toHaveBeenCalled()
  })

  it('does not resend while the earlier transaction may still reach consensus', async () => {
    db.getOracleLogForBatchAction.mockResolvedValue(preparedLog('0.0.1013@1800000000.000000001'))
    await expect(oracle.scorePeriod(1, FROM, TO, logFailure, () => NOW + 60_000)).rejects.toMatchObject({ code: 'OUTCOME_PENDING' })
    expect(escrow.submitBatch).not.toHaveBeenCalled()
  })

  it('sends again only when the period is certainly not on-chain', async () => {
    db.getOracleLogForBatchAction.mockResolvedValue(preparedLog('0.0.1013@1700000000.000000001'))
    const outcome: any = await oracle.scorePeriod(1, FROM, TO, logFailure, () => NOW)
    expect(escrow.getPeriod).toHaveBeenCalled()
    expect(escrow.submitBatch).toHaveBeenCalledTimes(1)
    expect(outcome).toMatchObject({ status: 'submitted', reconciled: false })
  })

  it('stops with LEDGER and sends nothing when the period cannot be read', async () => {
    escrow.getPeriod.mockRejectedValue(new Error('mirror down'))
    await expect(oracle.scorePeriod(1, FROM, TO, logFailure, () => NOW)).rejects.toMatchObject({ code: 'LEDGER' })
    expect(escrow.submitBatch).not.toHaveBeenCalled()
  })

  it('a fresh reservation never reads the ledger first', async () => {
    db.reserveScoreBatch.mockResolvedValue({ batchId: 21, resumed: false })
    await oracle.scorePeriod(1, FROM, TO, logFailure, () => NOW)
    expect(escrow.getPeriod).not.toHaveBeenCalled()
  })
})

describe('POST /api/oracle/score-period', () => {
  const express = require('express')
  const request = require('supertest')
  const jwt = require('jsonwebtoken')
  const SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
  process.env.JWT_SECRET = SECRET
  const MANAGER = { id: 3, email: 'm@test.local', name: 'M', role: 'MANAGER', is_active: true }
  const token = jwt.sign({ userId: 3, email: MANAGER.email, role: 'MANAGER' }, SECRET, { algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users' })
  let service: any
  let app: any

  beforeEach(() => {
    const oracleRoutes = require('../../src/routes/oracle').default
    service = { scorePeriod: jest.fn(async () => ({ status: 'submitted', batchId: 21 })) }
    app = express()
    app.use(express.json())
    app.use('/api/oracle', oracleRoutes({ getUserById: async (id: number) => (id === 3 ? MANAGER : null) }, {}, { scorePeriod: service }))
  })

  const post = (body: object) => request(app).post('/api/oracle/score-period').set('Authorization', `Bearer ${token}`).send(body)

  it('scores the period and answers 201 when it was submitted, 200 when there is no score', async () => {
    expect((await post({ agreementId: 1, from: '2024-01-01', to: '2024-12-31' })).status).toBe(201)
    expect(service.scorePeriod).toHaveBeenCalledWith(1, new Date('2024-01-01'), new Date('2024-12-31'), expect.any(Function))
    service.scorePeriod.mockResolvedValueOnce({ status: 'no_score', report: {} })
    expect((await post({ agreementId: 1, from: '2024-01-01', to: '2024-12-31' })).status).toBe(200)
  })

  it.each([
    ['OVERLAP', 409], ['NOT_READY', 409], ['NOT_FOUND', 404], ['INVALID_PERIOD', 400], ['LEDGER', 502],
    ['LEDGER_MISMATCH', 409], ['OUTCOME_PENDING', 409]
  ])('maps %s to HTTP %s', async (code, status) => {
    service.scorePeriod.mockRejectedValueOnce(new ScorePeriodError(code as any, 'x'))
    expect((await post({ agreementId: 1, from: '2024-01-01', to: '2024-12-31' })).status).toBe(status)
  })

  it('logs a failure that did not stop the submission under the request id of the answer', async () => {
    service.scorePeriod.mockImplementationOnce(async (_a: number, _f: Date, _t: Date, log: (c: string, e: unknown) => void) => {
      log('oracle.scorePeriod.hcs batch 21', new Error('hcs down'))
      return { status: 'submitted', batchId: 21, hcsPublished: false }
    })
    const lines: string[] = []
    ;(console.error as jest.Mock).mockImplementation((line: string) => { lines.push(line) })
    const res = await post({ agreementId: 1, from: '2024-01-01', to: '2024-12-31' })
    expect(res.status).toBe(201)
    expect(res.body.data.hcsPublished).toBe(false)
    const logged = JSON.parse(lines[0])
    expect(logged).toMatchObject({ level: 'error', requestId: res.headers['x-request-id'], context: 'oracle.scorePeriod.hcs batch 21' })
  })

  it('rejects a malformed body before scoring', async () => {
    expect((await post({ agreementId: '1', from: '2024-01-01', to: '2024-12-31' })).status).toBe(400)
    expect((await post({ agreementId: 1, from: '01/01/2024', to: '2024-12-31' })).status).toBe(400)
    expect(service.scorePeriod).not.toHaveBeenCalled()
  })
})
