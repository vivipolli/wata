/**
 * Guard against timing-based tests. A fixed sleep before an assertion passes on an idle machine
 * and fails under load (agreementBalance once released a promise before the read was in flight).
 * Tests here must wait on a condition with a deadline instead; the only allowed sleep is the
 * short poll interval inside a `waitFor` helper.
 */
import fs from 'fs'
import path from 'path'

const DIR = __dirname
// A catch block with nothing but whitespace and comments
const SWALLOWING_CATCH = /catch\s*(\([^)]*\))?\s*\{(\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*\}/g
const FIXED_SLEEP = /setTimeout\(\s*\(?\s*(r|resolve)\s*\)?\s*,\s*\d+\s*\)/

function offenders(source: string): number[] {
  const lines = source.split('\n')
  const bad: number[] = []
  let insideWaitFor = false
  lines.forEach((line, i) => {
    if (/function waitFor\(/.test(line)) insideWaitFor = true
    if (FIXED_SLEEP.test(line) && !insideWaitFor) bad.push(i + 1)
    if (insideWaitFor && /^}/.test(line)) insideWaitFor = false
  })
  return bad
}

describe('security test hygiene', () => {
  it('has no fixed sleeps outside a waitFor helper', () => {
    const found: string[] = []
    // This file holds sleep samples as strings, so it is not scanned.
    for (const file of fs.readdirSync(DIR).filter(f => f.endsWith('.test.ts') && f !== path.basename(__filename))) {
      for (const line of offenders(fs.readFileSync(path.join(DIR, file), 'utf8'))) found.push(`${file}:${line}`)
    }
    expect(found).toEqual([])
  })

  it('detects a fixed sleep and accepts the one inside waitFor', () => {
    expect(offenders('await new Promise((r) => setTimeout(r, 50))')).toEqual([1])
    expect(offenders('async function waitFor(c) {\n  await new Promise((r) => setTimeout(r, 5))\n}')).toEqual([])
  })

  it('database suites never swallow an error (a hidden failed cleanup leaves rows for the next test)', () => {
    const dbDir = path.join(DIR, '..')
    const found: string[] = []
    for (const file of fs.readdirSync(dbDir).filter(f => f.endsWith('.test.ts'))) {
      const source = fs.readFileSync(path.join(dbDir, file), 'utf8')
      for (const m of source.matchAll(SWALLOWING_CATCH)) found.push(`${file}:${source.slice(0, m.index).split('\n').length}`)
    }
    expect(found).toEqual([])
  })

  it('recognizes a catch that only holds comments', () => {
    expect('try { x() } catch (error) {\n  // Ignore errors\n}'.match(SWALLOWING_CATCH)).not.toBeNull()
    expect('try { x() } catch {}'.match(SWALLOWING_CATCH)).not.toBeNull()
    expect('try { x() } catch (e) {\n  if (e instanceof X) return 1\n  throw e\n}'.match(SWALLOWING_CATCH)).toBeNull()
  })
})
