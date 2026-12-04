import { describe, it, expect, beforeEach, afterEach } from '@jest/globals'
import { PrismaDatabase, getPrismaClient } from '../src/services/orm/prismaDatabase'

// Refresh sessions against the real SQLite schema: the migration exists, a token is consumed once even when
// two requests race, and revocation covers the whole family and every family of a user.
describe('refresh sessions (database)', () => {
  let database: PrismaDatabase
  let userId: number
  const now = new Date('2026-11-20T12:00:00.000Z')
  const later = new Date(now.getTime() + 7 * 24 * 3600 * 1000)

  beforeEach(async () => {
    process.env.DATABASE_URL = 'file:./data/test-db.sqlite'
    database = new PrismaDatabase()
    await database.initialize()
    const prisma = getPrismaClient()
    await prisma.$transaction([
      prisma.refresh_sessions.deleteMany(),
      prisma.address_challenges.deleteMany(),
      prisma.payments.deleteMany(),
      prisma.investments.deleteMany(),
      prisma.batches.deleteMany(),
      prisma.agreements.deleteMany(),
      prisma.users.deleteMany()
    ])
    userId = await database.createUser({ email: 'rs@db.test', name: 'R', password: 'x', role: 'INVESTOR', isActive: true })
  })

  afterEach(async () => {
    await database.close()
  })

  it('consumes a token once, even when two refreshes race', async () => {
    await database.createRefreshSession({ jti: 'a', familyId: 'f1', userId, expiresAt: later })
    const [x, y] = await Promise.all([
      database.rotateRefreshSession({ jti: 'a', next: { jti: 'b1', expiresAt: later }, now }),
      database.rotateRefreshSession({ jti: 'a', next: { jti: 'b2', expiresAt: later }, now })
    ])
    expect([x.rotated, y.rotated].filter(Boolean)).toHaveLength(1)
    const rows = await getPrismaClient().refresh_sessions.findMany({ where: { family_id: 'f1' } })
    expect(rows).toHaveLength(2)
    expect(rows.find(r => r.jti === 'a')!.rotated_at!.toISOString()).toBe(now.toISOString())
  })

  it('does not consume an expired or revoked token', async () => {
    await database.createRefreshSession({ jti: 'old', familyId: 'f2', userId, expiresAt: new Date(now.getTime() - 1) })
    expect((await database.rotateRefreshSession({ jti: 'old', next: { jti: 'n1', expiresAt: later }, now })).rotated).toBe(false)
    await database.createRefreshSession({ jti: 'r', familyId: 'f3', userId, expiresAt: later })
    expect(await database.revokeRefreshFamily('f3', 'logout', now)).toBe(1)
    expect(await database.isRefreshFamilyRevoked('f3')).toBe(true)
    const outcome = await database.rotateRefreshSession({ jti: 'r', next: { jti: 'n2', expiresAt: later }, now })
    expect(outcome.rotated).toBe(false)
    expect(outcome.row!.revoked_reason).toBe('logout')
  })

  it('revokes every family of a user and leaves other users alone', async () => {
    const other = await database.createUser({ email: 'o@db.test', name: 'O', password: 'x', role: 'INVESTOR', isActive: true })
    await database.createRefreshSession({ jti: 'u1', familyId: 'fa', userId, expiresAt: later })
    await database.createRefreshSession({ jti: 'u2', familyId: 'fb', userId, expiresAt: later })
    await database.createRefreshSession({ jti: 'o1', familyId: 'fo', userId: other, expiresAt: later })
    expect(await database.revokeUserRefreshSessions(userId, 'password_change', now)).toBe(2)
    expect(await database.isRefreshFamilyRevoked('fa')).toBe(true)
    expect(await database.isRefreshFamilyRevoked('fb')).toBe(true)
    expect(await database.isRefreshFamilyRevoked('fo')).toBe(false)
  })
})
