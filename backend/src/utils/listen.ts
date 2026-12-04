import { isIP } from 'net'

type Env = Record<string, string | undefined>

/**
 * Where the HTTP server listens. Loopback by default, so a VPS without a firewall rule still keeps
 * the API private; a container sets HOST to all interfaces explicitly, inside its private network only.
 * Anything that is not an IP literal or "localhost" fails at startup instead of being guessed.
 * Each function reads one variable from the env object it is given (process.env by default).
 */
export function resolveListenHost(env: Env = process.env): string {
  const value = env.HOST
  if (value === undefined || value === '') return '127.0.0.1'
  if (value === 'localhost' || isIP(value) !== 0) return value
  // guard-allow: open-host error text naming the container override; the default above is loopback
  throw new Error('HOST must be an IP address (e.g. 127.0.0.1, ::1, 0.0.0.0 in a container) or "localhost"')
}

/** Number of reverse-proxy hops to trust; plain digits only ('1abc' used to pass as 1). */
export function resolveTrustProxyHops(env: Env = process.env): number {
  const value = env.TRUST_PROXY_HOPS
  if (value === undefined || value === '') return 0
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('TRUST_PROXY_HOPS must be a non-negative integer')
  return Number(value)
}

export function resolvePort(env: Env = process.env): number {
  const value = env.PORT
  if (value === undefined || value === '') return 3001
  const port = /^\d+$/.test(value) ? Number(value) : NaN
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535')
  return port
}
