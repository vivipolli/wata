/**
 * Batch routes answer a summary: the audit document, the legacy HMAC signature and the legacy
 * turbidity fields stay out. The full document has its own route under the same access rule.
 * The escrow submission hash comes from the per-period oracle log (score_period_submitted).
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))
jest.mock('../../src/services/hedera', () => ({ HederaService: class {} }))
jest.mock('../../src/services/hcs', () => ({ hcsService: {} }))

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

import oracleRoutes from '../../src/routes/oracle'
import { toBatchSummary } from '../../src/routes/dto/batch'

const OWNER = '0x742d35cc6639c0532feb217f5e4b9af48bf9ba2a'
const USERS: Record<number, any> = {
  1: { id: 1, email: 'm@t', name: 'M', role: 'MANAGER', is_active: true },
  4: { id: 4, email: 'o@t', name: 'O', role: 'PRODUCER', is_active: true, address: '0x1111111111111111111111111111111111111111', address_verified_at: new Date(0) }
}
const token = (u: any) => jwt.sign({ userId: u.id, email: u.email, role: u.role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})

const BATCH = {
  id: 9, agreement_id: 17, audit_hash: 'ab'.repeat(32), oracle_signature: 'hmac-secret-ish', score: 77, readings_count: 12,
  average_turbidity: 3.2, median_turbidity: 3.1, outliers_detected: 0, validation_status: 'submitted',
  created_at: new Date('2026-10-25T00:00:00Z'), submitted_at: new Date('2026-10-25T00:01:00Z'), oracle_address: '0xabc',
  hcs_transaction_id: '0.0.1@1.2', hfs_file_id: null, period_id: 2, period_start: new Date('2025-01-01T00:00:00Z'),
  period_end: new Date('2025-12-31T23:59:59Z'), score_version: 1, audit_document: '{"measurements":[1,2,3]}'
}
const TX = '0x' + 'cd'.repeat(32)
let db: any
let app: express.Application

beforeEach(() => {
  db = {
    getUserById: jest.fn(async (id: number) => USERS[id] ?? null),
    getAgreement: jest.fn(async () => ({ id: 17, producer_address: OWNER })),
    getBatch: jest.fn(async (id: number) => (id === 9 ? BATCH : id === 10 ? { ...BATCH, id: 10, audit_document: null } : null)),
    getBatchesByAgreement: jest.fn(async () => [BATCH]),
    getOracleLogsByBatch: jest.fn(async () => [{ id: 1, batch_id: 9, action: 'score_period_submitted', transaction_hash: TX }]),
    getOracleLogForBatchAction: jest.fn(async (_b: number, action: string) => (action === 'score_period_submitted' ? { transaction_hash: TX } : null))
  }
  app = express()
  app.use('/api/oracle', oracleRoutes(db, {} as any, { scorePeriod: {} as any }))
})

const get = (path: string, u = USERS[1]) => request(app).get(path).set('Authorization', `Bearer ${token(u)}`)
const LEAKS = ['audit_document', 'oracle_signature', 'average_turbidity', 'median_turbidity', 'oracle_address']

describe('batch summaries', () => {
  it.each(['/api/oracle/batches/agreement/17', '/api/oracle/contract/17/batches', '/api/oracle/batch/9'])(
    '%s leaves the document and legacy fields out and carries the submission hash', async (path) => {
      const res = await get(path)
      expect(res.status).toBe(200)
      const text = JSON.stringify(res.body)
      for (const field of LEAKS) expect(text).not.toContain(`"${field}"`)
      expect(text).not.toContain('measurements')
      const data = res.body.data
      const summary = Array.isArray(data) ? data[0] : data.batches ? data.batches[0] : data.batch
      expect(summary.transaction_hash).toBe(TX)
      expect(summary.has_audit_document).toBe(true)
    })

  it('keeps every field the v2 detail reads', () => {
    const s = toBatchSummary(BATCH as any, TX)
    for (const f of ['id', 'agreement_id', 'audit_hash', 'score', 'validation_status', 'created_at', 'period_id', 'period_start', 'period_end', 'score_version', 'transaction_hash']) {
      expect(s).toHaveProperty(f)
    }
  })
})

describe('GET /api/oracle/batch/:id/audit-document', () => {
  it('serves the full document to a reader of the agreement', async () => {
    const res = await get('/api/oracle/batch/9/audit-document')
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ batchId: 9, auditHash: BATCH.audit_hash, document: BATCH.audit_document })
  })

  it('refuses a producer of another agreement', async () => {
    expect((await get('/api/oracle/batch/9/audit-document', USERS[4])).status).toBe(403)
  })

  it('answers 404 when the batch has no document and 400 for a bad id', async () => {
    expect((await get('/api/oracle/batch/10/audit-document')).status).toBe(404)
    expect((await get('/api/oracle/batch/x/audit-document')).status).toBe(400)
  })
})
