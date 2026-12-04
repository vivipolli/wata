import { Router, Request, Response, NextFunction } from 'express'
import rateLimit from 'express-rate-limit'
import { AuthService } from '../services/auth'
import { PrismaDatabase } from '../services/orm/prismaDatabase'
import {
  validateUserRegistration,
  validateUserLogin,
  validatePasswordChange,
  validateUserProfileUpdate,
  handleValidationErrors,
  sanitizeInput,
  authRateLimit
} from '../middleware/validation'
import { AuthRequest } from '../middleware/auth'
import { WalletAddressError, WalletAddressService, WALLET_ADDRESS_STATUS } from '../services/walletAddress'
import { requestIdOf, sendServerError } from '../utils/serverError'
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from '../utils/refreshCookie'
import { requireSameOriginRequest } from '../middleware/csrf'

const router = Router()

// Initialize services
let database: PrismaDatabase | null = null
let authService: AuthService | null = null
let authMiddleware: any = null
let walletAddresses: WalletAddressService | null = null

// Initialize database and services
const initializeServices = async () => {
  if (!database) {
    database = new PrismaDatabase()
    await database.initialize()
    authService = new AuthService(database)
    authMiddleware = authService.getAuthMiddleware()
    walletAddresses = new WalletAddressService(database)
  }
}

// Apply rate limiting to auth routes
const authLimiter = rateLimit(authRateLimit)

// Refresh has its own counter: failed refreshes (forged or revoked tokens) are throttled like failed logins,
// without a burst of them locking the same IP out of signing in.
// A request without the cookie guesses nothing (a visitor who never signed in) and is not counted.
const refreshLimiter = rateLimit({ ...authRateLimit, skip: (req: Request) => readRefreshCookie(req) === null })

// Address challenges count every request (not only failures): each one writes a row.
const challengeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many address challenges, please try again later' }
})

// Middleware wrapper to ensure services are initialized
const ensureAuthenticated = async (req: AuthRequest, res: Response, next: NextFunction) => {
  await initializeServices()
  return authMiddleware!.authenticate(req, res, next)
}

/**
 * POST /api/auth/register
 * Register a new user
 */
router.post('/register',
  authLimiter,
  sanitizeInput,
  validateUserRegistration,
  handleValidationErrors,
  async (req: Request, res: Response) => {
    try {
      await initializeServices() // Ensure services are initialized
      
      const { email, name, password, role } = req.body

      const result = await authService!.register({
        email,
        name,
        password,
        role
      })

      if (result.success) {
        // The refresh token goes only in the HttpOnly cookie; the access token is kept in memory by the app
        setRefreshCookie(res, result.refreshToken!, result.refreshExpiresAt!)
        res.status(201).json({
          success: true,
          message: 'User registered successfully',
          data: {
            user: result.user,
            token: result.token
          }
        })
      } else {
        res.status(400).json({
          success: false,
          error: result.error
        })
      }
    } catch (error) {
      sendServerError(res, error, 'Internal server error', 'auth.internalServerError')
    }
  }
)

/**
 * POST /api/auth/login
 * Login user
 */
router.post('/login',
  authLimiter,
  sanitizeInput,
  validateUserLogin,
  handleValidationErrors,
  async (req: Request, res: Response) => {
    try {
      await initializeServices() // Ensure services are initialized
      
      const { email, password } = req.body

      const result = await authService!.login({ email, password })

      if (result.success) {
        // The refresh token goes only in the HttpOnly cookie; the access token is kept in memory by the app
        setRefreshCookie(res, result.refreshToken!, result.refreshExpiresAt!)
        res.json({
          success: true,
          message: 'Login successful',
          data: {
            user: result.user,
            token: result.token
          }
        })
      } else {
        res.status(401).json({
          success: false,
          error: result.error
        })
      }
    } catch (error) {
      sendServerError(res, error, 'Internal server error', 'auth.internalServerError')
    }
  }
)

/**
 * POST /api/auth/refresh
 * Rotates the refresh token held in the HttpOnly cookie: answers a new access token (and the user) and sets the
 * next refresh token in the cookie. A body token is ignored. Same-origin requests only (middleware/csrf.ts).
 */
router.post('/refresh', requireSameOriginRequest, refreshLimiter, async (req: Request, res: Response) => {
  try {
    await initializeServices() // Ensure services are initialized

    const refreshToken = readRefreshCookie(req)
    if (!refreshToken) {
      res.status(401).json({ success: false, error: 'No session', code: 'NO_SESSION' })
      return
    }

    const result = await authService!.refreshToken(refreshToken)

    if (result.success) {
      setRefreshCookie(res, result.refreshToken!, result.refreshExpiresAt!)
      res.json({
        success: true,
        message: 'Token refreshed successfully',
        data: { token: result.token, user: result.user }
      })
    } else if (result.code === 'REFRESH_RACE') {
      // Another tab rotated it a moment ago; the browser already holds the new cookie, so the app retries once
      res.status(409).json({ success: false, error: result.error, code: result.code })
    } else {
      clearRefreshCookie(res)
      res.status(401).json({ success: false, error: result.error, code: result.code })
    }
  } catch (error) {
    sendServerError(res, error, 'Internal server error', 'auth.internalServerError')
  }
})

/**
 * GET /api/auth/profile
 * Get user profile (requires authentication)
 */
router.get('/profile',
  ensureAuthenticated,
  async (req: AuthRequest, res: Response) => {
    try {
      await initializeServices() // Ensure services are initialized
      
      const userId = req.user!.id
      const result = await authService!.getUserProfile(userId)

      if (result.success) {
        res.json({
          success: true,
          data: result.user
        })
      } else {
        res.status(404).json({
          success: false,
          error: result.error
        })
      }
    } catch (error) {
      sendServerError(res, error, 'Internal server error', 'auth.internalServerError')
    }
  }
)

/**
 * PUT /api/auth/profile
 * Update user profile (requires authentication)
 */
router.put('/profile',
  ensureAuthenticated,
  sanitizeInput,
  validateUserProfileUpdate,
  handleValidationErrors,
  async (req: AuthRequest, res: Response) => {
    try {
      const userId = req.user!.id
      // The wallet address is only set through the signed challenge flow (PUT /update-address).
      if (req.body?.address !== undefined) {
        res.status(400).json({ success: false, error: 'The wallet address cannot be changed here; use the wallet link flow' })
        return
      }
      const { name } = req.body

      await database!.updateUserName(userId, name)

      // Get updated user
      const result = await authService.getUserProfile(userId)

      res.json({
        success: true,
        message: 'Profile updated successfully',
        data: result.user
      })
    } catch (error) {
      sendServerError(res, error, 'Internal server error', 'auth.updateProfile')
    }
  }
)

/**
 * POST /api/auth/change-password
 * Change user password (requires authentication)
 */
router.post('/change-password',
  ensureAuthenticated,
  sanitizeInput,
  validatePasswordChange,
  handleValidationErrors,
  async (req: AuthRequest, res: Response) => {
    try {
      const userId = req.user!.id
      const { currentPassword, newPassword } = req.body

      const result = await authService.changePassword(userId, currentPassword, newPassword)

      if (result.success) {
        // Sessions opened before the change end; this one continues with the new tokens
        setRefreshCookie(res, result.refreshToken!, result.refreshExpiresAt!)
        res.json({
          success: true,
          message: 'Password changed successfully',
          data: { token: result.token }
        })
      } else {
        res.status(400).json({
          success: false,
          error: result.error
        })
      }
    } catch (error) {
      sendServerError(res, error, 'Internal server error', 'auth.internalServerError')
    }
  }
)

/**
 * POST /api/auth/logout
 * Ends the session on the server: the refresh family of the cookie is revoked (its access tokens stop working
 * too) and the cookie is cleared. It needs no access token, so a tab whose access token expired can still sign out.
 */
router.post('/logout',
  requireSameOriginRequest,
  async (req: Request, res: Response) => {
    try {
      await initializeServices()
      await authService!.logout(readRefreshCookie(req))
      clearRefreshCookie(res)
      res.json({ success: true, message: 'Logout successful' })
    } catch (error) {
      sendServerError(res, error, 'Internal server error', 'auth.logout')
    }
  }
)

/**
 * GET /api/auth/verify
 * Verify if token is valid
 */
router.get('/verify',
  ensureAuthenticated,
  async (req: AuthRequest, res: Response) => {
    try {
      res.json({
        success: true,
        message: 'Token is valid',
        data: {
          user: req.user
        }
      })
    } catch (error) {
      sendServerError(res, error, 'Internal server error', 'auth.internalServerError')
    }
  }
)

/**
 * POST /api/auth/address-challenge
 * Issues a single-use message the user signs in the wallet to prove the address (5 minutes).
 */
router.post('/address-challenge',
  challengeLimiter,
  ensureAuthenticated,
  async (req: AuthRequest, res: Response) => {
    try {
      const challenge = await walletAddresses!.issueChallenge(req.user!.id, req.body?.address)
      res.status(201).json({ success: true, data: challenge })
    } catch (error) {
      if (error instanceof WalletAddressError) {
        // guard-allow: error-leak WalletAddressError messages are written for the user (code + action, no internals)
        res.status(WALLET_ADDRESS_STATUS[error.code]).json({ success: false, code: error.code, error: error.message, requestId: requestIdOf(res) })
        return
      }
      sendServerError(res, error, 'Failed to issue the address challenge', 'auth.addressChallenge')
    }
  }
)

/**
 * PUT /api/auth/update-address
 * Stores the wallet address only with a valid signature of an unused, unexpired challenge.
 * Body: { address, nonce, signature }
 */
router.put('/update-address',
  authLimiter,
  ensureAuthenticated,
  async (req: AuthRequest, res: Response) => {
    try {
      const { address, nonce, signature } = req.body ?? {}
      const linked = await walletAddresses!.link(req.user!.id, { address, nonce, signature })
      const result = await authService!.getUserProfile(req.user!.id)
      res.json({ success: true, message: 'Wallet address linked', data: { user: result.user, address: linked } })
    } catch (error) {
      if (error instanceof WalletAddressError) {
        // guard-allow: error-leak WalletAddressError messages are written for the user (code + action, no internals)
        res.status(WALLET_ADDRESS_STATUS[error.code]).json({ success: false, code: error.code, error: error.message, requestId: requestIdOf(res) })
        return
      }
      sendServerError(res, error, 'Failed to link the wallet address', 'auth.updateAddress')
    }
  }
)

export default router
