/**
 * One writer per escrow write. Only the per-period oracle submits scores (escrow.submitBatch) and
 * only the payments release route releases funds (escrow.release). A second caller, such as a
 * revived legacy batch path, makes this test fail. Local rehearsal scripts may call both only if
 * they refuse to run against anything but a loopback node.
 */
import fs from 'fs'
import path from 'path'

const SRC = path.join(__dirname, '..', '..', 'src')

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return entry.name.endsWith('.ts') ? [full] : []
  })
}

function callersOf(method: string): string[] {
  const call = new RegExp(`\\.${method}\\(`)
  return sourceFiles(SRC)
    .filter(file => call.test(fs.readFileSync(file, 'utf8')))
    .map(file => path.relative(SRC, file).split(path.sep).join('/'))
    .sort()
}

const SCRIPTS = (files: string[]) => files.filter(f => f.startsWith('scripts/'))
const PRODUCTION = (files: string[]) => files.filter(f => !f.startsWith('scripts/'))

describe('escrow write callers', () => {
  it('only the per-period oracle submits scores', () => {
    expect(PRODUCTION(callersOf('submitBatch'))).toEqual(['services/scorePeriod.ts'])
  })

  it('only the payments route releases funds', () => {
    expect(PRODUCTION(callersOf('release'))).toEqual(['routes/payments.ts'])
  })

  it('scripts that call them run on a loopback node only', () => {
    for (const script of new Set([...SCRIPTS(callersOf('submitBatch')), ...SCRIPTS(callersOf('release'))])) {
      const source = fs.readFileSync(path.join(SRC, script), 'utf8')
      expect(source).toMatch(/const LOOPBACK = \/\^\(127\\\.0\\\.0\\\.1\|localhost\|\\\[::1\\\]\)/)
      expect(source).toMatch(/if \(!LOOPBACK\.test\(/)
    }
  })

  it('the removed legacy oracle and batch scheduler stay removed', () => {
    for (const file of ['services/oracle.ts', 'services/batchScheduler.ts', 'routes/batchScheduler.ts']) {
      expect(fs.existsSync(path.join(SRC, file))).toBe(false)
    }
  })
})
