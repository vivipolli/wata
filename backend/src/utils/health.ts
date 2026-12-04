// Real health check: the database must answer (otherwise 503, so the container is restarted);
// the Mirror Node is reported as degraded but does not fail the check (the service still answers).
// The Mirror probe is cached so frequent health checks never flood the public endpoint.

import { logError } from './serverError'

export interface HealthReport {
  status: 'healthy' | 'degraded' | 'unhealthy'
  timestamp: string
  services: { database: boolean; mirror: boolean }
}

export interface HealthProbes {
  pingDatabase: () => Promise<void>
  pingMirror: () => Promise<void>
  now: () => number
  mirrorCacheMs?: number
}

export function createHealthCheck(probes: HealthProbes) {
  const cacheMs = probes.mirrorCacheMs ?? 60_000
  let mirror: { ok: boolean; at: number } | null = null
  return async function check(): Promise<HealthReport> {
    let database = true
    try { await probes.pingDatabase() } catch (error) { database = false; logError('health.database', error) }
    const t = probes.now()
    if (!mirror || t - mirror.at >= cacheMs) {
      let ok = true
      try { await probes.pingMirror() } catch (error) { ok = false; logError('health.mirror', error) }
      mirror = { ok, at: t }
    }
    const status = !database ? 'unhealthy' : mirror.ok ? 'healthy' : 'degraded'
    return { status, timestamp: new Date(t).toISOString(), services: { database, mirror: mirror.ok } }
  }
}

export async function pingMirrorNode(baseUrl: string, fetchFn: typeof fetch = fetch, timeoutMs = 3000): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const r = await fetchFn(`${baseUrl}/api/v1/network/nodes?limit=1`, { signal: controller.signal })
    if (!r.ok) throw new Error(`Mirror Node answered ${r.status}`)
  } finally {
    clearTimeout(timer)
  }
}
