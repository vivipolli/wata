/**
 * Testnet deployment guards: the retired deployer is refused in any letter case, only the
 * bytecode pinned for commit 1462dfeb is deployed, and portal key formats parse to the right type.
 */
import fs from 'fs'
import path from 'path'
import { PrivateKey } from '@hashgraph/sdk'
import {
  assertNotRetiredDeployer, pinnedBytecode, parsePrivateKey, parseAccountKey, nextUploadChunk, assertUploadedPrefix, RETIRED_DEPLOYER_ADDRESS,
  networkConfig, worstCaseTinybar, assertWithinBudget, hbarToTinybar, parseDeployArgs, PlannedTx,
  assertRoomInBudget, pilotPeriodFinished, PERIOD_STATE, appendPrivateFile,
  scheduleFeeTinycents, tinycentsToTinybar, feeCapTinybar, FeeShape, tinybarToRelayWeibar,
  mandateDocumentsDir, mandateDocumentRef
} from '../../src/scripts/lib/testnetDeploy'

const artifact = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'contracts', 'artifacts', 'contracts', `${name}.sol`, `${name}.json`), 'utf8')).bytecode

describe('assertNotRetiredDeployer', () => {
  it('refuses the retired deployer in any letter case', () => {
    expect(() => assertNotRetiredDeployer([RETIRED_DEPLOYER_ADDRESS])).toThrow('retired')
    expect(() => assertNotRetiredDeployer(['0x386960838E34953603E77A143FD87AF5E5A3351B'])).toThrow('retired')
    expect(() => assertNotRetiredDeployer(['0x' + '11'.repeat(20), null, undefined])).not.toThrow()
  })
})

describe('pinnedBytecode', () => {
  it('returns the verified bytecode as plain hex, the form ContractCreateFlow uploads', () => {
    const escrow = artifact('PESEscrowV3')
    expect(pinnedBytecode('PESEscrowV3', escrow)).toBe(escrow.slice(2))
    expect(pinnedBytecode('OracleManager', artifact('OracleManager'))).toMatch(/^[0-9a-f]+$/)
  })

  it('refuses any other bytecode or contract', () => {
    const tampered = artifact('PESEscrowV3').slice(0, -2) + '00'
    expect(() => pinnedBytecode('PESEscrowV3', tampered)).toThrow('not the pinned')
    expect(() => pinnedBytecode('PESContract', artifact('OracleManager'))).toThrow('No pinned')
  })
})

describe('bytecode upload', () => {
  const contents = Buffer.from(pinnedBytecode('PESEscrowV3', artifact('PESEscrowV3')), 'utf8')

  it('splits the upload into one create and appends that cover every byte once', () => {
    const ranges = []
    for (let next = nextUploadChunk(contents, 0); next; next = nextUploadChunk(contents, next.end)) ranges.push(next)
    expect(ranges[0]).toEqual({ start: 0, end: 1000 })
    expect(ranges.slice(1).every(r => r.end - r.start <= 1000)).toBe(true)
    expect(Buffer.concat(ranges.map(r => contents.subarray(r.start, r.end))).equals(contents)).toBe(true)
    expect(nextUploadChunk(contents, contents.length)).toBeNull()
    expect(() => nextUploadChunk(contents, contents.length + 1)).toThrow('Invalid')
  })

  it('resumes only from a file that holds an exact prefix of the bytecode', () => {
    expect(assertUploadedPrefix(contents, contents.subarray(0, 2048))).toBe(2048)
    expect(assertUploadedPrefix(contents, new Uint8Array())).toBe(0)
    const duplicated = Buffer.concat([contents.subarray(0, 2048), contents.subarray(0, 2048)])
    expect(() => assertUploadedPrefix(contents, duplicated)).toThrow('not a prefix')
    expect(() => assertUploadedPrefix(contents, Buffer.concat([contents, Buffer.from('00')]))).toThrow('not a prefix')
  })
})

describe('parseAccountKey', () => {
  it('reads raw hex as the key type the account holds on the ledger', () => {
    const ed = PrivateKey.generateED25519()
    expect(parseAccountKey('0x' + ed.toStringRaw(), ed.publicKey.toStringRaw()).type).toBe('ED25519')
    const ecdsa = PrivateKey.generateECDSA()
    expect(parseAccountKey('0x' + ecdsa.toStringRaw(), ecdsa.publicKey.toStringRaw()).type).toBe('secp256k1')
  })

  it('refuses a key that is not the account key', () => {
    const ed = PrivateKey.generateED25519()
    expect(() => parseAccountKey('0x' + ed.toStringRaw(), PrivateKey.generateED25519().publicKey.toStringRaw())).toThrow('does not match')
  })
})

describe('parsePrivateKey', () => {
  it('reads 0x hex as ECDSA and DER with its own type', () => {
    const ecdsa = PrivateKey.generateECDSA()
    expect(parsePrivateKey('0x' + ecdsa.toStringRaw()).publicKey.toStringRaw()).toBe(ecdsa.publicKey.toStringRaw())
    const ed = PrivateKey.generateED25519()
    expect(parsePrivateKey(ed.toStringDer()).publicKey.toStringRaw()).toBe(ed.publicKey.toStringRaw())
    expect(() => parsePrivateKey('abc')).toThrow()
  })
})

describe('networkConfig', () => {
  it('accepts only testnet and a loopback Solo; mainnet and unknown names are refused', () => {
    expect(networkConfig('testnet', {}).mirror).toBe('https://testnet.mirrornode.hedera.com')
    const solo = { SOLO_NODE_ADDRESS: '127.0.0.1:35211', SOLO_MIRROR_URL: 'http://127.0.0.1:38081', SOLO_CHAIN_ID: '298' }
    expect(networkConfig('solo', solo).node).toEqual({ address: '127.0.0.1:35211', account: '0.0.3' })
    expect(networkConfig('solo', solo).chainId).toBe(298)
    expect(networkConfig('testnet', {}).chainId).toBe(296)
    expect(() => networkConfig('mainnet', {})).toThrow('Unsupported network mainnet')
    expect(() => networkConfig(undefined, {})).toThrow('Unsupported network')
  })

  it('refuses a Solo rehearsal pointed at a non-loopback node or mirror', () => {
    const ok = { SOLO_NODE_ADDRESS: '127.0.0.1:35211', SOLO_MIRROR_URL: 'http://127.0.0.1:38081', SOLO_CHAIN_ID: '298' }
    expect(() => networkConfig('solo', { ...ok, SOLO_NODE_ADDRESS: '35.237.200.180:50211' })).toThrow('SOLO_NODE_ADDRESS')
    expect(() => networkConfig('solo', { ...ok, SOLO_MIRROR_URL: 'https://testnet.mirrornode.hedera.com' })).toThrow('SOLO_MIRROR_URL')
  })

  it('has no default Solo addresses: a missing node, mirror or chain id stops before anything is stored', () => {
    const ok = { SOLO_NODE_ADDRESS: '127.0.0.1:35211', SOLO_MIRROR_URL: 'http://127.0.0.1:38081', SOLO_CHAIN_ID: '298' }
    expect(() => networkConfig('solo', { ...ok, SOLO_NODE_ADDRESS: undefined })).toThrow('SOLO_NODE_ADDRESS is required')
    expect(() => networkConfig('solo', { ...ok, SOLO_MIRROR_URL: undefined })).toThrow('SOLO_MIRROR_URL is required')
    expect(() => networkConfig('solo', { ...ok, SOLO_CHAIN_ID: undefined })).toThrow('SOLO_CHAIN_ID is required')
  })

  it('refuses a public Hedera chain id for a Solo rehearsal', () => {
    const ok = { SOLO_NODE_ADDRESS: '127.0.0.1:35211', SOLO_MIRROR_URL: 'http://127.0.0.1:38081' }
    for (const id of ['295', '296', '297']) expect(() => networkConfig('solo', { ...ok, SOLO_CHAIN_ID: id })).toThrow('public Hedera chain id')
  })
})

describe('budget', () => {
  const plan: PlannedTx[] = [
    { label: 'FileCreate', payer: 'operator', maxFeeTinybar: 500_000_000n, expected: 'measured' },
    { label: 'deposit', payer: 'funder', maxFeeTinybar: 200_000_000n, valueTinybar: 600_000_000n, expected: 'measured' }
  ]

  it('counts every fee cap and every value moved as the worst case', () => {
    expect(worstCaseTinybar(plan)).toBe(1_300_000_000n)
    expect(() => worstCaseTinybar([{ ...plan[0], maxFeeTinybar: 0n }])).toThrow('no fee cap')
  })

  it('sends a plan only within the approved budget, and only with a budget', () => {
    expect(assertWithinBudget(plan, 1_300_000_000n)).toBe(1_300_000_000n)
    expect(() => assertWithinBudget(plan, 1_299_999_999n)).toThrow('exceeds the budget')
    expect(() => assertWithinBudget(plan, null)).toThrow('--budget-hbar')
    expect(assertWithinBudget([], null)).toBe(0n)
  })

  it('reads HBAR amounts exactly, up to 8 decimals', () => {
    expect(hbarToTinybar('2')).toBe(200_000_000n)
    expect(hbarToTinybar('0.00000001')).toBe(1n)
    expect(() => hbarToTinybar('1.000000001')).toThrow('Invalid')
    expect(() => hbarToTinybar('-1')).toThrow('Invalid')
  })
})

describe('parseDeployArgs', () => {
  it('reads the step, its parameters and the safety options', () => {
    const args = parseDeployArgs(['upload-escrow', '0.0.5', '--network=solo', '--dry-run', '--budget-hbar=3.5', '--append-bytes=1024'])
    expect(args).toEqual({ step: 'upload-escrow', params: ['0.0.5'], network: 'solo', dryRun: true, budgetTinybar: 350_000_000n, appendBytes: 1024, managerDelaySec: null })
    expect(parseDeployArgs(['read']).appendBytes).toBe(1000)
    expect(parseDeployArgs(['deploy-escrow', '--manager-delay-sec=20']).managerDelaySec).toBe(20)
  })

  it('refuses unknown options and append sizes outside 1..4096', () => {
    expect(() => parseDeployArgs(['read', '--force'])).toThrow('Unknown option')
    expect(() => parseDeployArgs(['upload-escrow', '--append-bytes=4097'])).toThrow('--append-bytes')
    expect(() => parseDeployArgs(['upload-escrow', '--append-bytes=0'])).toThrow('--append-bytes')
  })

  it('keeps the manager change delay inside what the contract accepts (1 second to 30 days)', () => {
    for (const bad of ['0', '-1', '1.5', 'abc', String(30 * 24 * 60 * 60 + 1)]) {
      expect(() => parseDeployArgs(['deploy-escrow', `--manager-delay-sec=${bad}`])).toThrow('--manager-delay-sec')
    }
    expect(parseDeployArgs(['deploy-escrow', `--manager-delay-sec=${30 * 24 * 60 * 60}`]).managerDelaySec).toBe(30 * 24 * 60 * 60)
  })

  it('uploads with the chosen append size', () => {
    const contents = Buffer.alloc(5000)
    expect(nextUploadChunk(contents, 2048, 1024)).toEqual({ start: 2048, end: 3072 })
  })
})

describe('fee caps from the official schedule', () => {
  // Fees charged on Solo (rate 12 cents per HBAR) on 2026-10-26, read from its Mirror Node
  const solo = { cent_equivalent: 12, hbar_equivalent: 1 }
  const measured: Array<[string, FeeShape, bigint]> = [
    ['FileCreate 2048 bytes', { kind: 'fileCreate', contentBytes: 2048, keys: 1 }, 136_608_332n],
    ['FileAppend 4096 bytes', { kind: 'fileAppend', contentBytes: 4096 }, 323_966_666n],
    ['FileAppend 2142 bytes', { kind: 'fileAppend', contentBytes: 2142 }, 144_858_333n],
    ['FileDelete', { kind: 'fileDelete' }, 5_833_333n],
    ['ContractCreate OracleManager (gas used 407097)', { kind: 'contractCreate', gas: 407_097 }, 862_237_220n],
    ['ContractCreate PESEscrowV3 (gas limit, 3 admin keys, 3 signatures)', { kind: 'contractCreate', gas: 1_848_551, keys: 3, signatures: 3 }, 952_014_675n],
    ['ContractCall authorizeOracle (gas limit)', { kind: 'contractCall', gas: 119_285 }, 6_540_875n],
    ['CryptoCreate threshold 2-of-3', { kind: 'cryptoCreate', keys: 3 }, 58_333_333n],
    ['CryptoCreate ECDSA', { kind: 'cryptoCreate', keys: 1 }, 41_666_666n]
  ]

  it.each(measured)('never falls below what Solo charged: %s', (_label, shape, charged) => {
    const fee = tinycentsToTinybar(scheduleFeeTinycents(shape), solo)
    expect(fee).toBeGreaterThanOrEqual(charged)
    // Close to the charge where nothing is bounded from above (file and account transactions)
    if (shape.kind !== 'contractCreate' && shape.kind !== 'contractCall') expect(fee * 100n).toBeLessThanOrEqual(charged * 110n)
  })

  it('explains the testnet refusal: a 4096-byte append needs more than a 5 HBAR cap', () => {
    // Testnet rate when the append was refused twice with INSUFFICIENT_TX_FEE (Mirror Node)
    const testnet = { cent_equivalent: 230_911, hbar_equivalent: 30_000 }
    expect(tinycentsToTinybar(scheduleFeeTinycents({ kind: 'fileAppend', contentBytes: 4096 }), testnet)).toBeGreaterThan(500_000_000n)
    expect(tinycentsToTinybar(scheduleFeeTinycents({ kind: 'fileAppend', contentBytes: 1000 }), testnet)).toBeLessThan(100_000_000n)
  })

  it('caps at 20% above the schedule fee at the less favourable rate', () => {
    const shape: FeeShape = { kind: 'fileDelete' }
    const atSolo = tinycentsToTinybar(scheduleFeeTinycents(shape), solo)
    expect(feeCapTinybar(shape, [{ cent_equivalent: 15, hbar_equivalent: 1 }, solo])).toBe((atSolo * 12n + 9n) / 10n)
  })
})


describe('pilot run budget is checked before each step', () => {
  const step = (cap: bigint, value?: bigint): PlannedTx[] => [{ label: 'tx', payer: 'op', maxFeeTinybar: cap, valueTinybar: value, expected: 'test' }]

  it('allows a step whose worst case fits what is left, exactly up to the budget', () => {
    expect(assertRoomInBudget('s', 0n, step(50_000_000n, 200_000_000n), 250_000_000n)).toBe(250_000_000n)
    expect(assertRoomInBudget('s', 100n, step(50n), 150n)).toBe(50n)
  })

  it('refuses a step that could exceed the budget, before anything is sent', () => {
    expect(() => assertRoomInBudget('deposit', 100n, step(50n, 1n), 150n)).toThrow('deposit: worst case 51')
  })

  it('treats a balance that went up as nothing spent, never as extra budget', () => {
    expect(() => assertRoomInBudget('s', -1_000n, step(101n), 100n)).toThrow('worst case 101')
  })

  it('refuses a step with a transaction that has no fee cap', () => {
    expect(() => assertRoomInBudget('s', 0n, step(0n), 1_000n)).toThrow('no fee cap')
  })

  it('parses the approved budget exactly (no float): 0.1 HBAR is 10000000 tinybar', () => {
    expect(hbarToTinybar('0.1')).toBe(10_000_000n)
    expect(hbarToTinybar('123456789.12345678')).toBe(12_345_678_912_345_678n)
    expect(() => hbarToTinybar('1e3')).toThrow('Invalid HBAR amount')
  })
})

describe('pilot period completion follows the contract state machine', () => {
  it('finishes a paid period only once its release is recorded', () => {
    for (const s of [PERIOD_STATE.PendingApproval, PERIOD_STATE.Approved, PERIOD_STATE.Released]) {
      expect(pilotPeriodFinished(s, null)).toBe(false)
      expect(pilotPeriodFinished(s, '0.0.1@1.2')).toBe(true)
    }
  })

  it('finishes a period that ended on-chain without payment', () => {
    expect(pilotPeriodFinished(PERIOD_STATE.BelowThreshold, null)).toBe(true)
    expect(pilotPeriodFinished(PERIOD_STATE.ClosedNoPay, null)).toBe(true)
  })

  it('never treats a manager rejection, an expiry or an unknown state as finished', () => {
    for (const s of [PERIOD_STATE.None, PERIOD_STATE.Rejected, PERIOD_STATE.InReview, 8, 255]) {
      expect(pilotPeriodFinished(s, null)).toBe(false)
    }
  })

  it('matches the PeriodState order of the compiled contract', () => {
    const abi = JSON.parse(require('fs').readFileSync(require('path').resolve(__dirname, '../../../contracts/artifacts/contracts/PESEscrowV3.sol/PESEscrowV3.json'), 'utf8')).abi
    const getPeriod = abi.find((f: any) => f.name === 'getPeriod')
    expect(getPeriod.outputs[0].components[0].internalType).toBe('enum PESEscrowV3.PeriodState')
    const source = require('fs').readFileSync(require('path').resolve(__dirname, '../../../contracts/contracts/PESEscrowV3.sol'), 'utf8')
    const declared = /enum PeriodState \{([^}]*)\}/.exec(source)![1].split(',').map((x: string) => x.trim())
    expect(declared).toEqual(Object.keys(PERIOD_STATE))
    expect(declared).toEqual([...require('../../src/services/escrow').PERIOD_STATES])
  })
})

describe('generated keys are stored readable by the owner only', () => {
  const os = require('os'); const fs = require('fs'); const path = require('path')
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wata-keys-')) })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  it('tightens an existing world-readable file before appending', () => {
    const file = path.join(dir, '.env')
    fs.writeFileSync(file, 'A=1\n', { mode: 0o644 })
    fs.chmodSync(file, 0o644)
    appendPrivateFile(file, 'B=2\n')
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(fs.readFileSync(file, 'utf8')).toBe('A=1\nB=2\n')
  })

  it('creates a new file readable by the owner only', () => {
    const file = path.join(dir, 'new.env')
    appendPrivateFile(file, 'C=3\n')
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  })
})

describe('tinybarToRelayWeibar', () => {
  it('scales tinybar to the weibar the JSON-RPC relay expects, exactly', () => {
    expect(tinybarToRelayWeibar('200000000')).toBe(2_000_000_000_000_000_000n)
    expect(tinybarToRelayWeibar(1n)).toBe(10_000_000_000n)
    expect(tinybarToRelayWeibar('0')).toBe(0n)
    // Far beyond 2^53: no precision lost
    expect(tinybarToRelayWeibar('123456789012345678901')).toBe(123456789012345678901n * 10_000_000_000n)
  })

  it('refuses anything that is not a whole, non-negative amount of tinybar', () => {
    for (const bad of ['1.5', '-1', '1e8', '', ' 1', '0x10', '01']) expect(() => tinybarToRelayWeibar(bad)).toThrow('non-negative integer')
    expect(() => tinybarToRelayWeibar(-1n)).toThrow('non-negative integer')
  })
})

describe('mandate documents stay private and the public record names the file only', () => {
  const root = path.resolve(__dirname, '../../..')
  const outside = path.join(path.parse(root).root, 'var', 'mandate-docs')
  const neverIgnored = () => false

  it('testnet needs MANDATE_DOCUMENTS_DIR as an absolute path (no folder inside the repository by default)', () => {
    expect(() => mandateDocumentsDir(networkConfig('testnet', {}), root, {}, neverIgnored)).toThrow('MANDATE_DOCUMENTS_DIR')
    expect(() => mandateDocumentsDir(networkConfig('testnet', {}), root, { MANDATE_DOCUMENTS_DIR: 'docs' }, neverIgnored)).toThrow('MANDATE_DOCUMENTS_DIR')
    expect(mandateDocumentsDir(networkConfig('testnet', {}), root, { MANDATE_DOCUMENTS_DIR: outside }, neverIgnored)).toBe(outside)
  })

  it('a folder inside the repository that git does not ignore is refused', () => {
    expect(() => mandateDocumentsDir(networkConfig('testnet', {}), root, { MANDATE_DOCUMENTS_DIR: path.join(root, 'docs') }, neverIgnored))
      .toThrow('inside the repository')
  })

  it('the record keeps the file name, never the folder', () => {
    const ref = mandateDocumentRef(path.join(outside, 'mandate-' + 'ab'.repeat(32) + '.json'))
    expect(ref).toEqual({ documentFile: 'mandate-' + 'ab'.repeat(32) + '.json' })
    expect(JSON.stringify(ref)).not.toContain(outside)
  })

  it('no public deployment record holds an absolute path', () => {
    const dir = path.join(root, 'contracts', 'deployments')
    for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8')
      expect({ file, absolute: /"(\/|[A-Za-z]:\\\\)[^"]*"/.test(text) }).toEqual({ file, absolute: false })
    }
  })
})
