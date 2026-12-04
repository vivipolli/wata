import { describe, it, expect, beforeEach, afterEach } from '@jest/globals'
import { PrismaDatabase, getPrismaClient } from '../src/services/orm/prismaDatabase'
import { WalletAddressError } from '../src/services/walletAddress'

// The wallet link against the real SQLite schema: a challenge is consumed once even under
// concurrency, an address belongs to one account, and an address used by agreements is locked.
describe('wallet address link (database)', () => {
  let database: PrismaDatabase
  let userId: number
  const now = new Date('2026-10-31T12:00:00.000Z')
  const later = new Date(now.getTime() + 5 * 60 * 1000)
  const A = '0x00000000000000000000000000000000000000a1'
  const B = '0x00000000000000000000000000000000000000b2'

  async function challenge(nonce: string, address = A, user = userId, expiresAt = later) {
    await database.createAddressChallenge({ userId: user, address, nonce, message: 'm', expiresAt, now })
  }
  async function code(p: Promise<unknown>) {
    try { await p } catch (e) { if (e instanceof WalletAddressError) return e.code; throw e }
    return 'OK'
  }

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
    userId = await database.createUser({ email: 'p@db.test', name: 'P', password: 'x', role: 'PRODUCER', isActive: true })
  })

  afterEach(async () => {
    await database.close()
  })

  it('stores the address lowercase with a verification time', async () => {
    await challenge('1'.repeat(64))
    await database.linkVerifiedAddress({ userId, nonce: '1'.repeat(64), address: A, now })
    const user = await database.getUserById(userId)
    expect(user!.address).toBe(A)
    expect(user!.address_verified_at!.toISOString()).toBe(now.toISOString())
  })

  it('consumes a challenge exactly once under concurrent links', async () => {
    await challenge('2'.repeat(64))
    const results = await Promise.all([1, 2, 3].map(() => code(database.linkVerifiedAddress({ userId, nonce: '2'.repeat(64), address: A, now }))))
    expect(results.filter(r => r === 'OK')).toHaveLength(1)
    expect(results.filter(r => r === 'NONCE_INVALID')).toHaveLength(2)
  })

  it('refuses an expired challenge and one for another address', async () => {
    await challenge('3'.repeat(64), A, userId, new Date(now.getTime() - 1))
    expect(await code(database.linkVerifiedAddress({ userId, nonce: '3'.repeat(64), address: A, now }))).toBe('NONCE_INVALID')
    await challenge('4'.repeat(64), A)
    expect(await code(database.linkVerifiedAddress({ userId, nonce: '4'.repeat(64), address: B, now }))).toBe('NONCE_INVALID')
  })

  it('refuses an address that already belongs to another account, without consuming the challenge', async () => {
    const other = await database.createUser({ email: 'o@db.test', name: 'O', password: 'x', role: 'PRODUCER', isActive: true })
    await challenge('5'.repeat(64), A, other)
    await database.linkVerifiedAddress({ userId: other, nonce: '5'.repeat(64), address: A, now })
    await challenge('6'.repeat(64), A)
    expect(await code(database.linkVerifiedAddress({ userId, nonce: '6'.repeat(64), address: A, now }))).toBe('ADDRESS_IN_USE')
    const c = await database.findAddressChallenge('6'.repeat(64))
    expect(c!.used_at).toBeNull()
  })

  it('locks a current address used by an agreement, in any letter case', async () => {
    await challenge('7'.repeat(64), A)
    await database.linkVerifiedAddress({ userId, nonce: '7'.repeat(64), address: A, now })
    await database.createAgreement({ agreementHash: 'lock-' + Date.now(), producerName: 'P', producerAddress: A.toUpperCase().replace('0X', '0x'), baseValue: 1, hectares: 1 })
    await challenge('8'.repeat(64), B)
    expect(await code(database.linkVerifiedAddress({ userId, nonce: '8'.repeat(64), address: B, now }))).toBe('ADDRESS_LOCKED')
    expect((await database.getUserById(userId))!.address).toBe(A)
  })

  it('lets the user re-prove the same locked address', async () => {
    await challenge('9'.repeat(64), A)
    await database.linkVerifiedAddress({ userId, nonce: '9'.repeat(64), address: A, now })
    await database.createAgreement({ agreementHash: 'same-' + Date.now(), producerName: 'P', producerAddress: A, baseValue: 1, hectares: 1 })
    await challenge('a'.repeat(64), A)
    expect(await code(database.linkVerifiedAddress({ userId, nonce: 'a'.repeat(64), address: A, now }))).toBe('OK')
  })

  it('replaces the unused challenges of a user when a new one is issued', async () => {
    await challenge('b'.repeat(64))
    await challenge('c'.repeat(64))
    expect(await database.findAddressChallenge('b'.repeat(64))).toBeNull()
    expect(await database.findAddressChallenge('c'.repeat(64))).not.toBeNull()
  })
})
