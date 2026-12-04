import { describe, it, expect, beforeEach, afterEach } from '@jest/globals'
import { PrismaDatabase, getPrismaClient } from '../src/services/orm/prismaDatabase'
import { issuedBeforePasswordChange } from '../src/middleware/auth'

// The password change against the real SQLite schema: the column exists (migration applied) and the stored
// instant is the one the auth middleware compares token issue times with.
describe('password change (database)', () => {
  let database: PrismaDatabase

  beforeEach(async () => {
    process.env.DATABASE_URL = 'file:./data/test-db.sqlite'
    database = new PrismaDatabase()
    await database.initialize()
    const prisma = getPrismaClient()
    await prisma.$transaction([
      prisma.address_challenges.deleteMany(),
      prisma.payments.deleteMany(),
      prisma.investments.deleteMany(),
      prisma.batches.deleteMany(),
      prisma.agreements.deleteMany(),
      prisma.users.deleteMany()
    ])
  })

  afterEach(async () => {
    await database.close()
  })

  it('stamps password_changed_at, which ends tokens issued before it', async () => {
    const id = await database.createUser({ email: 'pw@db.test', name: 'P', password: 'old', role: 'PRODUCER', isActive: true })
    const fresh = await database.getUserById(id)
    expect(fresh!.password_changed_at).toBeNull()

    const changedAt = new Date('2026-11-20T12:00:00.000Z')
    await database.updateUserPassword(id, 'new', changedAt)
    const user = await database.getUserById(id)
    expect(user!.password).toBe('new')
    expect(user!.password_changed_at!.toISOString()).toBe(changedAt.toISOString())

    const changedSeconds = changedAt.getTime() / 1000
    expect(issuedBeforePasswordChange(changedSeconds - 1, user!.password_changed_at)).toBe(true)
    expect(issuedBeforePasswordChange(changedSeconds, user!.password_changed_at)).toBe(false)
  })
})
