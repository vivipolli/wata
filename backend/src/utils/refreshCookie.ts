import type { Request, Response } from 'express'

/**
 * The refresh token lives only in this cookie: HttpOnly (no script can read it), Secure, SameSite=Strict
 * (never sent from another site) and the __Host- prefix (the browser accepts it only with Secure, Path=/ and
 * no Domain, so no subdomain can set or shadow it). The API must therefore be served from the same origin as
 * the app, as the staging proxy does (/api on the page's origin).
 */
export const REFRESH_COOKIE = '__Host-wata_refresh'
const ATTRIBUTES = 'Path=/; HttpOnly; Secure; SameSite=Strict'

export function setRefreshCookie(res: Response, token: string, expiresAt: Date, now: Date = new Date()): void {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000))
  res.append('Set-Cookie', `${REFRESH_COOKIE}=${token}; ${ATTRIBUTES}; Max-Age=${maxAge}`)
}

export function clearRefreshCookie(res: Response): void {
  res.append('Set-Cookie', `${REFRESH_COOKIE}=; ${ATTRIBUTES}; Max-Age=0`)
}

export function readRefreshCookie(req: Request): string | null {
  const header = req.headers.cookie
  if (typeof header !== 'string') return null
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=')
    if (name === REFRESH_COOKIE) {
      const value = rest.join('=')
      return value.length > 0 ? value : null
    }
  }
  return null
}
