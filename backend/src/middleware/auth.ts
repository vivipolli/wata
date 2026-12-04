import { Request, Response, NextFunction } from 'express'
import jwt from 'jsonwebtoken'
import { PrismaDatabase } from '../services/orm/prismaDatabase'
import { requestIdOf, sendServerError } from '../utils/serverError'

interface AuthRequest extends Request {
  user?: {
    id: number
    email: string
    name: string
    role: string
    // Present only when proven by a wallet signature (address_verified_at set)
    address?: string
    addressVerified: boolean
  }
}

interface JwtPayload {
  userId: number
  email: string
  role?: string
  type?: 'refresh'
  // Refresh session family (access and refresh tokens) and refresh token id (refresh tokens)
  fam?: string
  jti?: string
  iat: number
  exp: number
}

const JWT_ISSUER = 'wata-chain'
const JWT_AUDIENCE = 'wata-users'
const JWT_ALGORITHM: jwt.Algorithm = 'HS256'
const MIN_JWT_SECRET_LENGTH = 32

/**
 * True when the token was issued before the user's last password change, so it no longer opens a session.
 * iat has one-second precision: a token issued in the same second as the change is still accepted, which is
 * what lets the change-password answer carry fresh tokens.
 */
export function issuedBeforePasswordChange(issuedAtSeconds: number | undefined, passwordChangedAt: Date | string | null | undefined): boolean {
  if (passwordChangedAt == null) return false
  const changedSeconds = Math.floor(new Date(passwordChangedAt).getTime() / 1000)
  if (!Number.isFinite(changedSeconds)) throw new Error('password_changed_at is not a valid date')
  // A token without iat cannot be placed in time: it predates nothing and is refused
  if (typeof issuedAtSeconds !== 'number') return true
  return issuedAtSeconds < changedSeconds
}

/**
 * Reads JWT_SECRET from the environment and refuses to start without a strong value.
 * There is intentionally no fallback: a default secret committed to the repo would let
 * anyone forge tokens.
 */
export function loadJwtSecret(): string {
  const secret = process.env.JWT_SECRET
  if (!secret || secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET must be set and at least ${MIN_JWT_SECRET_LENGTH} characters long`
    )
  }
  return secret
}

export class AuthMiddleware {
  private database: PrismaDatabase
  private jwtSecret: string

  constructor(database: PrismaDatabase) {
    this.database = database
    this.jwtSecret = loadJwtSecret()
  }

  /**
   * Middleware to authenticate JWT tokens
   */
  authenticate = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const authHeader = req.headers.authorization
      
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        res.status(401).json({
          success: false,
          error: 'Access token required'
        })
        return
      }

      const token = authHeader.substring(7) // Remove 'Bearer ' prefix
      
      // Verify JWT token
      const decoded = jwt.verify(token, this.jwtSecret, {
        algorithms: [JWT_ALGORITHM],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE
      }) as JwtPayload

      // Refresh tokens must only be accepted by the refresh endpoint
      if (decoded.type === 'refresh') {
        res.status(401).json({
          success: false,
          error: 'Invalid token'
        })
        return
      }
      
      // Get user from database to ensure they still exist and are active
      const user = await this.database.getUserById(decoded.userId)
      
      if (!user || !user.is_active) {
        res.status(401).json({
          success: false,
          error: 'Invalid token - user not found or inactive'
        })
        return
      }

      // A password change ends every session opened before it
      if (issuedBeforePasswordChange(decoded.iat, user.password_changed_at)) {
        res.status(401).json({
          success: false,
          error: 'Session ended by a password change'
        })
        return
      }

      // A session ended on the server (sign-out, reuse of a refresh token, password change) ends its access
      // tokens too. Tokens without a family (operator scripts) are not tied to a refresh session.
      if (decoded.fam !== undefined && await this.database.isRefreshFamilyRevoked(decoded.fam)) {
        res.status(401).json({
          success: false,
          error: 'Session ended'
        })
        return
      }

      // SECURITY CHECK: Verify email matches between token and database
      if (user.email !== decoded.email) {
        // No e-mail addresses in logs: the user id is enough to investigate.
        console.error(JSON.stringify({ level: 'warn', event: 'token_email_mismatch', userId: decoded.userId, requestId: res.locals.requestId }))
        res.status(401).json({
          success: false,
          error: 'Token email does not match database user'
        })
        return
      }

      // Attach user info to request
      req.user = {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        address: user.address && user.address_verified_at ? user.address : undefined,
        addressVerified: Boolean(user.address && user.address_verified_at)
      }

      next()
    } catch (error) {
      // TokenExpiredError extends JsonWebTokenError, so it is tested first or it is never told apart
      if (error instanceof jwt.TokenExpiredError) {
        res.status(401).json({
          success: false,
          error: 'Token expired'
        })
      } else if (error instanceof jwt.JsonWebTokenError) {
        res.status(401).json({
          success: false,
          error: 'Invalid token'
        })
      } else {
        // The full error goes to the server log under the request id; the client gets that id only
        sendServerError(res, error, 'Authentication failed', 'auth.middleware')
      }
    }
  }

  /**
   * Middleware to check if user has required role
   */
  requireRole = (requiredRoles: string | string[]) => {
    return (req: AuthRequest, res: Response, next: NextFunction): void => {
      if (!req.user) {
        res.status(401).json({
          success: false,
          error: 'Authentication required'
        })
        return
      }

      const userRole = req.user.role
      const roles = Array.isArray(requiredRoles) ? requiredRoles : [requiredRoles]

      if (!roles.includes(userRole)) {
        // The authorization policy (which roles a route needs) is not echoed to the caller (OWASP: no
        // policy detail in error answers); it goes to the server log under the request id the client gets.
        const requestId = requestIdOf(res)
        console.warn(JSON.stringify({
          level: 'warn', requestId, context: 'auth.forbiddenRole', time: new Date().toISOString(),
          route: `${req.method} ${req.baseUrl}${req.path}`, userId: req.user.id, required: roles, current: userRole
        }))
        res.status(403).json({ success: false, error: 'Insufficient permissions', code: 'FORBIDDEN_ROLE', requestId })
        return
      }

      next()
    }
  }

  /**
   * Middleware to check if user is producer
   */
  requireProducer = (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: 'Authentication required'
      })
      return
    }

    if (req.user.role !== 'PRODUCER') {
      res.status(403).json({
        success: false,
        error: 'Producer access required'
      })
      return
    }

    next()
  }

  /**
   * Middleware to check if user is investor
   */
  requireInvestor = (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: 'Authentication required'
      })
      return
    }

    if (req.user.role !== 'INVESTOR') {
      res.status(403).json({
        success: false,
        error: 'Investor access required'
      })
      return
    }

    next()
  }

  /**
   * Middleware to block producers from accessing all agreements route
   * Only MANAGER and INVESTOR can access GET /api/agreements
   */
  blockProducersFromAllAgreements = (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: 'Authentication required'
      })
      return
    }

    // Block producers from accessing all agreements
    if (req.user.role === 'PRODUCER') {
      res.status(403).json({
        success: false,
        error: 'Producers cannot access all agreements. Use specific producer route instead.',
        message: 'For security reasons, producers can only access their own agreements via /api/agreements/producer/:address'
      })
      return
    }

    // Allow MANAGER and INVESTOR
    if (req.user.role === 'MANAGER' || req.user.role === 'INVESTOR') {
      next()
      return
    }

    // Block any other roles
    res.status(403).json({
      success: false,
      error: 'Insufficient permissions to access all agreements',
      required: ['MANAGER', 'INVESTOR'],
      current: req.user.role
    })
  }

  /**
   * Generate JWT token for user
   */
  generateToken(user: { id: number; email: string; role: string }, familyId?: string): string {
    const payload = {
      userId: user.id,
      email: user.email,
      role: user.role,
      ...(familyId ? { fam: familyId } : {})
    }

    return jwt.sign(payload, this.jwtSecret, {
      algorithm: JWT_ALGORITHM,
      expiresIn: process.env.JWT_EXPIRES_IN || '24h',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE
    } as jwt.SignOptions)
  }

  /**
   * Generate refresh token (longer expiration)
   */
  generateRefreshToken(user: { id: number; email: string }, session: { jti: string; familyId: string }): string {
    const payload = {
      userId: user.id,
      email: user.email,
      type: 'refresh',
      jti: session.jti,
      fam: session.familyId
    }

    return jwt.sign(payload, this.jwtSecret, {
      algorithm: JWT_ALGORITHM,
      expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE
    } as jwt.SignOptions)
  }

  /**
   * Verify refresh token
   */
  verifyRefreshToken(token: string): JwtPayload | null {
    try {
      const decoded = jwt.verify(token, this.jwtSecret, {
        algorithms: [JWT_ALGORITHM],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE
      }) as JwtPayload
      // Only refresh tokens are valid here; access tokens must not mint new sessions
      if (decoded.type !== 'refresh') {
        return null
      }
      return decoded
    } catch (error) {
      // An invalid, expired or not-yet-valid token is an expected answer: no session. Anything else is a fault.
      if (error instanceof jwt.JsonWebTokenError) return null
      throw error
    }
  }
}

export { AuthRequest }
