import type { Request, Response, NextFunction } from 'express'
import { getAllowedOrigins } from './security'

/**
 * CSRF guard for the routes the refresh cookie authenticates (refresh, logout). SameSite=Strict already keeps
 * the cookie off cross-site requests; this adds what a forged request cannot do:
 * - send the custom header X-Requested-With: wata (a cross-origin page would need a CORS preflight, which the
 *   allowlist refuses);
 * - come from another origin: Sec-Fetch-Site, when the browser sends it, must be same-origin, and Origin, when
 *   present, must be one of ALLOWED_ORIGINS (the deployment's own origin).
 */
export const CSRF_HEADER = 'x-requested-with'
export const CSRF_VALUE = 'wata'

export function requireSameOriginRequest(req: Request, res: Response, next: NextFunction): void {
  const refuse = () => { res.status(403).json({ success: false, error: 'Request refused', code: 'CSRF' }) }
  if (req.get(CSRF_HEADER) !== CSRF_VALUE) return refuse()
  const site = req.get('sec-fetch-site')
  if (site !== undefined && site !== 'same-origin') return refuse()
  const origin = req.get('origin')
  if (origin !== undefined && !getAllowedOrigins().includes(origin)) return refuse()
  next()
}
