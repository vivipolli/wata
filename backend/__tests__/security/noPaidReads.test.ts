/**
 * Guard: the backend never builds a paid read query. Reads go to the Mirror Node (free, no key); the SDK
 * is only for signed writes. ContractCallQuery, AccountInfoQuery and TransactionRecordQuery (and the
 * paid record query behind response.getRecord) are refused anywhere in backend/src, except in files of
 * the allowlist, each with its reason.
 */
import fs from 'fs'
import path from 'path'

const SRC = path.join(__dirname, '..', '..', 'src')
const PAID = /new\s+(ContractCallQuery|AccountInfoQuery|TransactionRecordQuery)\b|\.getRecord\(/

// The testnet deploy script runs the exact code rehearsed on Solo; changing how it reads
// records requires a new rehearsal. AccountInfoQuery there is only getCost (a free cost query), and
// getRecord reads the ids created by the deploy. To be migrated together with the next rehearsal.
const ALLOWLIST = new Set(['scripts/testnetDeployEscrow.ts'])

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : [])
}

export function paidReadSites(root = SRC): string[] {
  const hits: string[] = []
  for (const file of files(root)) {
    const rel = path.relative(root, file).split(path.sep).join('/')
    if (ALLOWLIST.has(rel)) continue
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '')
      if (PAID.test(code)) hits.push(`${rel}:${i + 1}`)
    })
  }
  return hits
}

describe('no paid read queries in the backend', () => {
  it('finds none outside the allowlist', () => {
    expect(paidReadSites()).toEqual([])
  })

  it('catches one if it comes back', () => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'paid-reads-'))
    fs.mkdirSync(path.join(dir, 'services'))
    fs.writeFileSync(path.join(dir, 'services', 'x.ts'), "const r = await new ContractCallQuery().execute(client)\nconst rec = await response.getRecord(client)\n")
    expect(paidReadSites(dir)).toEqual(['services/x.ts:1', 'services/x.ts:2'])
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
