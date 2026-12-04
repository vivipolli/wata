import bcrypt from 'bcrypt'
import crypto from 'crypto'
import jwt from 'jsonwebtoken'
import { PrismaDatabase } from './orm/prismaDatabase'
import { AuthMiddleware, issuedBeforePasswordChange } from '../middleware/auth'

export interface LoginCredentials {
  email: string
  password: string
}

export interface RegisterData {
  email: string
  name: string
  password: string
  role: string
}

export interface AuthResponse {
  success: boolean
  user?: {
    id: number
    email: string
    name: string
    role: string
    address?: string
  }
  token?: string
  refreshToken?: string
  // When the refresh token (and so its cookie) expires
  refreshExpiresAt?: Date
  // Machine-readable reason of a refused refresh (REFRESH_RACE, REFRESH_REUSE, ...)
  code?: string
  error?: string
}

// A rotated refresh token presented again this soon is a concurrent refresh from another tab of the same
// browser (both requests left with the old cookie), not a stolen copy: it is refused without ending the session.
export const REFRESH_RACE_GRACE_MS = 10_000

export class AuthService {
  private database: PrismaDatabase
  private authMiddleware: AuthMiddleware
  private saltRounds: number

  constructor(database: PrismaDatabase) {
    this.database = database
    this.authMiddleware = new AuthMiddleware(database)
    this.saltRounds = parseInt(process.env.BCRYPT_SALT_ROUNDS || '12')
  }

  private dummyHash: Promise<string> | null = null

  // A hash with this service's cost, compared against when the email is unknown (never matches a login)
  private unknownUserHash(): Promise<string> {
    if (!this.dummyHash) this.dummyHash = bcrypt.hash(crypto.randomBytes(32).toString('hex'), this.saltRounds)
    return this.dummyHash
  }

  /**
   * Register a new user
   */
  async register(userData: RegisterData): Promise<AuthResponse> {
    // Unexpected failures (database, hashing) propagate: the route logs them with the request id and answers 500
    // Check if user already exists
    const existingUser = await this.database.getUserByEmail(userData.email)
    if (existingUser) {
      return {
        success: false,
        error: 'User with this email already exists'
      }
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(userData.password, this.saltRounds)

    // Create user in database. Two sign-ups with the same email at once both pass the check above; the unique
    // index refuses the second (Prisma P2002), which gets the same answer as an email that already existed.
    let userId: number
    try {
      userId = await this.database.createUser({
        email: userData.email,
        name: userData.name,
        password: hashedPassword,
        role: userData.role,
        isActive: true,
        createdAt: new Date()
      })
    } catch (error) {
      if ((error as { code?: unknown })?.code === 'P2002') return { success: false, error: 'User with this email already exists' }
      throw error
    }

    // Get created user
    const user = await this.database.getUserById(userId)
    if (!user) {
      return {
        success: false,
        error: 'Failed to create user'
      }
    }

    // A sign-in starts a new refresh session family
    const { token, refreshToken, refreshExpiresAt } = await this.issueSession(user)

    return {
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        address: user.address
      },
      token,
      refreshToken,
      refreshExpiresAt
    }
  }

  /**
   * Login user
   */
  async login(credentials: LoginCredentials): Promise<AuthResponse> {
    // Unexpected failures (database, hashing) propagate: the route logs them with the request id and answers 500
    // Get user by email
    const user = await this.database.getUserByEmail(credentials.email)
    if (!user) {
      // Same bcrypt work as a known email, so the answer time does not tell which emails have accounts
      await bcrypt.compare(credentials.password, await this.unknownUserHash())
      return {
        success: false,
        error: 'Invalid email or password'
      }
    }

    // The password is checked first: only someone who knows it learns that the account is deactivated
    const isPasswordValid = await bcrypt.compare(credentials.password, user.password)
    if (!isPasswordValid) {
      return {
        success: false,
        error: 'Invalid email or password'
      }
    }

    if (!user.is_active) {
      return {
        success: false,
        error: 'Account is deactivated'
      }
    }

    // Update last login
    await this.database.updateUserLastLogin(user.id)

    // A sign-in starts a new refresh session family
    const { token, refreshToken, refreshExpiresAt } = await this.issueSession(user)

    return {
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        address: user.address
      },
      token,
      refreshToken,
      refreshExpiresAt
    }
  }

  /**
   * Refresh access token
   */
  async refreshToken(refreshToken: string, now: Date = new Date()): Promise<AuthResponse> {
    // Unexpected failures (database, hashing) propagate: the route logs them with the request id and answers 500
    const decoded = this.authMiddleware.verifyRefreshToken(refreshToken)
    // Refresh tokens issued before rotation existed carry no jti or family: refused, the user signs in again
    if (!decoded || typeof decoded.jti !== 'string' || typeof decoded.fam !== 'string') {
      return { success: false, code: 'INVALID', error: 'Invalid refresh token' }
    }

    // Get user from database
    const user = await this.database.getUserById(decoded.userId)
    if (!user || !user.is_active) {
      return { success: false, code: 'INVALID', error: 'User not found or inactive' }
    }
    if (issuedBeforePasswordChange(decoded.iat, user.password_changed_at)) {
      return { success: false, code: 'REVOKED', error: 'Session ended by a password change' }
    }

    const next = this.newRefreshToken(user, decoded.fam)
    const outcome = await this.database.rotateRefreshSession({ jti: decoded.jti, next: { jti: next.jti, expiresAt: next.expiresAt }, now })
    const row = outcome.row
    if (!row || row.family_id !== decoded.fam || row.user_id !== user.id) {
      return { success: false, code: 'INVALID', error: 'Invalid refresh token' }
    }
    if (!outcome.rotated) {
      if (row.revoked_at) return { success: false, code: 'REVOKED', error: 'Session ended' }
      if (row.rotated_at) {
        if (now.getTime() - row.rotated_at.getTime() <= REFRESH_RACE_GRACE_MS) {
          return { success: false, code: 'REFRESH_RACE', error: 'This refresh token was just replaced; retry with the current one' }
        }
        // A rotated token used again: someone holds a copy. The whole family ends, the thief's copy included.
        await this.database.revokeRefreshFamily(decoded.fam, 'reuse', now)
        return { success: false, code: 'REFRESH_REUSE', error: 'Refresh token reuse detected; the session was ended' }
      }
      return { success: false, code: 'EXPIRED', error: 'Session expired' }
    }

    return {
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        address: user.address
      },
      token: this.authMiddleware.generateToken({ id: user.id, email: user.email, role: user.role }, decoded.fam),
      refreshToken: next.token,
      refreshExpiresAt: next.expiresAt
    }
  }

  /** Ends the refresh session family of this token on the server (sign-out). An unusable token ends nothing. */
  async logout(refreshToken: string | null, now: Date = new Date()): Promise<void> {
    const decoded = refreshToken ? this.authMiddleware.verifyRefreshToken(refreshToken) : null
    if (decoded && typeof decoded.fam === 'string') await this.database.revokeRefreshFamily(decoded.fam, 'logout', now)
  }

  // A refresh token for a family, with the id and expiry the database row needs
  private newRefreshToken(user: { id: number; email: string }, familyId: string) {
    const jti = crypto.randomUUID()
    const token = this.authMiddleware.generateRefreshToken({ id: user.id, email: user.email }, { jti, familyId })
    const exp = (jwt.decode(token) as { exp?: number } | null)?.exp
    if (typeof exp !== 'number') throw new Error('The refresh token was signed without an expiry')
    return { jti, token, expiresAt: new Date(exp * 1000) }
  }

  // New family: its first refresh token is stored before any token leaves the server
  private async issueSession(user: { id: number; email: string; role: string }) {
    const familyId = crypto.randomUUID()
    const refresh = this.newRefreshToken(user, familyId)
    await this.database.createRefreshSession({ jti: refresh.jti, familyId, userId: user.id, expiresAt: refresh.expiresAt })
    return {
      token: this.authMiddleware.generateToken({ id: user.id, email: user.email, role: user.role }, familyId),
      refreshToken: refresh.token,
      refreshExpiresAt: refresh.expiresAt
    }
  }

  /**
   * Change user password
   */
  async changePassword(userId: number, currentPassword: string, newPassword: string): Promise<AuthResponse> {
    // Unexpected failures (database, hashing) propagate: the route logs them with the request id and answers 500
    // Get user
    const user = await this.database.getUserById(userId)
    if (!user) {
      return {
        success: false,
        error: 'User not found'
      }
    }

    // Verify current password
    const isCurrentPasswordValid = await bcrypt.compare(currentPassword, user.password)
    if (!isCurrentPasswordValid) {
      return {
        success: false,
        error: 'Current password is incorrect'
      }
    }

    // Hash new password
    const hashedNewPassword = await bcrypt.hash(newPassword, this.saltRounds)

    // Update password in database; this ends every session issued before now (other devices included):
    // tokens older than the change are refused, and every refresh family of the user is revoked
    const now = new Date()
    await this.database.updateUserPassword(userId, hashedNewPassword, now)
    await this.database.revokeUserRefreshSessions(userId, 'password_change', now)

    // The caller keeps its session in a new family
    return { success: true, ...(await this.issueSession(user)) }
  }

  /**
   * Get user profile
   */
  async getUserProfile(userId: number): Promise<AuthResponse> {
    // Unexpected failures (database, hashing) propagate: the route logs them with the request id and answers 500
    const user = await this.database.getUserById(userId)
    if (!user) {
      return {
        success: false,
        error: 'User not found'
      }
    }

    return {
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        address: user.address
      }
    }
  }

  /**
   * Get auth middleware instance
   */
  getAuthMiddleware(): AuthMiddleware {
    return this.authMiddleware
  }
}
