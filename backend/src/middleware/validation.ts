import { Request, Response, NextFunction } from 'express'
import { body, validationResult, ValidationChain } from 'express-validator'

/**
 * Middleware to handle validation errors
 */
export const handleValidationErrors = (req: Request, res: Response, next: NextFunction): void => {
  const errors = validationResult(req)
  
  if (!errors.isEmpty()) {
    // The submitted value is never echoed: these routes carry passwords, and an answer that repeats
    // them ends up in proxy logs, browser tools and error trackers (OWASP ASVS 7.1.1).
    const errorMessages = errors.array().map(error => ({
      field: error.type === 'field' ? error.path : 'unknown',
      message: error.msg
    }))

    res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: errorMessages
    })
    return
  }

  next()
}

/**
 * Validation rules for user registration
 */
export const validateUserRegistration: ValidationChain[] = [
  body('email')
    .isEmail()
    .withMessage('Must be a valid email address')
    .normalizeEmail()
    .isLength({ min: 5, max: 255 })
    .withMessage('Email must be between 5 and 255 characters'),

  body('name')
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Name must be between 2 and 100 characters')
    .matches(/^[\p{L}\p{M}' -]+$/u)
    .withMessage('Name can only contain letters, spaces, apostrophes and hyphens'),

  body('password')
    .isLength({ min: 8, max: 128 })
    .withMessage('Password must be between 8 and 128 characters')
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
    .withMessage('Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character'),

  body('role')
    .isIn(['PRODUCER', 'INVESTOR'])
    .withMessage('Role must be one of: PRODUCER, INVESTOR'),

  // The wallet address is linked after sign-in, with a signed challenge; never at registration.
  body('address')
    .not().exists()
    .withMessage('The wallet address is linked after sign-in through the wallet link flow')
]

/**
 * Validation rules for user login
 */
export const validateUserLogin: ValidationChain[] = [
  body('email')
    .isEmail()
    .withMessage('Must be a valid email address')
    .normalizeEmail(),

  body('password')
    .notEmpty()
    .withMessage('Password is required')
    .isLength({ min: 1, max: 128 })
    .withMessage('Password must be between 1 and 128 characters')
]

/**
 * Validation rules for password change
 */
export const validatePasswordChange: ValidationChain[] = [
  body('currentPassword')
    .notEmpty()
    .withMessage('Current password is required'),

  body('newPassword')
    .isLength({ min: 8, max: 128 })
    .withMessage('New password must be between 8 and 128 characters')
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
    .withMessage('New password must contain at least one uppercase letter, one lowercase letter, one number, and one special character'),

  body('confirmPassword')
    .custom((value, { req }) => {
      if (value !== req.body.newPassword) {
        throw new Error('Password confirmation does not match new password')
      }
      return true
    })
]

/**
 * Validation rules for user profile update
 */
export const validateUserProfileUpdate: ValidationChain[] = [
  body('name')
    .optional()
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Name must be between 2 and 100 characters')
    .matches(/^[\p{L}\p{M}' -]+$/u)
    .withMessage('Name can only contain letters, spaces, apostrophes and hyphens')
]

/**
 * Sanitize input data
 */
export const sanitizeInput = (req: Request, res: Response, next: NextFunction): void => {
  // Remove any potential XSS attempts
  const sanitizeString = (str: string): string => {
    return str
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/<[^>]*>/g, '')
      .trim()
  }

  // These fields are text or absent. An array or object would crash the string handling below (a 500 for a
  // client mistake), and an array would pass express-validator, which checks each element of an array.
  const body = req.body ?? {}
  const notText = (['email', 'name', 'address'] as const)
    .filter(field => body[field] !== undefined && body[field] !== null && typeof body[field] !== 'string')
  if (notText.length > 0) {
    res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: notText.map(field => ({ field, message: `${field} must be text` }))
    })
    return
  }

  // Sanitize string fields
  if (body.email) body.email = sanitizeString(body.email)
  if (body.name) body.name = sanitizeString(body.name)
  if (body.address) body.address = sanitizeString(body.address)

  next()
}

/**
 * Rate limiting for authentication endpoints
 */
export const authRateLimit = {
  windowMs: 15 * 60 * 1000, // 15 minutes
  // Failed attempts per IP per window (AUTH_RATE_LIMIT_MAX_REQUESTS, default 5).
  // Successful requests are not counted, so legitimate users are not locked out.
  limit: Number.parseInt(process.env.AUTH_RATE_LIMIT_MAX_REQUESTS ?? '5', 10) || 5,
  skipSuccessfulRequests: true,
  message: {
    success: false,
    error: 'Too many authentication attempts, please try again later'
  },
  standardHeaders: true,
  legacyHeaders: false
}

/**
 * Rate limiting for general API endpoints
 */
export const apiRateLimit = {
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // Limit each IP to 100 requests per windowMs
  message: {
    success: false,
    error: 'Too many requests, please try again later'
  },
  standardHeaders: true,
  legacyHeaders: false
}
