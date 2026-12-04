/**
 * Plan of the escrow v3.2 + CoorRe gate redeploy and of the closing of the previous escrow. It sends nothing; it
 * lists every transaction with its size, the measured testnet fee it is priced from (or says there is none), the cap
 * each is sent with (official fee schedule at the live rate) and a ceiling used to ask for the budget.
 */
import fs from 'fs'
import path from 'path'
import {
  MEASURED_TESTNET_FEES, PINNED_BYTECODE_SHA256, RECORD_QUERY_CAP_TINYBAR, pinnedBytecode, redeployPlan, feeCapTinybar, gasLimitFrom,
  FILE_CREATE_BYTES, DEFAULT_APPEND_BYTES, type GasKey
} from '../../src/scripts/lib/testnetDeploy'

const artifact = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'contracts', 'artifacts', 'contracts', `${name}.sol`, `${name}.json`), 'utf8')).bytecode
const hexBytes = (name: string) => pinnedBytecode(name, artifact(name)).length
const record = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'contracts', 'deployments', 'solo-rehearsal-escrow-v3-2-2026-11-20.json'), 'utf8'))
const RATES = [{ cent_equivalent: 153256, hbar_equivalent: 30000 }, { cent_equivalent: 151804, hbar_equivalent: 30000 }]

const base = {
  escrowHexBytes: hexBytes('PESEscrowV3'), gateHexBytes: hexBytes('CoorReMandateGate'), oracleManagerHexBytes: hexBytes('OracleManager'),
  reuseOracleManager: false, transferOracleOwnership: true, decommission: { agreements: 5, withdrawExcess: false }
}

describe('pinned bytecode', () => {
  it('accepts the compiled CoorReMandateGate and refuses any other bytes', () => {
    expect(hexBytes('CoorReMandateGate')).toBe(16218)
    const tampered = artifact('CoorReMandateGate').replace(/.$/, (c: string) => (c === '0' ? '1' : '0'))
    expect(() => pinnedBytecode('CoorReMandateGate', tampered)).toThrow(/not the pinned/)
  })

  it('pins the previous escrow, so the local copy of its closing is the contract that was deployed on 2026-10-26', () => {
    expect(PINNED_BYTECODE_SHA256.PESEscrowV3Previous).toBe('14906b31073e4404147d0a918c95f85e2d63ec3f1d15d8071cb8cb1c0c352c51')
  })
})

describe('redeployPlan', () => {
  it('lists the work in order: OracleManager and its owner, escrow, gate, wiring, then the closing of the previous escrow', () => {
    const plan = redeployPlan(base)
    expect([...new Set(plan.lines.map(l => l.step))]).toEqual([
      'upload-oracle-manager', 'deploy-oracle-manager', 'authorize-oracle', 'propose-oracle-owner', 'accept-oracle-owner',
      'upload-escrow', 'deploy-escrow', 'upload-gate', 'deploy-gate', 'set-financial-manager', 'register-mandate', 'decommission-v3'
    ])
    // The oracle is authorized before ownership moves: afterwards only the admin account can authorize
    const steps = plan.lines.map(l => l.step)
    expect(steps.indexOf('authorize-oracle')).toBeLessThan(steps.indexOf('propose-oracle-owner'))
    expect(steps.indexOf('accept-oracle-owner')).toBeLessThan(steps.indexOf('deploy-escrow'))
    expect(plan.lines).toHaveLength(64)
  })

  it('covers every byte of each bytecode exactly once: one create of 1000 and appends of 1000', () => {
    const plan = redeployPlan(base)
    for (const [step, bytes] of [['upload-escrow', 19358], ['upload-gate', 16218], ['upload-oracle-manager', 4034]] as const) {
      const uploads = plan.lines.filter(l => l.step === step)
      expect(uploads).toHaveLength(1 + Math.ceil((bytes - FILE_CREATE_BYTES) / DEFAULT_APPEND_BYTES))
      expect(uploads.reduce((t, l) => t + (l.sizeBytes ?? 0), 0)).toBe(bytes)
    }
  })

  it('prices from the measured testnet fees and adds them up exactly', () => {
    const plan = redeployPlan(base)
    expect(plan.expectedTinybar).toBe(plan.lines.reduce((t, l) => t + l.expectedTinybar, 0n))
    expect(plan.expectedTinybar).toBe(8_522_571_217n)
    expect(plan.ceilingTinybar).toBe(23_011_320_574n)
    expect(plan.capTotalTinybar).toBeNull()
    expect(plan.worstCaseTinybar).toBeNull()
    // the escrow create is the measured fee of the old escrow scaled by size, and says so
    const create = plan.lines.find(l => l.label.startsWith('ContractCreate PESEscrowV3'))!
    expect(create.expectedTinybar).toBe(BigInt(Math.round(Number(MEASURED_TESTNET_FEES.escrowCreate) * (base.escrowHexBytes / 2) / MEASURED_TESTNET_FEES.escrowCreateBytes)))
    expect(create.measured).toBe(false)
    expect(create.basis).toMatch(/scaled by size/)
  })

  it('labels every fee without its own measurement and gives it a wider ceiling', () => {
    const plan = redeployPlan(base)
    expect(plan.unmeasured).toHaveLength(21)
    expect(plan.unmeasured).toEqual(expect.arrayContaining([
      'ContractCreate OracleManager', 'ContractCreate PESEscrowV3 v3.2 (2 of 3 admin signatures)', 'ContractCreate CoorReMandateGate',
      'ContractExecute acceptOwnership (2 of 3 admin signatures)', 'ContractExecute registerMandate (2 of 3 admin signatures)'
    ]))
    for (const l of plan.lines) {
      expect(l.ceilingTinybar).toBe(l.expectedTinybar * (l.measured ? 2n : 3n))
      expect(l.basis.length).toBeGreaterThan(5)
    }
  })

  it('sets every cap from the fee schedule at the less favourable rate, with the gas limit of the Solo rehearsal plus 20%', () => {
    const plan = redeployPlan({ ...base, rates: RATES, gasUsed: record.gasUsed })
    expect(plan.capTotalTinybar).toBe(13_534_055_912n)
    expect(plan.worstCaseTinybar).toBe(14_174_055_912n)
    // worst case = every cap + the paid record query after each transaction + any value moved
    expect(plan.worstCaseTinybar).toBe(plan.capTotalTinybar! + RECORD_QUERY_CAP_TINYBAR * BigInt(plan.lines.length))
    for (const l of plan.lines) expect(l.capTinybar).toBeGreaterThan(0n)
    const create = plan.lines.find(l => l.label.startsWith('ContractCreate PESEscrowV3'))!
    expect(create.gasLimit).toBe(gasLimitFrom(record.gasUsed.escrowCreate))
    expect(create.capTinybar).toBe(feeCapTinybar({ kind: 'contractCreate', gas: create.gasLimit, keys: 3, signatures: 3, contentBytes: 160 }, RATES))
  })

  it('refuses to price a cap with a gas figure it does not have, instead of guessing', () => {
    const { pause, ...withoutPause } = record.gasUsed
    expect(() => redeployPlan({ ...base, rates: RATES, gasUsed: withoutPause })).toThrow(/No gas used recorded for pause/)
    expect(() => redeployPlan({ ...base, rates: RATES })).toThrow(/No gas used recorded/)
  })

  it('the committed Solo rehearsal holds the gas of every operation the plan prices', () => {
    const keys: GasKey[] = ['oracleManagerCreate', 'escrowCreate', 'gateCreate', 'authorizeOracle', 'proposeOwner', 'acceptOwnership', 'setFinancialManager',
      'registerMandate', 'pause', 'deactivateAgreement', 'refund', 'withdrawExcess', 'createAgreement', 'deposit']
    for (const key of keys) expect([key, Number(record.gasUsed[key]) > 0]).toEqual([key, true])
    expect(record.cycleResult).toBe('all checks passed')
  })

  it('prices the closing of the previous escrow: pause, then deactivate and refund each agreement, and the excess only if there is one', () => {
    const lines = (d: { agreements: number; withdrawExcess: boolean }) => redeployPlan({ ...base, decommission: d }).lines.filter(l => l.step === 'decommission-v3')
    expect(lines({ agreements: 0, withdrawExcess: false })).toHaveLength(1)
    expect(lines({ agreements: 2, withdrawExcess: false })).toHaveLength(1 + 2 * 2)
    expect(lines({ agreements: 2, withdrawExcess: true })).toHaveLength(1 + 2 * 2 + 1)
    expect(lines({ agreements: 1, withdrawExcess: false }).map(l => l.payer)).toEqual(['admin', 'admin', 'admin'])
    expect(() => redeployPlan({ ...base, decommission: { agreements: -1, withdrawExcess: false } })).toThrow()
    expect(redeployPlan({ ...base, decommission: undefined }).lines.some(l => l.step === 'decommission-v3')).toBe(false)
  })

  it('adds the OracleManager and the ownership transfer only when a new OracleManager is deployed', () => {
    const reused = redeployPlan({ ...base, reuseOracleManager: true, transferOracleOwnership: false })
    expect(reused.lines.map(l => l.step)).not.toContain('deploy-oracle-manager')
    expect(() => redeployPlan({ ...base, oracleManagerHexBytes: undefined })).toThrow()
    const withoutTransfer = redeployPlan({ ...base, transferOracleOwnership: false })
    expect(withoutTransfer.lines.map(l => l.step)).not.toContain('accept-oracle-owner')
  })

  it('counts agreements and deposits, keeping the moved value apart from the fees', () => {
    const plan = redeployPlan({ ...base, agreements: 4, depositTinybarPerAgreement: 600_000_000n })
    expect(plan.lines.filter(l => l.step === 'create-agreement')).toHaveLength(4)
    expect(plan.lines.filter(l => l.step === 'deposit')).toHaveLength(4)
    expect(plan.movedTinybar).toBe(2_400_000_000n)
  })

  it('refuses an invalid bytecode size', () => {
    expect(() => redeployPlan({ ...base, gateHexBytes: 0 })).toThrow()
    expect(() => redeployPlan({ ...base, escrowHexBytes: 1.5 })).toThrow()
  })
})
