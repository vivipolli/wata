/**
 * POST /api/oracle/score-period answers every outcome with a stable code the manager screen can tell
 * apart: invalid input, not ready, overlap, ledger failure (with the request id, never the internal
 * detail) and the two successes (submitted on-chain or no score, nothing on-chain).
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

import oracleRoutes from '../../src/routes/oracle'
import { ScorePeriodError } from '../../src/services/scorePeriod'

const MANAGER = { id: 3, email: 'manager@test.local', name: 'Manager', role: 'MANAGER', is_active: true }
const token = jwt.sign({ userId: 3, email: MANAGER.email, role: 'MANAGER' }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})

describe('POST /api/oracle/score-period', () => {
  let scorePeriod: jest.Mock
  let previewPeriod: jest.Mock
  let app: express.Application
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    scorePeriod = jest.fn()
    previewPeriod = jest.fn()
    app = express()
    app.use(express.json())
    app.use('/api/oracle', oracleRoutes({ getUserById: async (id: number) => (id === 3 ? MANAGER : null) } as any, {} as any, { scorePeriod: { scorePeriod, previewPeriod } as any }))
  })
  afterEach(() => jest.restoreAllMocks())
  const post = (body: object) => request(app).post('/api/oracle/score-period').set('Authorization', `Bearer ${token}`).send(body)
  const BODY = { agreementId: 1, from: '2025-01-01', to: '2025-03-31' }

  it('passes the period id of a reopening to the oracle, and refuses one that is not a whole number', async () => {
    scorePeriod.mockResolvedValueOnce({ status: 'submitted' })
    expect((await post({ ...BODY, reopenPeriodId: 7 })).status).toBe(201)
    expect(scorePeriod).toHaveBeenCalledWith(1, expect.any(Date), expect.any(Date), expect.any(Function), undefined, 7)
    for (const bad of [-1, 1.5, '7', null]) {
      const res = await post({ ...BODY, reopenPeriodId: bad })
      expect(res.status).toBe(400)
      expect(res.body.data).toEqual({ code: 'INVALID_PERIOD' })
    }
    expect(scorePeriod).toHaveBeenCalledTimes(1)
  })

  it.each([['NOT_REOPENED', 409], ['PERIOD_MISMATCH', 409], ['NO_CHANGE', 409]] as const)('answers %s with its status and code', async (code, status) => {
    scorePeriod.mockRejectedValueOnce(new ScorePeriodError(code, 'message for the user'))
    const res = await post({ ...BODY, reopenPeriodId: 7 })
    expect(res.status).toBe(status)
    expect(res.body.data).toEqual({ code })
  })

  it('rejects malformed input with INVALID_PERIOD before scoring', async () => {
    const res = await post({ agreementId: '1', from: '2025-01-01', to: 'x' })
    expect(res.status).toBe(400)
    expect(res.body.data).toEqual({ code: 'INVALID_PERIOD' })
    expect(scorePeriod).not.toHaveBeenCalled()
  })

  it.each([
    { from: '2025-02-01', to: '2025-02-31' },
    { from: '2025-02-29', to: '2025-03-31' },
    { from: '2025-01-01T24:00', to: '2025-03-31' }
  ])('refuses a date that does not exist instead of rolling it over (%o)', async (dates) => {
    const res = await post({ agreementId: 1, ...dates })
    expect(res.status).toBe(400)
    expect(res.body.data).toEqual({ code: 'INVALID_PERIOD' })
    expect(scorePeriod).not.toHaveBeenCalled()
  })

  it.each([['NOT_READY', 409], ['OVERLAP', 409], ['NOT_FOUND', 404], ['INVALID_PERIOD', 400]] as const)('answers %s with its status and code', async (code, status) => {
    scorePeriod.mockRejectedValueOnce(new ScorePeriodError(code, 'message for the user'))
    const res = await post(BODY)
    expect(res.status).toBe(status)
    expect(res.body.data).toEqual({ code })
  })

  it('answers a ledger failure with 502, code LEDGER and the request id, never the internal detail', async () => {
    scorePeriod.mockRejectedValueOnce(new ScorePeriodError('LEDGER', 'Escrow submission failed', new Error('INSUFFICIENT_PAYER_BALANCE at 0.0.1234')))
    const res = await post(BODY)
    expect(res.status).toBe(502)
    expect(res.body.data).toEqual({ code: 'LEDGER' })
    expect(typeof res.body.requestId).toBe('string')
    expect(JSON.stringify(res.body)).not.toMatch(/INSUFFICIENT|0\.0\.1234/)
  })

  it('answers an unexpected error with 500 and code INTERNAL', async () => {
    scorePeriod.mockRejectedValueOnce(new Error('db down'))
    const res = await post(BODY)
    expect(res.status).toBe(500)
    expect(res.body.data).toEqual({ code: 'INTERNAL' })
  })

  it('answers 201 when submitted and 200 when there is no score', async () => {
    scorePeriod.mockResolvedValueOnce({ status: 'submitted', batchId: 4, periodId: 4 })
    expect((await post(BODY)).status).toBe(201)
    scorePeriod.mockResolvedValueOnce({ status: 'no_score', report: {} })
    const res = await post(BODY)
    expect(res.status).toBe(200)
    expect(res.body.data.status).toBe('no_score')
  })

  const preview = (body: object) => request(app).post('/api/oracle/score-period/preview').set('Authorization', `Bearer ${token}`).send(body)

  it('previews for free on its own route: scores only and never submits', async () => {
    previewPeriod.mockResolvedValueOnce({ status: 'preview', measurements: 12, report: { onchainScore: 81 } })
    const res = await preview(BODY)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ status: 'preview', measurements: 12, report: { onchainScore: 81 } })
    expect(scorePeriod).not.toHaveBeenCalled()
  })

  // A client that still sends a preview flag to the paid route must never get a paid submission
  it.each([true, 'true', false])('refuses a preview flag (%p) on the paid route, so it never submits', async (flag) => {
    const res = await post({ ...BODY, preview: flag })
    expect(res.status).toBe(400)
    expect(scorePeriod).not.toHaveBeenCalled()
    expect(previewPeriod).not.toHaveBeenCalled()
  })

  it('answers preview refusals with the same codes', async () => {
    previewPeriod.mockRejectedValueOnce(new ScorePeriodError('NOT_READY', 'needs a station'))
    const res = await preview(BODY)
    expect(res.status).toBe(409)
    expect(res.body.data).toEqual({ code: 'NOT_READY' })
  })
})
