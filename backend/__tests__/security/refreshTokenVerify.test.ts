/**
 * Refresh-token verification answers "no session" only for token problems (invalid, expired, not
 * yet valid, wrong type); any other failure is a fault and must surface instead of looking like a
 * normal sign-out.
 */
import jwt from 'jsonwebtoken'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))
const SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = SECRET

import { AuthMiddleware } from '../../src/middleware/auth'

const sign = (payload: object, opts: jwt.SignOptions = {}) =>
  jwt.sign(payload, SECRET, { algorithm: 'HS256', issuer: 'wata-chain', audience: 'wata-users', expiresIn: '1h', ...opts })

describe('verifyRefreshToken', () => {
  const auth = new AuthMiddleware({} as any)
  afterEach(() => jest.restoreAllMocks())

  it('accepts a valid refresh token', () => {
    expect(auth.verifyRefreshToken(sign({ userId: 1, type: 'refresh' }))).toMatchObject({ userId: 1 })
  })

  it('answers null for an access token, a bad signature and an expired token', () => {
    expect(auth.verifyRefreshToken(sign({ userId: 1, type: 'access' }))).toBeNull()
    expect(auth.verifyRefreshToken(sign({ userId: 1, type: 'refresh' }) + 'x')).toBeNull()
    expect(auth.verifyRefreshToken(sign({ userId: 1, type: 'refresh' }, { expiresIn: -10 }))).toBeNull()
  })

  it('rethrows an unexpected failure instead of treating it as a token problem', () => {
    jest.spyOn(jwt, 'verify').mockImplementation(() => { throw new TypeError('crypto backend failed') })
    expect(() => auth.verifyRefreshToken('anything')).toThrow('crypto backend failed')
  })
})
