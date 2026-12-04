/**
 * Versions locked for the packages whose advisories were fixed by updating within the declared ranges
 * (audit 2026-11-20). A lockfile regenerated from an old cache, or a range narrowed by hand, must not bring a
 * vulnerable version back. Floors are the advisories' first patched versions (yarn audit, npm advisory DB).
 */
import fs from 'fs'
import path from 'path'

const FLOORS: Record<string, string> = {
  'jws': '3.2.3',
  'express-rate-limit': '8.1.1',
  'proxy-addr': '2.0.8',
  'body-parser': '1.20.9',
  'path-to-regexp': '0.1.13',
  'validator': '13.15.22',
  'lodash': '4.18.0',
  'ws': '8.21.0',
  'ip-address': '10.3.1',
  'defu': '6.1.5'
}

/** Every version of each package the yarn v1 lockfile resolves. */
export function lockedVersions(lock: string): Map<string, string[]> {
  const found = new Map<string, string[]>()
  for (const block of lock.split(/\n(?=\S)/)) {
    const header = /^"?((?:@[^/@"]+\/)?[^@"]+)@/.exec(block)
    const version = /\n {2}version "([^"]+)"/.exec(block)
    if (!header || !version) continue
    found.set(header[1], [...(found.get(header[1]) ?? []), version[1]])
  }
  return found
}

const parts = (v: string) => v.split(/[.+-]/).slice(0, 3).map(Number)
export function atLeast(version: string, floor: string): boolean {
  const [a, b] = [parts(version), parts(floor)]
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return true
}

describe('dependency floors (backend/yarn.lock)', () => {
  const locked = lockedVersions(fs.readFileSync(path.join(__dirname, '..', '..', 'yarn.lock'), 'utf8'))

  it.each(Object.entries(FLOORS))('%s is locked at or above %s', (name, floor) => {
    const versions = locked.get(name) ?? []
    expect(versions.length).toBeGreaterThan(0)
    expect(versions.filter(v => !atLeast(v, floor))).toEqual([])
  })

  it('reads versions and compares them numerically', () => {
    const sample = 'ws@^8.17.1:\n  version "8.17.1"\n\n"@grpc/grpc-js@1.12.6":\n  version "1.12.6"\n'
    expect(lockedVersions(sample).get('ws')).toEqual(['8.17.1'])
    expect(lockedVersions(sample).get('@grpc/grpc-js')).toEqual(['1.12.6'])
    expect(atLeast('8.21.0', '8.21.0')).toBe(true)
    expect(atLeast('8.9.0', '8.21.0')).toBe(false)
    expect(atLeast('10.0.0', '8.21.0')).toBe(true)
  })
})
