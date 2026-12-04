/**
 * Health check reports what is really true: the database decides 503, the Mirror Node only
 * degrades, and the Mirror probe is cached so frequent checks do not flood the public endpoint.
 */
import { createHealthCheck, pingMirrorNode } from '../../src/utils/health'

const ok = async () => {}
const down = async () => { throw new Error('down') }

describe('health check', () => {
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}))
  afterEach(() => jest.restoreAllMocks())

  it('is healthy when the database and the Mirror Node answer', async () => {
    const r = await createHealthCheck({ pingDatabase: ok, pingMirror: ok, now: () => 0 })()
    expect(r).toMatchObject({ status: 'healthy', services: { database: true, mirror: true } })
  })

  it('is unhealthy when the database does not answer', async () => {
    const r = await createHealthCheck({ pingDatabase: down, pingMirror: ok, now: () => 0 })()
    expect(r).toMatchObject({ status: 'unhealthy', services: { database: false } })
  })

  it('is degraded, not unhealthy, when only the Mirror Node is down', async () => {
    const r = await createHealthCheck({ pingDatabase: ok, pingMirror: down, now: () => 0 })()
    expect(r).toMatchObject({ status: 'degraded', services: { database: true, mirror: false } })
  })

  it('caches the Mirror probe for the configured window', async () => {
    let t = 0
    const pingMirror = jest.fn(ok)
    const check = createHealthCheck({ pingDatabase: ok, pingMirror, now: () => t, mirrorCacheMs: 60_000 })
    await check(); t = 30_000; await check()
    expect(pingMirror).toHaveBeenCalledTimes(1)
    t = 60_000; await check()
    expect(pingMirror).toHaveBeenCalledTimes(2)
  })

  it('treats a non-2xx Mirror answer as down', async () => {
    const fetchFn = jest.fn(async () => ({ ok: false, status: 503 })) as any
    await expect(pingMirrorNode('https://mirror.example', fetchFn)).rejects.toThrow('503')
    expect(fetchFn).toHaveBeenCalledWith('https://mirror.example/api/v1/network/nodes?limit=1', expect.anything())
  })
})
