import { describe, it, expect, beforeEach, afterEach } from '@jest/globals'
import { PrismaDatabase, getPrismaClient } from '../src/services/orm/prismaDatabase'

// A period of an agreement is scored once: overlapping periods are refused; the same unsubmitted
// period (same audit hash) can be resumed.
describe('Score period reservation', () => {
  let database: PrismaDatabase
  let agreementId: number

  beforeEach(async () => {
    process.env.DATABASE_URL = 'file:./data/test-db.sqlite'
    database = new PrismaDatabase()
    await database.initialize()
    const prisma = getPrismaClient()
    await prisma.$transaction([prisma.payments.deleteMany(), prisma.oracle_logs.deleteMany(), prisma.batches.deleteMany(), prisma.agreements.deleteMany()])
    agreementId = await database.createAgreement({ agreementHash: 'sp-' + Date.now(), producerName: 'P', producerAddress: '0x' + '11'.repeat(20), baseValue: 1, hectares: 1 })
  })

  afterEach(async () => {
    await database.close()
  })

  const period = (from: string, to: string, hash: string) => ({
    agreementId, auditHash: hash, score: 0.9, readingsCount: 10, periodStart: new Date(from), periodEnd: new Date(to),
    scoreVersion: 1, auditDocument: '{}'
  })

  it('creates a batch with the period, rule version and audit document, without turbidity', async () => {
    const result = await database.reserveScoreBatch(period('2024-01-01', '2024-12-31', 'a'.repeat(64)))
    expect(result).toMatchObject({ resumed: false })
    const batch = await database.getBatch((result as any).batchId)
    expect(batch).toMatchObject({ score_version: 1, audit_document: '{}', average_turbidity: null, validation_status: 'validated' })
  })

  it('refuses an overlapping period and allows an adjacent one', async () => {
    const first: any = await database.reserveScoreBatch(period('2024-01-01', '2024-12-31', 'a'.repeat(64)))
    await expect(database.reserveScoreBatch(period('2024-06-01', '2025-05-31', 'b'.repeat(64)))).resolves.toEqual({ overlap: first.batchId })
    await expect(database.reserveScoreBatch(period('2025-01-01', '2025-12-31', 'c'.repeat(64)))).resolves.toMatchObject({ resumed: false })
  })

  it('resumes the same unsubmitted period, but never one already submitted', async () => {
    const first: any = await database.reserveScoreBatch(period('2024-01-01', '2024-12-31', 'a'.repeat(64)))
    await expect(database.reserveScoreBatch(period('2024-01-01', '2024-12-31', 'a'.repeat(64)))).resolves.toEqual({ batchId: first.batchId, resumed: true })
    await database.updateBatchStatus(first.batchId, 'submitted', new Date(), first.batchId)
    await expect(database.reserveScoreBatch(period('2024-01-01', '2024-12-31', 'a'.repeat(64)))).resolves.toEqual({ overlap: first.batchId })
  })

  describe('a score for a period the manager reopened', () => {
    // The first score of 2024 is on-chain as period 7 and was below the threshold
    async function submittedPeriod() {
      const first: any = await database.reserveScoreBatch(period('2024-01-01', '2024-12-31', 'a'.repeat(64)))
      await database.updateBatchStatus(first.batchId, 'submitted', new Date(), 7)
      return first.batchId as number
    }

    it('gets a new batch for the same dates and period id, which the overlap rule refuses without the reopening', async () => {
      const old = await submittedPeriod()
      await expect(database.reserveScoreBatch(period('2024-01-01', '2024-12-31', 'b'.repeat(64)))).resolves.toEqual({ overlap: old })
      const fresh: any = await database.reserveScoreBatch({ ...period('2024-01-01', '2024-12-31', 'b'.repeat(64)), reopenPeriodId: 7 })
      expect(fresh).toMatchObject({ resumed: false })
      expect(fresh.batchId).not.toBe(old)
    })

    it('refuses the same audit hash: nothing changed in the measurements and the contract never takes a hash twice', async () => {
      const old = await submittedPeriod()
      await expect(database.reserveScoreBatch({ ...period('2024-01-01', '2024-12-31', 'a'.repeat(64)), reopenPeriodId: 7 })).resolves.toEqual({ unchanged: old })
    })

    it('still refuses a different period that overlaps, and a reopening that names another period id', async () => {
      await submittedPeriod()
      const other: any = await database.reserveScoreBatch(period('2025-01-01', '2025-12-31', 'c'.repeat(64)))
      await database.updateBatchStatus(other.batchId, 'submitted', new Date(), 8)
      await expect(database.reserveScoreBatch({ ...period('2024-07-01', '2025-06-30', 'd'.repeat(64)), reopenPeriodId: 7 })).resolves.toEqual({ overlap: other.batchId })
      await expect(database.reserveScoreBatch({ ...period('2024-01-01', '2024-12-31', 'e'.repeat(64)), reopenPeriodId: 9 })).resolves.toMatchObject({ overlap: expect.any(Number) })
    })

    it('resumes the unsubmitted new batch of the reopening', async () => {
      await submittedPeriod()
      const fresh: any = await database.reserveScoreBatch({ ...period('2024-01-01', '2024-12-31', 'b'.repeat(64)), reopenPeriodId: 7 })
      await expect(database.reserveScoreBatch({ ...period('2024-01-01', '2024-12-31', 'b'.repeat(64)), reopenPeriodId: 7 })).resolves.toEqual({ batchId: fresh.batchId, resumed: true })
    })

    it('never resumes the pending batch of a reopening as a period of its own, whatever the order of the rows', async () => {
      const pending: any = await database.reserveScoreBatch(period('2024-01-01', '2024-12-31', 'b'.repeat(64)))
      const scored = await getPrismaClient().batches.create({ data: {
        agreement_id: agreementId, audit_hash: 'a'.repeat(64), score: 0.4, readings_count: 10, validation_status: 'submitted', period_id: 7,
        period_start: new Date('2024-01-01'), period_end: new Date('2024-12-31'), score_version: 1, audit_document: '{}'
      } })
      // Without the reopening, resuming it would open a second on-chain period over the same dates
      await expect(database.reserveScoreBatch(period('2024-01-01', '2024-12-31', 'b'.repeat(64)))).resolves.toEqual({ overlap: scored.id })
      await expect(database.reserveScoreBatch({ ...period('2024-01-01', '2024-12-31', 'b'.repeat(64)), reopenPeriodId: 7 }))
        .resolves.toEqual({ batchId: pending.batchId, resumed: true })
    })

    it('finds the batch of a period by its on-chain id', async () => {
      const old = await submittedPeriod()
      expect((await database.getBatchOfPeriod(agreementId, 7))?.id).toBe(old)
      expect(await database.getBatchOfPeriod(agreementId, 99)).toBeNull()
    })
  })
})
