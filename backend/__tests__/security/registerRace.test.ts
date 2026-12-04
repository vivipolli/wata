process.env.JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.BCRYPT_SALT_ROUNDS = '4'
import { AuthService } from '../../src/services/auth'

// Two sign-ups with the same email at the same time: both pass the "already exists" check, and the database's
// unique index refuses the second. That refusal is the same answer as a known email, not a 500.
describe('AuthService.register with a concurrent duplicate', () => {
  const db = (createUser: () => Promise<number>) => ({
    getUserByEmail: async () => null, createUser, getUserById: async () => null,
  }) as never

  it('answers "already exists" when the unique index refuses the insert', async () => {
    const service = new AuthService(db(async () => { throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }) }))
    await expect(service.register({ email: 'a@b.c', name: 'A', password: 'Senha-forte-1', role: 'PRODUCER' }))
      .resolves.toEqual({ success: false, error: 'User with this email already exists' })
  })

  it('still lets any other database failure reach the route as an error', async () => {
    const service = new AuthService(db(async () => { throw Object.assign(new Error('disk I/O error'), { code: 'P1001' }) }))
    await expect(service.register({ email: 'a@b.c', name: 'A', password: 'Senha-forte-1', role: 'PRODUCER' })).rejects.toThrow('disk I/O error')
  })
})
