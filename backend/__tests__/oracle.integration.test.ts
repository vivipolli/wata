import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals'
import request from 'supertest'
import express from 'express'
import { PrismaDatabase, getPrismaClient } from '../src/services/orm/prismaDatabase'
import oracleRoutes from '../src/routes/oracle'
import { AuthMiddleware } from '../src/middleware/auth'
import { createScoredBatch } from './helpers/scoredBatch'

declare const jest: any

// The HCS module builds an SDK client from the environment on import; these routes never publish
jest.mock('../src/services/hcs', () => ({ hcsService: {} }))

process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret-0123456789abcdef'

// Read routes of the oracle against the real SQLite schema, with batches stored the way the
// per-period oracle stores them and the escrow submission logged as 'score_period_submitted'.
describe('Oracle read routes (database)', () => {
  let app: express.Application
  let database: PrismaDatabase
  let authToken: string
  const TX = '0x' + 'cd'.repeat(48)

  beforeAll(async () => {
    process.env.DATABASE_URL = 'file:./data/test-db.sqlite'
    database = new PrismaDatabase()
    await database.initialize()
    app = express()
    app.use(express.json())
    app.use('/api/oracle', oracleRoutes(database, {} as any, { scorePeriod: { scorePeriod: jest.fn() } as any }))

    const email = 'oracle-manager@test.local'
    await getPrismaClient().users.deleteMany({ where: { email } })
    const userId = await database.createUser({ email, name: 'Oracle Manager', password: 'unused', role: 'MANAGER', isActive: true })
    authToken = new AuthMiddleware(database).generateToken({ id: userId, email, role: 'MANAGER' })
  })

  afterAll(async () => {
    await database.close()
  })

  beforeEach(async () => {
    const prisma = getPrismaClient()
    await prisma.$transaction([
      prisma.oracle_logs.deleteMany(),
      prisma.payments.deleteMany(),
      prisma.batches.deleteMany(),
      prisma.agreements.deleteMany()
    ])
  })

  async function seed() {
    const agreementId = await database.createAgreement({
      agreementHash: 'oracle-int-' + Date.now() + Math.random(), producerName: 'Produtor', producerAddress: '0x' + '11'.repeat(20), baseValue: 1, hectares: 1
    })
    const submitted = await createScoredBatch(database, { agreementId, auditHash: 'a1'.repeat(32), score: 82, readingsCount: 12 })
    await database.updateBatchStatus(submitted, 'submitted', new Date(), 4)
    await database.createOracleLog({ batchId: submitted, action: 'score_period_submitted', details: '{}', transactionHash: TX })
    const waiting = await createScoredBatch(database, { agreementId, auditHash: 'b2'.repeat(32), score: 64, readingsCount: 9 })
    return { agreementId, submitted, waiting }
  }
  const get = (path: string) => request(app).get(path).set('Authorization', `Bearer ${authToken}`)

  it('GET /batch/:id answers the summary with the submission hash and its logs', async () => {
    const { submitted } = await seed()
    const res = await get(`/api/oracle/batch/${submitted}`)
    expect(res.status).toBe(200)
    expect(res.body.data.batch).toMatchObject({ id: submitted, score: 82, score_version: 1, transaction_hash: TX, has_audit_document: true })
    expect(res.body.data.batch).not.toHaveProperty('audit_document')
    expect(res.body.data.logs).toHaveLength(1)
  })

  it('GET /batch/:id/audit-document serves the stored document', async () => {
    const { submitted } = await seed()
    const res = await get(`/api/oracle/batch/${submitted}/audit-document`)
    expect(res.status).toBe(200)
    expect(JSON.parse(res.body.data.document)).toEqual({ test: 'a1'.repeat(32) })
  })

  it('GET /batches/agreement/:id lists summaries, submitted or not', async () => {
    const { agreementId } = await seed()
    const res = await get(`/api/oracle/batches/agreement/${agreementId}`)
    expect(res.status).toBe(200)
    expect(res.body.data.map((b: any) => b.transaction_hash).sort()).toEqual([TX, null].sort())
  })

  it('GET /contract/:id/status counts unsubmitted batches as pending and averages per-period scores', async () => {
    const { agreementId } = await seed()
    const res = await get(`/api/oracle/contract/${agreementId}/status`)
    expect(res.status).toBe(200)
    expect(res.body.data.oracleStatus).toMatchObject({ totalBatches: 2, pendingBatches: 1, submittedBatches: 1, averageScore: 73 })
    expect(res.body.data.oracleStatus.recentLogs[0]).toMatchObject({ action: 'score_period_submitted', transactionHash: TX })
  })

  it('GET /stats counts pending batches and per-period submissions', async () => {
    await seed()
    const res = await get('/api/oracle/stats')
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ pendingBatches: 1, recentSubmissions: 1 })
  })

  it('GET /logs lists the oracle logs', async () => {
    await seed()
    const res = await get('/api/oracle/logs')
    expect(res.status).toBe(200)
    expect(res.body.data[0]).toMatchObject({ action: 'score_period_submitted', transaction_hash: TX })
  })

  it('answers 404 for a missing batch', async () => {
    expect((await get('/api/oracle/batch/999999')).status).toBe(404)
  })
})
