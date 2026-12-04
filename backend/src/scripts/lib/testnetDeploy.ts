import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { PrivateKey } from '@hashgraph/sdk'
import { PERIOD_STATES, type PeriodState } from '../../services/escrow'
import { parsePrivateKey } from '../../services/operatorKey'

/**
 * Guards for the escrow v3 testnet deployment. Pure functions, so they can be tested without a
 * network: the retired deployer is refused, only the pinned bytecode is deployed, and keys are
 * parsed in the formats the Hedera portal exports.
 */

// Deployer of the 2025 contracts; it is retired and must never be used on any network.
// Public address of the retired (compromised) deployer account.
export const RETIRED_DEPLOYER_ADDRESS = '0x386960838e34953603e77a143fd87af5e5a3351b'

// sha256 of the creation bytecode (solc 0.8.28, optimizer 200 runs, viaIR, evmVersion paris), compiled
// clean from contracts/ at v3.2 (audit fixes of 2026-11-20). History: the 2026-10-26 testnet deployment
// of the escrow used 14906b31... (commit 1462dfeb), the v3.1 escrow b00bc0f9..., its OracleManager
// 137dde29... and the verified gate 1eb778a6.... CoorRe's hedera/reference/wata.lock.json must be
// re-pinned to the gate value below before a redeploy.
export const PINNED_BYTECODE_SHA256: Record<string, string> = {
  PESEscrowV3: 'f8756246cf0ad287d992b224ed53fe12a24650b8a963a2587d832844e64ae951',
  OracleManager: '44226e7d942111b5de6f7910ef9e04d94e7d67ee977371ef4ce48af3217ca385',
  // CoorRe gate v3.2: reopen(), audit hash passed to approve and reject, licence named in the source
  CoorReMandateGate: 'ff00263c3e799a6d1b871703560f3d0c29785c939e667713ad35a7eaae3e740c',
  // The escrow deployed on testnet on 2026-10-26 (commit 1462dfeb), recompiled to rehearse its closing on Solo
  PESEscrowV3Previous: '14906b31073e4404147d0a918c95f85e2d63ec3f1d15d8071cb8cb1c0c352c51'
}

export const TESTNET_CHAIN_ID = 296
export const TESTNET_MIRROR = 'https://testnet.mirrornode.hedera.com'

export function assertNotRetiredDeployer(addresses: Array<string | null | undefined>): void {
  for (const address of addresses) {
    if (address && address.toLowerCase() === RETIRED_DEPLOYER_ADDRESS) {
      throw new Error('Refusing to use the retired deployer account')
    }
  }
}

/**
 * Returns the creation bytecode as hex (no 0x), only if the sha256 of its bytes is the pinned one.
 * ContractCreateFlow uploads it as hex text; raw bytes fail with ERROR_DECODING_BYTESTRING.
 */
export function pinnedBytecode(contract: string, bytecodeHex: string): string {
  const expected = PINNED_BYTECODE_SHA256[contract]
  if (!expected) throw new Error(`No pinned bytecode hash for ${contract}`)
  const bytes = Buffer.from(bytecodeHex.replace(/^0x/, ''), 'hex')
  const actual = crypto.createHash('sha256').update(bytes).digest('hex')
  if (actual !== expected) {
    throw new Error(`${contract} bytecode sha256 ${actual} is not the pinned ${expected}`)
  }
  return bytes.toString('hex')
}

// Bytecode upload: each file transaction includes 1000 state bytes in its base fee (official schedule),
// so chunks of 1000 bytes cost the least; 4096 bytes is the most the SDK puts in one append
export const FILE_CREATE_BYTES = 1000
export const DEFAULT_APPEND_BYTES = 1000
export const FILE_APPEND_BYTES = 4096

/** Byte range of the next upload transaction; null once the whole content is on the ledger. */
export function nextUploadChunk(contents: Uint8Array, uploaded: number, appendBytes = DEFAULT_APPEND_BYTES): { start: number; end: number } | null {
  if (!Number.isInteger(uploaded) || uploaded < 0 || uploaded > contents.length) throw new Error(`Invalid uploaded size ${uploaded}`)
  if (uploaded === contents.length) return null
  const size = uploaded === 0 ? FILE_CREATE_BYTES : appendBytes
  return { start: uploaded, end: Math.min(uploaded + size, contents.length) }
}

/**
 * Returns how many bytes of the expected content a ledger file already holds. Refuses a file that is
 * not an exact prefix, so an upload is never resumed on top of wrong or duplicated bytes.
 */
export function assertUploadedPrefix(expected: Uint8Array, stored: Uint8Array): number {
  // A longer file fails too: the expected slice is then shorter than what is stored
  if (!Buffer.from(expected.subarray(0, stored.length)).equals(Buffer.from(stored))) {
    throw new Error('The bytecode file on the ledger is not a prefix of the pinned bytecode')
  }
  return stored.length
}

/**
 * Raw 32-byte hex can be an ED25519 or an ECDSA key: picks the type whose public key is the one the
 * account holds on the ledger (Mirror Node key value). Refuses a key that matches neither.
 */
export function parseAccountKey(raw: string, ledgerPublicKeyHex: string): PrivateKey {
  const expected = ledgerPublicKeyHex.toLowerCase().replace(/^0x/, '')
  const hex = raw.replace(/^0x/, '')
  const candidates: PrivateKey[] = []
  if (/^30[0-9a-fA-F]{94,}$/.test(raw)) candidates.push(PrivateKey.fromStringDer(raw))
  if (/^[0-9a-fA-F]{64}$/.test(hex)) candidates.push(PrivateKey.fromStringED25519(hex), PrivateKey.fromStringECDSA(hex))
  const match = candidates.find(k => k.publicKey.toStringRaw().toLowerCase() === expected)
  if (!match) throw new Error('The private key does not match the public key of the account on the ledger')
  return match
}

// One parser for every private key the backend and its scripts read.
export { parsePrivateKey }

// Deployment networks. Mainnet is not a supported value: it is refused like any unknown name.
export type NetworkName = 'testnet' | 'solo'
export interface NetworkConfig {
  name: NetworkName
  mirror: string
  // Local consensus node; testnet uses the SDK address book
  node: { address: string; account: string } | null
  hashscan: string | null
  // Prefix of the role key variables: WATA_<prefix>_ADMIN_KEY_1 and so on
  keyPrefix: string
  // EVM chain id written into mandate and decision documents (testnet 296; a Solo network has its own)
  chainId: number
}

const LOOPBACK_NODE = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/
const LOOPBACK_URL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/

export function networkConfig(name: string | undefined, env: Record<string, string | undefined>): NetworkConfig {
  if (name === 'testnet') {
    return { name, mirror: TESTNET_MIRROR, node: null, hashscan: 'https://hashscan.io/testnet', keyPrefix: 'TESTNET', chainId: 296 }
  }
  if (name === 'solo') {
    // No defaults: the consensus port changes between Solo versions (50211 before 0.63, 35211 after),
    // and a wrong port must stop the step before any key is stored
    const node = env.SOLO_NODE_ADDRESS
    const mirror = env.SOLO_MIRROR_URL
    if (!node) throw new Error('SOLO_NODE_ADDRESS is required (e.g. 127.0.0.1:35211 for Solo 0.95)')
    if (!mirror) throw new Error('SOLO_MIRROR_URL is required (e.g. http://127.0.0.1:38081)')
    // A local rehearsal must never reach a shared network by mistake
    if (!LOOPBACK_NODE.test(node)) throw new Error('SOLO_NODE_ADDRESS must be a loopback address')
    if (!LOOPBACK_URL.test(mirror)) throw new Error('SOLO_MIRROR_URL must be a loopback address')
    const chainId = Number(env.SOLO_CHAIN_ID)
    // The local chain id is read from the relay (eth_chainId); public Hedera ids are refused so a
    // rehearsal document can never be mistaken for a mainnet, testnet or previewnet one
    if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error('SOLO_CHAIN_ID is required: the eth_chainId of the local relay')
    if ([295, 296, 297].includes(chainId)) throw new Error('SOLO_CHAIN_ID must not be a public Hedera chain id (295, 296, 297)')
    return { name, mirror: mirror.replace(/\/$/, ''), node: { address: node, account: env.SOLO_NODE_ACCOUNT ?? '0.0.3' }, hashscan: null, keyPrefix: 'SOLO', chainId }
  }
  throw new Error(`Unsupported network ${name ?? '(none)'}: use --network=testnet or --network=solo (mainnet is never used)`)
}

/**
 * Where a network keeps its secrets file and the v3.2 deployment record. Testnet: the contracts
 * folder (secrets ignored by git, public record in contracts/deployments). Solo: an absolute
 * SOLO_WORK_DIR outside the repository or ignored by git, so rehearsal keys never reach a commit.
 */
export function deploymentPaths(net: NetworkConfig, root: string, env: Record<string, string | undefined>,
  isIgnored: (dir: string) => boolean): { env: string; state: string } {
  const secrets = '.env'
  if (net.name === 'testnet') {
    return { env: path.join(root, 'contracts', secrets), state: path.join(root, 'contracts', 'deployments', 'hedera-testnet-escrow-v3-2.json') }
  }
  const dir = env.SOLO_WORK_DIR
  if (!dir || !path.isAbsolute(dir)) throw new Error('SOLO_WORK_DIR must be an absolute path')
  if (path.resolve(dir).startsWith(root + path.sep) && !isIgnored(dir)) {
    throw new Error('SOLO_WORK_DIR is inside the repository and not ignored by git')
  }
  return { env: path.join(dir, secrets), state: path.join(dir, 'escrow-v3-2-state.json') }
}

/**
 * Where registered mandate documents are kept: outside git (MANDATE_DOCUMENTS_DIR, an absolute path, for
 * testnet; the work directory for Solo). The registered id is the hash of the file, so the file must
 * survive and stay private.
 */
export function mandateDocumentsDir(net: NetworkConfig, root: string, env: Record<string, string | undefined>,
  isIgnored: (dir: string) => boolean): string {
  if (net.name === 'testnet' && (!env.MANDATE_DOCUMENTS_DIR || !path.isAbsolute(env.MANDATE_DOCUMENTS_DIR))) {
    throw new Error('MANDATE_DOCUMENTS_DIR must be an absolute path outside the repository (or ignored by git)')
  }
  const dir = net.name === 'testnet'
    ? env.MANDATE_DOCUMENTS_DIR as string
    : path.join(deploymentPaths(net, root, env, isIgnored).state, '..', 'mandatos')
  const resolved = path.resolve(dir)
  if (resolved.startsWith(root + path.sep) && !isIgnored(resolved)) throw new Error(`${resolved} is inside the repository and not ignored by git`)
  return resolved
}

/**
 * What the deployment record keeps about a mandate document. The record is public (contracts/deployments
 * for testnet), so it names the file only: the folder is a private location on the operator's machine.
 */
export function mandateDocumentRef(documentPath: string): { documentFile: string } {
  return { documentFile: path.basename(documentPath) }
}

/**
 * msg.value for a transaction sent through the Hedera JSON-RPC relay. The relay takes value in weibar
 * (18 decimals, like wei) and the contract sees tinybar (8 decimals): 1 tinybar = 10^10 weibar. Only
 * whole tinybar can be sent, so the input is an integer amount of tinybar (decimal string or bigint).
 */
export function tinybarToRelayWeibar(tinybar: bigint | string): bigint {
  const value = typeof tinybar === 'bigint' ? tinybar : /^(0|[1-9][0-9]*)$/.test(tinybar) ? BigInt(tinybar) : null
  if (value === null || value < 0n) throw new Error('tinybar must be a non-negative integer')
  return value * 10_000_000_000n
}

/** One transaction or paid query a step may send, with its explicit fee cap and any HBAR it moves. */
export interface PlannedTx {
  label: string
  payer: string
  maxFeeTinybar: bigint
  valueTinybar?: bigint
  // Where the expected cost comes from: a cited measurement, or "no measured basis"
  expected: string
}

/** The most a plan can cost: every fee cap plus every value moved. Refuses an entry without a cap. */
export function worstCaseTinybar(plan: PlannedTx[]): bigint {
  return plan.reduce((total, tx) => {
    if (tx.maxFeeTinybar <= 0n) throw new Error(`${tx.label} has no fee cap`)
    return total + tx.maxFeeTinybar + (tx.valueTinybar ?? 0n)
  }, 0n)
}

/** A plan is sent only if its worst case fits the budget the user approved for the step. */
export function assertWithinBudget(plan: PlannedTx[], budgetTinybar: bigint | null): bigint {
  const worst = worstCaseTinybar(plan)
  if (plan.length === 0) return worst
  if (budgetTinybar === null) throw new Error('This step sends transactions: pass the approved budget with --budget-hbar=<amount>')
  if (worst > budgetTinybar) throw new Error(`Worst case ${worst} tinybar exceeds the budget of ${budgetTinybar} tinybar`)
  return worst
}

/**
 * Run-level budget for scripts that send several steps: a step is sent only if its worst case
 * (every fee cap plus every value moved) still fits in what is left of the approved budget.
 * Checked BEFORE sending, so the budget is never exceeded, not merely reported afterwards.
 */
export function assertRoomInBudget(label: string, spentTinybar: bigint, plan: PlannedTx[], budgetTinybar: bigint): bigint {
  const worst = worstCaseTinybar(plan)
  const spent = spentTinybar > 0n ? spentTinybar : 0n
  if (spent + worst > budgetTinybar) {
    throw new Error(`${label}: worst case ${worst} tinybar does not fit, ${spent} of the ${budgetTinybar} tinybar budget already spent`)
  }
  return worst
}

// PESEscrowV3.PeriodState on the wire (uint8), in declaration order
// Numeric codes derived from the single list in services/escrow.ts (which mirrors the contract enum order)
export const PERIOD_STATE = Object.fromEntries(PERIOD_STATES.map((name, code) => [name, code])) as { readonly [K in PeriodState]: number }

/**
 * A pilot period is finished when it was paid (the release is recorded) or ended without payment
 * on-chain (below the threshold, or closed by the admin). A manager rejection or an expiry is not
 * finished: it needs a human decision, so the run stops there instead of skipping it.
 */
export function pilotPeriodFinished(stateCode: number, releaseTx: string | null | undefined): boolean {
  if (stateCode === PERIOD_STATE.PendingApproval || stateCode === PERIOD_STATE.Approved || stateCode === PERIOD_STATE.Released) return !!releaseTx
  return stateCode === PERIOD_STATE.BelowThreshold || stateCode === PERIOD_STATE.ClosedNoPay
}

/**
 * Appends to a file that holds secrets and leaves it readable by its owner only. The mode option of
 * appendFileSync applies only when it creates the file, so an existing file with wider permissions is
 * tightened before the write and checked after it.
 */
export function appendPrivateFile(file: string, text: string): void {
  if (fs.existsSync(file)) fs.chmodSync(file, 0o600)
  fs.appendFileSync(file, text, { mode: 0o600 })
  fs.chmodSync(file, 0o600)
  const mode = fs.statSync(file).mode & 0o777
  if (mode !== 0o600) throw new Error(`${file} must be readable by its owner only (mode ${mode.toString(8)})`)
}

export function hbarToTinybar(value: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(value)
  if (!match) throw new Error(`Invalid HBAR amount ${value}`)
  return BigInt(match[1]) * 100_000_000n + BigInt((match[2] ?? '').padEnd(8, '0'))
}

// PESEscrowV3.MAX_MANAGER_CHANGE_DELAY (30 days); the contract refuses a larger value at deploy
export const MAX_MANAGER_DELAY_SEC = 30 * 24 * 60 * 60

export interface DeployArgs {
  step: string
  params: string[]
  network: string | undefined
  dryRun: boolean
  budgetTinybar: bigint | null
  appendBytes: number
  // Delay of a financial manager change, fixed in the escrow constructor; null = the default
  managerDelaySec: number | null
}

export function parseDeployArgs(argv: string[]): DeployArgs {
  const args: DeployArgs = { step: '', params: [], network: undefined, dryRun: false, budgetTinybar: null, appendBytes: DEFAULT_APPEND_BYTES, managerDelaySec: null }
  for (const arg of argv) {
    if (arg === '--dry-run') args.dryRun = true
    else if (arg.startsWith('--network=')) args.network = arg.slice('--network='.length)
    else if (arg.startsWith('--budget-hbar=')) args.budgetTinybar = hbarToTinybar(arg.slice('--budget-hbar='.length))
    else if (arg.startsWith('--append-bytes=')) {
      const size = Number(arg.slice('--append-bytes='.length))
      if (!Number.isInteger(size) || size < 1 || size > FILE_APPEND_BYTES) throw new Error(`--append-bytes must be an integer from 1 to ${FILE_APPEND_BYTES}`)
      args.appendBytes = size
    } else if (arg.startsWith('--manager-delay-sec=')) {
      const seconds = Number(arg.slice('--manager-delay-sec='.length))
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_MANAGER_DELAY_SEC) throw new Error(`--manager-delay-sec must be an integer from 1 to ${MAX_MANAGER_DELAY_SEC}`)
      args.managerDelaySec = seconds
    } else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`)
    else if (!args.step) args.step = arg
    else args.params.push(arg)
  }
  return args
}

/**
 * Official simple fee schedule in tinycents (10^-8 US cent): hiero-consensus-node v0.78.1 (testnet) and
 * v0.77.2 (Solo), hedera-file-service-impl genesis/simpleFeesSchedules.json, same values in both.
 * The node refuses a transaction whose fee cap is below the fee computed from it (SolvencyPreCheck:
 * INSUFFICIENT_TX_FEE), so every cap is derived from this schedule, never guessed.
 */
export const SIMPLE_FEES = {
  nodeBase: 100_000n,
  processingBytesIncluded: 1350,
  processingByte: 10_000n,
  signaturesIncluded: 1,
  signature: 100_000n,
  networkMultiplier: 9n,
  stateBytesIncluded: 1000,
  stateByte: 1_000_000n,
  keysIncluded: 1,
  key: 100_000_000n,
  gas: 852n,
  base: { fileCreate: 499_000_000n, fileAppend: 499_000_000n, fileDelete: 69_000_000n, contractCreate: 9_999_000_000n, contractCall: 0n, cryptoCreate: 499_000_000n }
}

export type FeeKind = keyof typeof SIMPLE_FEES.base
export interface FeeShape {
  kind: FeeKind
  contentBytes?: number
  keys?: number
  gas?: number
  signatures?: number
}

// Upper bound of the transaction size: payload plus overhead (170-215 bytes measured on Solo for
// single-signature file transactions), with margin, plus each extra signature
const TX_OVERHEAD_BYTES = 400
const EXTRA_SIGNATURE_BYTES = 100

const above = (count: number, included: number) => BigInt(Math.max(0, count - included))

/** Fee the schedule assigns to a transaction, in tinycents; gas is counted at its limit (an upper bound). */
export function scheduleFeeTinycents(shape: FeeShape): bigint {
  const f = SIMPLE_FEES
  const signatures = shape.signatures ?? 1
  const content = shape.contentBytes ?? 0
  const txBytes = content + TX_OVERHEAD_BYTES + (signatures - 1) * EXTRA_SIGNATURE_BYTES
  const node = f.nodeBase + above(txBytes, f.processingBytesIncluded) * f.processingByte + above(signatures, f.signaturesIncluded) * f.signature
  const keys = above(shape.keys ?? 0, f.keysIncluded) * f.key
  const gas = BigInt(shape.gas ?? 0) * f.gas
  const state = above(content, f.stateBytesIncluded) * f.stateByte
  const service = {
    fileCreate: keys + state,
    fileAppend: state,
    fileDelete: 0n,
    contractCreate: keys + gas,
    contractCall: gas,
    cryptoCreate: keys
  }[shape.kind]
  return node + node * f.networkMultiplier + f.base[shape.kind] + service
}

export interface ExchangeRate { cent_equivalent: number; hbar_equivalent: number }

/** Converts tinycents to tinybar at a network exchange rate, rounding up. */
export function tinycentsToTinybar(tinycents: bigint, rate: ExchangeRate): bigint {
  const numerator = tinycents * BigInt(rate.hbar_equivalent)
  const denominator = BigInt(rate.cent_equivalent)
  return (numerator + denominator - 1n) / denominator
}

/**
 * Fee cap for a transaction: the schedule fee at the less favourable of the current and next exchange
 * rates (the rate can change while the transaction is valid), plus 20%.
 */
export function feeCapTinybar(shape: FeeShape, rates: ExchangeRate[]): bigint {
  const fee = rates.reduce((max, rate) => {
    const value = tinycentsToTinybar(scheduleFeeTinycents(shape), rate)
    return value > max ? value : max
  }, 0n)
  return (fee * 12n + 9n) / 10n
}



/**
 * Fees charged on testnet on 2026-10-26, read from contracts/deployments/hedera-testnet-escrow-v3.json
 * (transaction records). They are the basis of the offline redeploy plan; a fee with no measurement is
 * labelled as such and priced from the closest measured reference.
 */
export const MEASURED_TESTNET_FEES = {
  source: 'contracts/deployments/hedera-testnet-escrow-v3.json (testnet, 2026-10-26)',
  fileAppend: 64_593_083n,
  fileDelete: 9_043_030n,
  escrowCreate: 1_475_752_636n,
  // creation bytecode size (bytes) of the escrow that fee was charged for
  escrowCreateBytes: 6191,
  oracleManagerCreate: 1_343_982_526n,
  oracleAuthorize: 10_133_750n,
  adminSignedCall: 12_724_690n,
  deposit: 10_634_910n
} as const

// A paid record query follows every transaction of the deploy script (see CAP.recordQuery there)
export const RECORD_QUERY_CAP_TINYBAR = 10_000_000n

/** Gas limit the preflight sets: the estimate (about the gas used) plus 20%. */
export const gasLimitFrom = (gasUsed: number): number => Math.ceil(gasUsed * 1.2)

export interface RedeployLine {
  step: string
  label: string
  payer: string
  sizeBytes?: number
  expectedTinybar: bigint
  // Ceiling used to ask for the budget: 2x a measured fee, 3x a reference without its own measurement
  ceilingTinybar: bigint
  measured: boolean
  basis: string
  // Present when exchange rates were given: what the script caps this transaction at (official fee
  // schedule at the less favourable rate, plus 20%) and the gas limit behind it
  gasLimit?: number
  capTinybar?: bigint
  valueTinybar?: bigint
}

export interface DecommissionInput {
  // Agreements of the escrow being closed, and whether HBAR above its liabilities has to be withdrawn too
  agreements: number
  withdrawExcess: boolean
}

export interface RedeployInput {
  escrowHexBytes: number
  gateHexBytes: number
  oracleManagerHexBytes?: number
  appendBytes?: number
  reuseOracleManager: boolean
  agreements?: number
  depositTinybarPerAgreement?: bigint
  // New OracleManager only: the operator proposes the 2-of-3 admin account as owner and the admin accepts
  transferOracleOwnership?: boolean
  // Closing the previous escrow: pause, then deactivate and refund each agreement
  decommission?: DecommissionInput
  // Both together turn the plan into priced caps. Gas used per operation comes from the Solo rehearsal.
  rates?: ExchangeRate[]
  gasUsed?: Partial<Record<GasKey, number>>
  // HBAR the refunds bring back to the funders (informational: it is not a cost)
  refundTinybar?: bigint
}

export type GasKey =
  | 'oracleManagerCreate' | 'escrowCreate' | 'gateCreate' | 'authorizeOracle' | 'proposeOwner' | 'acceptOwnership'
  | 'setFinancialManager' | 'registerMandate' | 'pause' | 'deactivateAgreement' | 'refund' | 'withdrawExcess'
  | 'createAgreement' | 'deposit'

// Constructor argument bytes: escrow (4 addresses/numbers + delay) and gate (address, uint64), 32 bytes each
const CONSTRUCTOR_BYTES = { escrowCreate: 5 * 32, gateCreate: 2 * 32 }

function uploadLines(step: string, name: string, hexBytes: number, appendBytes: number, rates?: ExchangeRate[]): RedeployLine[] {
  if (!Number.isInteger(hexBytes) || hexBytes <= 0) throw new Error(`${name}: invalid bytecode size`)
  const lines: RedeployLine[] = []
  const first = Math.min(FILE_CREATE_BYTES, hexBytes)
  const cap = (shape: FeeShape) => (rates ? { capTinybar: feeCapTinybar(shape, rates) } : {})
  lines.push({ step, label: `FileCreate ${name} 0-${first}`, payer: 'operator', sizeBytes: first, expectedTinybar: MEASURED_TESTNET_FEES.fileAppend, ceilingTinybar: MEASURED_TESTNET_FEES.fileAppend * 3n, measured: false, basis: 'no measured FileCreate; priced as the measured FileAppend', ...cap({ kind: 'fileCreate', contentBytes: first, keys: 1 }) })
  for (let start = first; start < hexBytes; start += appendBytes) {
    const end = Math.min(start + appendBytes, hexBytes)
    lines.push({ step, label: `FileAppend ${name} ${start}-${end}`, payer: 'operator', sizeBytes: end - start, expectedTinybar: MEASURED_TESTNET_FEES.fileAppend, ceilingTinybar: MEASURED_TESTNET_FEES.fileAppend * 2n, measured: true, basis: 'measured FileAppend', ...cap({ kind: 'fileAppend', contentBytes: end - start }) })
  }
  return lines
}

/**
 * Ordered plan of the escrow v3.2 + CoorRe gate redeploy and of the closing of the previous escrow, priced from
 * measured testnet fees (expected) and, when exchange rates and gas are given, from the official fee schedule
 * (the cap each transaction is sent with). Sends nothing.
 */
export function redeployPlan(input: RedeployInput): { lines: RedeployLine[]; expectedTinybar: bigint; ceilingTinybar: bigint; capTotalTinybar: bigint | null; worstCaseTinybar: bigint | null; movedTinybar: bigint; unmeasured: string[] } {
  const appendBytes = input.appendBytes ?? DEFAULT_APPEND_BYTES
  const f = MEASURED_TESTNET_FEES
  const lines: RedeployLine[] = []
  const rates = input.rates
  const gasFor = (key: GasKey): number | undefined => {
    if (!rates) return undefined
    const used = input.gasUsed?.[key]
    if (used === undefined) throw new Error(`No gas used recorded for ${key}: run the Solo rehearsal first`)
    return gasLimitFrom(used)
  }
  const priced = (shape: FeeShape | null, gasLimit?: number): Pick<RedeployLine, 'gasLimit' | 'capTinybar'> =>
    rates && shape ? { gasLimit, capTinybar: feeCapTinybar(shape, rates) } : {}
  const measured = (step: string, label: string, payer: string, fee: bigint, basis: string, shape: FeeShape | null = null, gasLimit?: number): RedeployLine =>
    ({ step, label, payer, expectedTinybar: fee, ceilingTinybar: fee * 2n, measured: true, basis, ...priced(shape, gasLimit) })
  const reference = (step: string, label: string, payer: string, fee: bigint, basis: string, shape: FeeShape | null = null, gasLimit?: number): RedeployLine =>
    ({ step, label, payer, expectedTinybar: fee, ceilingTinybar: fee * 3n, measured: false, basis, ...priced(shape, gasLimit) })
  const adminCall = (step: string, label: string, key: GasKey, basis: string): RedeployLine => {
    const gas = gasFor(key)
    return reference(step, label, 'admin', f.adminSignedCall, basis, { kind: 'contractCall', gas, signatures: 3 }, gas)
  }
  const deleteLine = (step: string, label: string) => measured(step, label, 'operator', f.fileDelete, 'measured FileDelete', { kind: 'fileDelete' })

  if (!input.reuseOracleManager) {
    if (!input.oracleManagerHexBytes) throw new Error('oracleManagerHexBytes is required when the OracleManager is not reused')
    lines.push(...uploadLines('upload-oracle-manager', 'OracleManager', input.oracleManagerHexBytes, appendBytes, rates))
    const gas = gasFor('oracleManagerCreate')
    lines.push(reference('deploy-oracle-manager', 'ContractCreate OracleManager', 'operator', f.oracleManagerCreate, 'measured ContractCreate of the previous OracleManager; this one is a little larger', { kind: 'contractCreate', gas, signatures: 1 }, gas))
    lines.push(deleteLine('deploy-oracle-manager', 'FileDelete OracleManager bytecode'))
    const authGas = gasFor('authorizeOracle')
    lines.push(measured('authorize-oracle', 'ContractExecute authorizeOracle', 'operator', f.oracleAuthorize, 'measured authorizeOracle', { kind: 'contractCall', gas: authGas }, authGas))
    if (input.transferOracleOwnership) {
      const proposeGas = gasFor('proposeOwner')
      lines.push(reference('propose-oracle-owner', 'ContractExecute proposeOwner(admin account)', 'operator', f.oracleAuthorize, 'no measurement; priced as the measured authorizeOracle (one storage write)', { kind: 'contractCall', gas: proposeGas }, proposeGas))
      lines.push(adminCall('accept-oracle-owner', 'ContractExecute acceptOwnership (2 of 3 admin signatures)', 'acceptOwnership', 'no measurement; priced as the measured admin-signed createAgreement'))
    }
  }
  lines.push(...uploadLines('upload-escrow', 'PESEscrowV3', input.escrowHexBytes, appendBytes, rates))
  {
    const gas = gasFor('escrowCreate')
    const scaled = BigInt(Math.round(Number(f.escrowCreate) * (input.escrowHexBytes / 2) / f.escrowCreateBytes))
    lines.push(reference('deploy-escrow', 'ContractCreate PESEscrowV3 v3.2 (2 of 3 admin signatures)', 'operator', scaled,
      `measured ContractCreate of escrow v3 (${f.escrowCreateBytes} bytes) scaled by size to ${input.escrowHexBytes / 2} bytes; not measured at this size`,
      { kind: 'contractCreate', gas, keys: 3, signatures: 3, contentBytes: CONSTRUCTOR_BYTES.escrowCreate }, gas))
    lines.push(deleteLine('deploy-escrow', 'FileDelete PESEscrowV3 bytecode'))
  }
  lines.push(...uploadLines('upload-gate', 'CoorReMandateGate', input.gateHexBytes, appendBytes, rates))
  {
    const gas = gasFor('gateCreate')
    const scaled = BigInt(Math.round(Number(f.escrowCreate) * (input.gateHexBytes / 2) / f.escrowCreateBytes))
    lines.push(reference('deploy-gate', 'ContractCreate CoorReMandateGate', 'operator', scaled, 'no measured gate deploy; the measured escrow ContractCreate scaled by size', { kind: 'contractCreate', gas, signatures: 1, contentBytes: CONSTRUCTOR_BYTES.gateCreate }, gas))
    lines.push(deleteLine('deploy-gate', 'FileDelete CoorReMandateGate bytecode'))
  }
  lines.push(adminCall('set-financial-manager', 'ContractExecute setFinancialManager(gate) (2 of 3 admin signatures)', 'setFinancialManager', 'no measurement; priced as the measured admin-signed createAgreement'))
  lines.push(adminCall('register-mandate', 'ContractExecute registerMandate (2 of 3 admin signatures)', 'registerMandate', 'no measurement; priced as the measured admin-signed createAgreement (writes more storage)'))
  const agreements = input.agreements ?? 0
  for (let i = 0; i < agreements; i++) {
    const gas = gasFor('createAgreement')
    lines.push(measured('create-agreement', `ContractExecute createAgreement #${i} (2 of 3 admin signatures)`, 'admin', f.adminSignedCall, 'measured createAgreement', { kind: 'contractCall', gas, signatures: 3 }, gas))
    const depositGas = gasFor('deposit')
    lines.push({ ...measured('deposit', `ContractExecute deposit #${i}`, 'funder', f.deposit, 'measured deposit (fee only)', { kind: 'contractCall', gas: depositGas }, depositGas), valueTinybar: input.depositTinybarPerAgreement })
  }
  if (input.decommission) {
    const d = input.decommission
    if (!Number.isInteger(d.agreements) || d.agreements < 0) throw new Error('decommission.agreements must be a whole number')
    lines.push(adminCall('decommission-v3', 'ContractExecute pause on the previous escrow (2 of 3 admin signatures)', 'pause', 'no measurement; priced as the measured admin-signed createAgreement'))
    for (let i = 0; i < d.agreements; i++) {
      lines.push(adminCall('decommission-v3', `ContractExecute deactivateAgreement #${i} on the previous escrow (2 of 3 admin signatures)`, 'deactivateAgreement', 'no measurement; priced as the measured admin-signed createAgreement'))
      lines.push(adminCall('decommission-v3', `ContractExecute refund #${i} on the previous escrow (2 of 3 admin signatures)`, 'refund', 'no measurement; priced as the measured admin-signed createAgreement (it also sends HBAR to the funder)'))
    }
    if (d.withdrawExcess) lines.push(adminCall('decommission-v3', 'ContractExecute withdrawExcess on the previous escrow (2 of 3 admin signatures)', 'withdrawExcess', 'no measurement; priced as the measured admin-signed createAgreement'))
  }
  const expectedTinybar = lines.reduce((t, l) => t + l.expectedTinybar, 0n)
  const ceilingTinybar = lines.reduce((t, l) => t + l.ceilingTinybar, 0n)
  const movedTinybar = (input.depositTinybarPerAgreement ?? 0n) * BigInt(agreements)
  const capTotalTinybar = rates ? lines.reduce((t, l) => t + (l.capTinybar ?? 0n), 0n) : null
  // What the script demands as budget: every cap, the paid record query after each transaction, every value moved
  const worstCaseTinybar = capTotalTinybar === null ? null : capTotalTinybar + RECORD_QUERY_CAP_TINYBAR * BigInt(lines.length) + movedTinybar
  return { lines, expectedTinybar, ceilingTinybar, capTotalTinybar, worstCaseTinybar, movedTinybar, unmeasured: lines.filter(l => !l.measured).map(l => l.label) }
}
