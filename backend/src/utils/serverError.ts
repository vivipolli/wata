/**
 * Server-side error handling with a correlation id. The client gets a generic message and the
 * request id; the full error (name, message, stack, cause) goes to the server log under the same
 * id, with secrets redacted. No route answers a 5xx with the internal error text.
 */
import { randomUUID } from 'crypto'
import type { NextFunction, Request, Response } from 'express'

const REQUEST_ID_HEADER = 'X-Request-Id'

/** Assigns a fresh id to every request. A client-supplied id is never trusted (log injection). */
export function requestIdMiddleware(_req: Request, res: Response, next: NextFunction): void {
  const id = randomUUID()
  res.locals.requestId = id
  res.setHeader(REQUEST_ID_HEADER, id)
  next()
}

/** The request id set by the middleware, or a new one when a router is mounted without it (tests). */
export function requestIdOf(res: Response): string {
  if (typeof res.locals.requestId !== 'string') {
    res.locals.requestId = randomUUID()
    if (!res.headersSent) res.setHeader(REQUEST_ID_HEADER, res.locals.requestId)
  }
  return res.locals.requestId
}

// Values that must never reach a log line: private keys, bearer tokens, JWTs, passwords in URLs.
const SECRET_PATTERNS: [RegExp, string][] = [
  // DER-encoded Hedera private keys (ED25519: 96 hex, ECDSA secp256k1: 100 hex) before raw 32-byte keys
  [/\b(?:0x)?(?:302e020100300506032b657004220420|3030020100300706052b8104000a04220420)[0-9a-fA-F]{64}\b/g, '[redacted-der-key]'],
  [/\b(?:0x)?[0-9a-fA-F]{64}\b/g, '[redacted-hex64]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted-jwt]'],
  [/(\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1[redacted]@'],
  [/("?(?:password|privateKey|private_key|secret|apiKey|api_key|jwt|token)"?\s*[:=]\s*)"?[^",\s}]+"?/gi, '$1[redacted]']
]

export function redact(text: string): string {
  return SECRET_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text)
}

function describe(error: unknown, depth = 0): Record<string, unknown> {
  if (!(error instanceof Error)) return { value: redact(String(error)) }
  const out: Record<string, unknown> = { name: error.name, message: redact(error.message) }
  if (error.stack) out.stack = redact(error.stack)
  const code = (error as { code?: unknown }).code
  if (typeof code === 'string' || typeof code === 'number') out.code = code
  if (error.cause !== undefined && depth < 3) out.cause = describe(error.cause, depth + 1)
  return out
}

/** Writes one structured error line; returns the request id it was logged under. */
export function logServerError(res: Response, context: string, error: unknown): string {
  const requestId = requestIdOf(res)
  console.error(JSON.stringify({ level: 'error', requestId, context, time: new Date().toISOString(), error: describe(error) }))
  return requestId
}

/** Same structured, redacted line for a failure outside a request (startup, health probe, background read). */
export function logError(context: string, error: unknown): void {
  console.error(JSON.stringify({ level: 'error', context, time: new Date().toISOString(), error: describe(error) }))
}

/** Logs the full error and answers a generic message with the request id. */
export function sendServerError(res: Response, error: unknown, publicMessage: string, context: string, status = 500, data?: Record<string, unknown>): void {
  const requestId = logServerError(res, context, error)
  res.status(status).json({ success: false, error: publicMessage, requestId, ...(data ? { data } : {}) })
}
