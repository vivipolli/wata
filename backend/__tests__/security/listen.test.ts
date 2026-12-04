/**
 * The API listens on loopback unless HOST says otherwise, and startup fails on a host, port or
 * proxy-hop value it cannot use, instead of guessing.
 */
import fs from 'fs'
import path from 'path'
import { resolveListenHost, resolvePort, resolveTrustProxyHops } from '../../src/utils/listen'

describe('resolveListenHost', () => {
  it('defaults to loopback', () => {
    expect(resolveListenHost({})).toBe('127.0.0.1')
    expect(resolveListenHost({ HOST: '' })).toBe('127.0.0.1')
  })
  it('accepts IP literals and localhost', () => {
    for (const h of ['127.0.0.1', '::1', '0.0.0.0', '10.8.0.1', 'localhost']) expect(resolveListenHost({ HOST: h })).toBe(h)
  })
  it('refuses hostnames and garbage', () => {
    for (const h of ['example.com', '0.0.0.0:3001', '127.0.0.1 ', 'all']) expect(() => resolveListenHost({ HOST: h })).toThrow(/HOST must be/)
  })
})

describe('resolvePort', () => {
  it('ignores the process environment when given its own', () => {
    const previous = process.env.PORT
    process.env.PORT = '0'
    try { expect(resolvePort({})).toBe(3001) } finally { process.env.PORT = previous }
  })
  it('defaults to 3001 and accepts 1..65535', () => {
    expect(resolvePort({})).toBe(3001)
    expect(resolvePort({ PORT: '8080' })).toBe(8080)
  })
  it('refuses anything else', () => {
    for (const p of ['0', '65536', '30a1', '-1', '3001.5']) expect(() => resolvePort({ PORT: p })).toThrow(/PORT must be/)
  })
})

describe('resolveTrustProxyHops', () => {
  it('defaults to 0 and refuses partial numbers', () => {
    expect(resolveTrustProxyHops({})).toBe(0)
    expect(resolveTrustProxyHops({ TRUST_PROXY_HOPS: '1' })).toBe(1)
    for (const v of ['1abc', '-1', 'true']) expect(() => resolveTrustProxyHops({ TRUST_PROXY_HOPS: v })).toThrow(/TRUST_PROXY_HOPS/)
  })
})

describe('server wiring', () => {
  it('passes the resolved host to app.listen', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../src/server.ts'), 'utf8')
    expect(source).toMatch(/app\.listen\(PORT, HOST,/)
    expect(source).not.toMatch(/app\.listen\(PORT\s*,\s*\(\)/)
  })
})
