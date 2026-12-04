/**
 * The executor of the v3.2 testnet redeploy runs the remaining steps in order: dry run, worst case read from
 * the plan, real run with that budget rounded up, cost of the step and running total, stop at the first failure
 * and at the total budget. These tests replace the real command by a fake one, so nothing reaches any network.
 */
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const SCRIPT = path.join(__dirname, '..', '..', 'src', 'scripts', 'runTestnetV32.sh')
const DELEGATE = '0x3a64e56bc635ef3dcd716ae2580d632fd1f57efa'
const STEPS = ['upload-oracle-manager', 'deploy-oracle-manager', 'authorize-oracle', 'propose-oracle-owner', 'accept-oracle-owner', 'upload-escrow',
  'deploy-escrow', 'upload-gate', 'deploy-gate', 'set-financial-manager', 'register-mandate', 'decommission-v3']

let dir: string
let calls: string
let state: string

// The fake runner: records each call; answers a dry run with a worst case and a real run with a spent figure
function fakeRunner(): string {
  const file = path.join(dir, 'fake-runner.sh')
  fs.writeFileSync(file, `#!/bin/bash
echo "$@" >> "${calls}"
step="$1"
case " $* " in *" --dry-run "*) dry=1;; *) dry=0;; esac
if [ "$dry" = 1 ]; then
  if [ "$FAKE_NOTHING_TO_DO" = "$step" ]; then echo "Nothing to do: already closed."; exit 0; fi
  if [ "$FAKE_DRY_FAIL" = "$step" ]; then echo "preflight failed, nothing was sent"; exit 1; fi
  echo "plan for $step on testnet (dry run: nothing is sent):"
  echo "  worst case \${FAKE_WORST:-1.234} HBAR; budget not given"
  exit 0
fi
if [ "$FAKE_FAIL" = "$step" ]; then echo "$step failed: simulated"; exit 1; fi
echo "spent \${FAKE_SPENT:-0.50000000} HBAR"
`, { mode: 0o755 })
  return file
}

function run(env: Record<string, string> = {}, args: string[] = []) {
  fs.writeFileSync(calls, '')
  const result = spawnSync('bash', [SCRIPT, ...args], {
    env: { PATH: process.env.PATH, V32_RUNNER: fakeRunner(), V32_STATE: state, V32_PAUSE_SEC: '0', ...env }, encoding: 'utf8'
  })
  return { code: result.status, out: `${result.stdout}${result.stderr}`, calls: fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean) }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v32-'))
  calls = path.join(dir, 'calls.log')
  state = path.join(dir, 'state.json')
  fs.writeFileSync(state, '{}')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('runTestnetV32.sh', () => {
  it('runs every step in order, each with its dry run first and the worst case rounded up as the budget', () => {
    const r = run()
    expect(r.code).toBe(0)
    const real = r.calls.filter(c => !c.includes('--dry-run'))
    expect(real.map(c => c.split(' ')[0])).toEqual(STEPS)
    for (const step of STEPS) {
      const dry = r.calls.findIndex(c => c.startsWith(`${step} `) && c.includes('--dry-run'))
      const live = r.calls.findIndex(c => c.startsWith(`${step} `) && !c.includes('--dry-run'))
      expect(dry).toBeGreaterThanOrEqual(0)
      expect(dry).toBeLessThan(live)
    }
    // 1.234 rounds up to 1.24, never down
    expect(real.every(c => c.includes('--budget-hbar=1.24') && c.includes('--network=testnet'))).toBe(true)
    expect(r.out).toMatch(/total spent so far 6\.00000000 HBAR/)
  })

  it('registers the mandate for the human delegate of the v3.1 mandates', () => {
    const r = run()
    expect(r.calls.filter(c => c.startsWith('register-mandate '))).toHaveLength(2)
    for (const c of r.calls.filter(c => c.startsWith('register-mandate '))) expect(c).toContain(DELEGATE)
  })

  it('stops at the first failure, says which step failed and how to resume, and runs nothing after it', () => {
    const r = run({ FAKE_FAIL: 'authorize-oracle' })
    expect(r.code).not.toBe(0)
    expect(r.out).toMatch(/STOP at step authorize-oracle/)
    expect(r.out).toMatch(/run the same command again/i)
    const started = r.calls.map(c => c.split(' ')[0])
    expect(started).not.toContain('propose-oracle-owner')
    expect(started.filter(s => s === 'authorize-oracle')).toHaveLength(2) // its dry run and its one real attempt, no retry
  })

  it('never sends a step whose dry run failed', () => {
    const r = run({ FAKE_DRY_FAIL: 'deploy-escrow' })
    expect(r.code).not.toBe(0)
    expect(r.out).toMatch(/STOP at step deploy-escrow/)
    expect(r.calls.filter(c => c.startsWith('deploy-escrow ') && !c.includes('--dry-run'))).toHaveLength(0)
  })

  it('resumes from the ledger record: steps already done are skipped', () => {
    fs.writeFileSync(state, JSON.stringify({
      oracleManagerUpload: { verified: true }, oracleManager: { id: '0.0.1' }, oracleAuthorization: { tx: {} }, oracleOwnerProposed: {}, oracleOwnerAccepted: {}
    }))
    const r = run()
    expect(r.code).toBe(0)
    expect(r.calls.map(c => c.split(' ')[0])).not.toContain('upload-oracle-manager')
    expect(r.calls.map(c => c.split(' ')[0])[0]).toBe('upload-escrow')
    expect(r.out).toMatch(/skip upload-oracle-manager/)
  })

  it('does not treat a started upload as done: only a verified one is skipped', () => {
    fs.writeFileSync(state, JSON.stringify({ oracleManagerUpload: { fileId: '0.0.5', ledgerBytes: 2000 } }))
    const r = run()
    expect(r.calls[0].startsWith('upload-oracle-manager ')).toBe(true)
  })

  it('refuses to go on once the total spent passes the approved total', () => {
    const r = run({ FAKE_SPENT: '40.00000000' })
    expect(r.code).not.toBe(0)
    expect(r.out).toMatch(/total spent .* passed the approved total of 141\.74/)
    // 40 x 4 = 160 > 141.74: stops after the fourth real step
    expect(r.calls.filter(c => !c.includes('--dry-run'))).toHaveLength(4)
  })

  it('a step with nothing to do (the previous escrow already closed) sends nothing', () => {
    const r = run({ FAKE_NOTHING_TO_DO: 'decommission-v3' })
    expect(r.code).toBe(0)
    expect(r.calls.filter(c => c.startsWith('decommission-v3 ') && !c.includes('--dry-run'))).toHaveLength(0)
  })

  it('plan-only mode prints the dry run of the first pending step and sends nothing', () => {
    const r = run({}, ['--plan-only'])
    expect(r.code).toBe(0)
    expect(r.calls.every(c => c.includes('--dry-run'))).toBe(true)
  })

  it('never prints a key: the runner output is passed through, and the script itself prints only steps and amounts', () => {
    const text = fs.readFileSync(SCRIPT, 'utf8')
    expect(text).not.toMatch(/\.env|PRIVATE|_KEY|cat .*key/i)
  })
})
