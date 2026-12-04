/**
 * Guard: the server never writes a raw error line. A bare console.error('x', error) prints the error unredacted
 * and without the request id, so it cannot be matched to the answer the client got (rules: correlation id,
 * secrets redacted). Every error goes through logServerError / sendServerError (with a request) or logError
 * (without one), which write one JSON line through redact(). Command-line scripts (src/scripts) print to the
 * operator's terminal and are out of scope.
 */
import fs from 'fs'
import path from 'path'

const SRC = path.join(__dirname, '..', '..', 'src')
// The logger itself is the only place allowed to call console.error with its JSON line
const LOGGER = path.join('utils', 'serverError.ts')

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'scripts' ? [] : sources(full)
    return entry.name.endsWith('.ts') ? [full] : []
  })
}

/** Lines that call console.error/warn with anything but a JSON.stringify(...) line. */
export function rawErrorLines(text: string): number[] {
  const lines = text.split('\n')
  const hits: number[] = []
  lines.forEach((line, i) => {
    if (/console\.(error|warn)\((?!\s*JSON\.stringify\()/.test(line)) hits.push(i + 1)
  })
  return hits
}

describe('structured error logs', () => {
  it('detects a raw console.error and accepts a JSON line', () => {
    expect(rawErrorLines("console.error('HCS publication failed:', error)")).toEqual([1])
    expect(rawErrorLines("x\n    console.warn(err)")).toEqual([2])
    expect(rawErrorLines("console.error(JSON.stringify({ level: 'error', requestId }))")).toEqual([])
  })

  it('no server source writes a raw error line', () => {
    const offenders = sources(SRC)
      .filter(file => path.relative(SRC, file) !== LOGGER)
      .flatMap(file => rawErrorLines(fs.readFileSync(file, 'utf8')).map(line => `${path.relative(SRC, file)}:${line}`))
    expect(offenders).toEqual([])
  })
})
