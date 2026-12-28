import type { PrismaDatabase } from '../../src/services/orm/prismaDatabase'

// Each call scores a different day, so batches of one agreement never overlap
let day = 0

/** Stores a batch the way the per-period oracle does (reserveScoreBatch), for database tests. */
export async function createScoredBatch(
  database: PrismaDatabase,
  input: { agreementId: number; auditHash: string; score: number; readingsCount: number }
): Promise<number> {
  const periodStart = new Date(Date.UTC(2024, 0, 1) + day++ * 24 * 60 * 60 * 1000)
  const periodEnd = new Date(periodStart.getTime() + 24 * 60 * 60 * 1000 - 1)
  const reserved = await database.reserveScoreBatch({
    ...input, periodStart, periodEnd, scoreVersion: 1, auditDocument: JSON.stringify({ test: input.auditHash })
  })
  if (!('batchId' in reserved)) throw new Error(`test batch overlaps batch ${'overlap' in reserved ? reserved.overlap : reserved.unchanged}`)
  return reserved.batchId
}
