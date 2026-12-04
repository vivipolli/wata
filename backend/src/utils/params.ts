/**
 * Route parameter parsing. parseInt('12abc') is 12 and parseInt('-1') is -1, so ids are checked
 * as plain digits within the safe integer range instead.
 */
const DIGITS = /^\d+$/

/** A non-negative safe integer from a path parameter, or null when the value is not one. */
export function parseIdParam(value: unknown): number | null {
  if (typeof value !== 'string' || !DIGITS.test(value)) return null
  const n = Number(value)
  return Number.isSafeInteger(n) ? n : null
}

/** A page size from a query value: the default when absent, otherwise clamped to [1, max]. */
export function parseLimit(value: unknown, fallback: number, max = 200): number | null {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !DIGITS.test(value)) return null
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= 1 ? Math.min(n, max) : null
}

/** Every status a payment row can hold (routes/payments.ts writes no other). */
export const PAYMENT_STATUSES = ['pending', 'processing', 'completed', 'failed', 'deferred'] as const
export type PaymentStatus = typeof PAYMENT_STATUSES[number]

/** A payment status filter: undefined when absent, null when it is not one of PAYMENT_STATUSES. */
export function parsePaymentStatus(value: unknown): PaymentStatus | undefined | null {
  if (value === undefined) return undefined
  return typeof value === 'string' && (PAYMENT_STATUSES as readonly string[]).includes(value) ? value as PaymentStatus : null
}
