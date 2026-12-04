/**
 * fetch with a deadline. Node's fetch has no overall timeout of its own: a Mirror Node or pinning service
 * that accepts the connection and then stalls would hold the request (and the caller's HTTP answer) open.
 * The global fetch is looked up at call time, so tests that stub it keep working.
 */
export const OUTBOUND_TIMEOUT_MS = 10_000
// Uploading certificate metadata is a multipart POST to an external service; it gets more room than a read
export const PIN_TIMEOUT_MS = 30_000

export class OutboundTimeoutError extends Error {
  constructor(public readonly url: string, public readonly timeoutMs: number, cause?: unknown) {
    super(`No answer from ${new URL(url).origin} within ${timeoutMs} ms`, cause === undefined ? undefined : { cause })
    this.name = 'OutboundTimeoutError'
  }
}

export async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = OUTBOUND_TIMEOUT_MS): Promise<Response> {
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    return await fetch(url, { ...init, signal })
  } catch (error) {
    if (signal.aborted) throw new OutboundTimeoutError(url, timeoutMs, error)
    throw error
  }
}
