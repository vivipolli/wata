import { Interface, type LogDescription } from 'ethers'
import { sha256HexToBytes32 } from '../utils/bytes32'

/**
 * Minimal ABI of PESEscrowV3: only what the backend calls or reads. A test compares every
 * fragment with the compiled artifact, so a contract change cannot silently break encoding.
 * Enums are uint8 on the wire (GovernanceMode, PeriodState).
 */
export const ESCROW_ABI = [
  'function submitBatch(uint256 agreementId, uint256 periodId, bytes32 auditHash, uint8 score, uint16 scoreVersion)',
  'function release(uint256 agreementId, uint256 periodId)',
  'function getAgreement(uint256 agreementId) view returns (tuple(address producer, address funder, uint256 periodAmount, uint8 scoreThreshold, uint8 mode, bool active, uint256 deposited, uint256 released, uint256 refunded, uint256 committed, uint32 periodCount, uint32 periodsOpened))',
  'function getPeriod(uint256 agreementId, uint256 periodId) view returns (tuple(uint8 state, bytes32 auditHash, uint8 score, uint16 scoreVersion, address submitter, uint64 approvalDeadline))',
  // Signed by wallets, never by the server: the financial manager (approve, reject) and the funder (deposit)
  // Both name the score the manager looked at (its audit hash): a score replaced meanwhile makes the call revert
  'function approve(uint256 agreementId, uint256 periodId, bytes32 auditHash)',
  'function reject(uint256 agreementId, uint256 periodId, bytes32 auditHash)',
  'function deposit(uint256 agreementId) payable',
  // Signed by the producer's wallet: collects payouts the contract kept because the push failed
  'function withdrawPending()',
  // Anyone may move a HYBRID period whose approval deadline passed to review; the server's account sends it
  'function expire(uint256 agreementId, uint256 periodId)',
  // Admin calls (the CoorRe gate / 2-of-3 admin signs them); the server only encodes and simulates them
  'function closeNoPay(uint256 agreementId, uint256 periodId)',
  'function refund(uint256 agreementId, uint256 amount)',
  'function setFunder(uint256 agreementId, address newFunder)',
  'function deactivateAgreement(uint256 agreementId)',
  'function admin() view returns (address)',
  // Reads that mirror the contract's reopen() rules before a manager is handed a call to sign
  'function reopenings(uint256, uint256) view returns (uint8)',
  'function paused() view returns (bool)',
  'function freeBalance(uint256 agreementId) view returns (uint256)',
  'event BatchSubmitted(uint256 indexed agreementId, uint256 indexed periodId, bytes32 auditHash, uint8 score, uint16 scoreVersion, uint8 state)',
  'event PeriodReleased(uint256 indexed agreementId, uint256 indexed periodId, address indexed producer, uint256 amount)',
  'event PayoutDeferred(address indexed to, uint256 amount)',
  'event Deposited(uint256 indexed agreementId, address indexed funder, uint256 amount)',
  'event PeriodExpired(uint256 indexed agreementId, uint256 indexed periodId)',
  // Custom errors, to name the reason of a simulated revert
  'error NotAdmin()', 'error ZeroAddress()', 'error ZeroValue()', 'error AgreementNotFound()', 'error AgreementInactive()',
  'error InvalidState()', 'error SameAccount()', 'error DeadlineNotReached()', 'error ExceedsFree()', 'error ContractPaused()'
]

// PESEscrowV3.MAX_REOPENINGS: times the financial manager may reopen the same below-threshold period; a test compares it with the source
export const MAX_REOPENINGS = 2

// Order must follow the Solidity enum declarations.
export const GOVERNANCE_MODES = ['AUTO', 'HYBRID'] as const
export const PERIOD_STATES = ['None', 'PendingApproval', 'Approved', 'Released', 'Rejected', 'InReview', 'ClosedNoPay', 'BelowThreshold', 'Reopened'] as const

export type GovernanceMode = typeof GOVERNANCE_MODES[number]
export type PeriodState = typeof PERIOD_STATES[number]

export interface EscrowLog {
  // EVM address of the contract that emitted the log
  address: string
  topics: string[]
  data: string
}

export interface ContractExecution {
  transactionId: string
  // Receipt status as reported by the ledger, e.g. SUCCESS or CONTRACT_REVERT_EXECUTED
  status: string
  // Hex hash from the transaction record; null when the record did not provide one
  transactionHash: string | null
  logs: EscrowLog[]
}

/** Called with the transaction id before the transaction is sent; if it throws, nothing is sent. */
export type OnPrepared = (transactionId: string) => Promise<void>

/** Transport to the ledger. Production uses the Hedera SDK and Mirror Node; tests use a fake. */
export interface EscrowLedger {
  execute(contractAddress: string, callData: string, onPrepared?: OnPrepared): Promise<ContractExecution>
  // opts.from/gas simulate a write as that signer (free, Mirror Node); without them it is a plain read
  query(contractAddress: string, callData: string, opts?: { from?: string; gas?: number }): Promise<string>
  // Outcome of an earlier transaction as recorded by the ledger; null when it is unknown. Takes a
  // Hedera transaction id or the 32-byte hash of an Ethereum transaction; the result always
  // carries the Hedera transaction id.
  lookup(reference: string): Promise<ContractExecution | null>
}

// NOT_ETHEREUM_TX: the record a 32-byte hash resolves to is not an Ethereum (wallet) transaction
// INVALID_STATE: the contract returned an enum value this code does not know (never mapped to undefined)
export type EscrowErrorCode = 'INVALID_INPUT' | 'TX_FAILED' | 'MISSING_EVENT' | 'MISSING_HASH' | 'NOT_ETHEREUM_TX' | 'INVALID_STATE'
  // Free simulation said the call reverts / could not run (nothing sent); sent but not on the Mirror Node yet
  | 'WOULD_REVERT' | 'PREFLIGHT_UNAVAILABLE' | 'RECORD_PENDING'

export class EscrowError extends Error {
  constructor(public readonly code: EscrowErrorCode, message: string) {
    super(message)
    this.name = 'EscrowError'
  }
}

// The contract's enums decode to small integers; an index outside the known list is a contract or
// ABI mismatch and must stop the caller, not become `undefined` in a response or a decision.
function enumAt<T extends string>(values: readonly T[], raw: unknown, label: string): T {
  const index = Number(raw)
  const value = Number.isInteger(index) ? values[index] : undefined
  if (value === undefined) throw new EscrowError('INVALID_STATE', `Unknown ${label} ${String(raw)} returned by the escrow contract`)
  return value
}
export const governanceModeAt = (raw: unknown): GovernanceMode => enumAt(GOVERNANCE_MODES, raw, 'governance mode')
export const periodStateAt = (raw: unknown): PeriodState => enumAt(PERIOD_STATES, raw, 'period state')

export interface SubmitBatchInput {
  agreementId: number
  periodId: number
  // Hex SHA-256 digest of the batch (64 hex characters, optional 0x)
  auditHash: string
  // Integer 0-100
  score: number
  scoreVersion: number
}

export interface SubmitBatchResult {
  transactionId: string
  transactionHash: string | null
  state: PeriodState
}

export interface ReleaseResult {
  // deferred: the contract kept the funds as a pending withdrawal for the producer
  outcome: 'released' | 'deferred'
  // Decimal string in the contract's native unit
  amount: string
  producer: string
  transactionId: string
  transactionHash: string
}

export type ReleaseLookup =
  | { status: 'not_found' }
  | { status: 'failed'; ledgerStatus: string }
  | { status: 'released'; release: ReleaseResult }

export type DepositLookup =
  | { status: 'not_found' }
  | { status: 'failed'; ledgerStatus: string }
  | { status: 'deposited'; funder: string; amount: string; transactionId: string; transactionHash: string }

export type WalletCall = 'approve' | 'reject' | 'deposit'

/** Escrow calls only the admin can make. The server encodes and simulates them; the admin signs and sends. */
export type AdminCall =
  | { function: 'closeNoPay'; agreementId: number; periodId: number }
  | { function: 'refund'; agreementId: number; amount: string }
  | { function: 'setFunder'; agreementId: number; newFunder: string }
  | { function: 'deactivateAgreement'; agreementId: number }

export interface ExpireResult {
  transactionId: string
  transactionHash: string | null
}

/** Ledger outcome of a transaction the server prepared earlier. */
export type TransactionOutcome = { status: 'not_found' } | { status: 'failed'; ledgerStatus: string } | { status: 'success'; transactionHash: string | null }

export interface EscrowAgreement {
  producer: string
  funder: string
  periodAmount: string
  scoreThreshold: number
  mode: GovernanceMode
  active: boolean
  deposited: string
  released: string
  refunded: string
  committed: string
  // Periods the agreement may open, and how many it has opened
  periodCount: number
  periodsOpened: number
}

export interface EscrowPeriod {
  state: PeriodState
  // Hex digest without 0x, as stored in the database
  auditHash: string
  score: number
  scoreVersion: number
  // Unix seconds; 0 when no approval is pending
  approvalDeadline: number
  // Account that sent the score (lower case); the contract never lets it reopen or approve the period
  submitter: string
}

// Same gas cap the server uses for its own escrow calls (hedera.ts ESCROW_EXECUTE_GAS); a cap, not a charge
const SIMULATION_GAS = 300000

function requireUint(value: number, max: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new EscrowError('INVALID_INPUT', `${label} must be an integer between 0 and ${max}`)
  }
}

export class EscrowService {
  private readonly iface = new Interface(ESCROW_ABI)
  private readonly address: string

  constructor(private readonly ledger: EscrowLedger, contractAddress: string) {
    this.address = contractAddress.toLowerCase()
  }

  get contractAddress(): string {
    return this.address
  }

  /** Call data for a wallet to sign and send; the server never sends these calls itself. */
  encodeCall(name: WalletCall, agreementId: number, periodId?: number, auditHash?: string): string {
    requireUint(agreementId, Number.MAX_SAFE_INTEGER, 'agreementId')
    if (name === 'deposit') return this.iface.encodeFunctionData('deposit', [agreementId])
    requireUint(periodId as number, Number.MAX_SAFE_INTEGER, 'periodId')
    // approve and reject name the score they decide on; the digest is the same one submitBatch stored
    if (auditHash === undefined) throw new EscrowError('INVALID_INPUT', `${name} needs the audit hash of the score being decided`)
    return this.iface.encodeFunctionData(name, [agreementId, periodId, sha256HexToBytes32(auditHash)])
  }

  /** Call data of withdrawPending() for the producer's wallet; the server never sends it. */
  encodeWithdrawPending(): string {
    return this.iface.encodeFunctionData('withdrawPending', [])
  }

  /** Reads a deposit sent by a funder's wallet from the ledger record (Hedera transaction id or Ethereum hash). */
  async findDeposit(transactionId: string, agreementId: number): Promise<DepositLookup> {
    requireUint(agreementId, Number.MAX_SAFE_INTEGER, 'agreementId')
    const execution = await this.ledger.lookup(transactionId)
    if (!execution) return { status: 'not_found' }
    if (execution.status !== 'SUCCESS') return { status: 'failed', ledgerStatus: execution.status }
    const event = this.findEvent(execution, 'Deposited', e => e.args.agreementId === BigInt(agreementId))
    if (!event) {
      throw new EscrowError('MISSING_EVENT', `Transaction ${transactionId} has no Deposited event for agreement ${agreementId} from the escrow contract`)
    }
    if (!execution.transactionHash) {
      throw new EscrowError('MISSING_HASH', 'The transaction record did not include a transaction hash')
    }
    return {
      status: 'deposited',
      funder: String(event.args.funder).toLowerCase(),
      amount: (event.args.amount as bigint).toString(),
      transactionId: execution.transactionId,
      transactionHash: execution.transactionHash
    }
  }

  async submitBatch(input: SubmitBatchInput, onPrepared?: OnPrepared): Promise<SubmitBatchResult> {
    requireUint(input.agreementId, Number.MAX_SAFE_INTEGER, 'agreementId')
    requireUint(input.periodId, Number.MAX_SAFE_INTEGER, 'periodId')
    requireUint(input.score, 100, 'score')
    requireUint(input.scoreVersion, 0xffff, 'scoreVersion')
    let auditHash: Uint8Array
    try {
      auditHash = sha256HexToBytes32(input.auditHash)
    } catch (error) {
      throw new EscrowError('INVALID_INPUT', (error as Error).message)
    }

    const data = this.iface.encodeFunctionData('submitBatch', [
      input.agreementId, input.periodId, auditHash, input.score, input.scoreVersion
    ])
    const execution = await this.executeOrFail(data, 'submitBatch', onPrepared)

    const event = this.findEvent(execution, 'BatchSubmitted', e =>
      e.args.agreementId === BigInt(input.agreementId) && e.args.periodId === BigInt(input.periodId))
    if (!event) {
      throw new EscrowError('MISSING_EVENT', 'submitBatch succeeded without a BatchSubmitted event from the escrow contract')
    }
    return {
      transactionId: execution.transactionId,
      transactionHash: execution.transactionHash,
      state: periodStateAt(event.args.state)
    }
  }

  /**
   * Releases a period. onPrepared receives the transaction id before the transaction is sent,
   * so the caller can record it and reconcile later if the outcome is lost.
   */
  async release(agreementId: number, periodId: number, onPrepared?: OnPrepared): Promise<ReleaseResult> {
    requireUint(agreementId, Number.MAX_SAFE_INTEGER, 'agreementId')
    requireUint(periodId, Number.MAX_SAFE_INTEGER, 'periodId')

    const data = this.iface.encodeFunctionData('release', [agreementId, periodId])
    const execution = await this.executeOrFail(data, 'release', onPrepared)
    return this.interpretRelease(execution, agreementId, periodId)
  }

  /** Reads the recorded outcome of an earlier release transaction, with the same checks as a live release. */
  async findRelease(transactionId: string, agreementId: number, periodId: number): Promise<ReleaseLookup> {
    const execution = await this.ledger.lookup(transactionId)
    if (!execution) return { status: 'not_found' }
    if (execution.status !== 'SUCCESS') return { status: 'failed', ledgerStatus: execution.status }
    return { status: 'released', release: this.interpretRelease(execution, agreementId, periodId) }
  }

  private interpretRelease(execution: ContractExecution, agreementId: number, periodId: number): ReleaseResult {
    const released = this.findEvent(execution, 'PeriodReleased', e =>
      e.args.agreementId === BigInt(agreementId) && e.args.periodId === BigInt(periodId))
    if (!released) {
      throw new EscrowError('MISSING_EVENT', `release(${agreementId}, ${periodId}) has no matching PeriodReleased event from the escrow contract`)
    }
    // Only the record's own hash is acceptable: a payment is never reported without it.
    if (!execution.transactionHash) {
      throw new EscrowError('MISSING_HASH', 'The transaction record did not include a transaction hash')
    }

    // Addresses are returned lower-case so they compare as plain strings
    const producer = String(released.args.producer).toLowerCase()
    const deferred = this.findEvent(execution, 'PayoutDeferred', e =>
      String(e.args.to).toLowerCase() === producer)
    return {
      outcome: deferred ? 'deferred' : 'released',
      amount: (released.args.amount as bigint).toString(),
      producer,
      transactionId: execution.transactionId,
      transactionHash: execution.transactionHash
    }
  }

  /**
   * Moves a HYBRID period whose approval deadline passed to InReview. Anyone may call it on-chain; here the
   * server's account sends it after the free simulation. onPrepared gets the transaction id before sending.
   */
  async expire(agreementId: number, periodId: number, onPrepared?: OnPrepared): Promise<ExpireResult> {
    requireUint(agreementId, Number.MAX_SAFE_INTEGER, 'agreementId')
    requireUint(periodId, Number.MAX_SAFE_INTEGER, 'periodId')
    const data = this.iface.encodeFunctionData('expire', [agreementId, periodId])
    const execution = await this.executeOrFail(data, 'expire', onPrepared)
    const event = this.findEvent(execution, 'PeriodExpired', e =>
      e.args.agreementId === BigInt(agreementId) && e.args.periodId === BigInt(periodId))
    if (!event) throw new EscrowError('MISSING_EVENT', `expire(${agreementId}, ${periodId}) has no PeriodExpired event from the escrow contract`)
    return { transactionId: execution.transactionId, transactionHash: execution.transactionHash }
  }

  /** Recorded outcome of an earlier transaction (Mirror Node), without interpreting its events. */
  async transactionOutcome(transactionId: string): Promise<TransactionOutcome> {
    const execution = await this.ledger.lookup(transactionId)
    if (!execution) return { status: 'not_found' }
    if (execution.status !== 'SUCCESS') return { status: 'failed', ledgerStatus: execution.status }
    return { status: 'success', transactionHash: execution.transactionHash }
  }

  /** Call data of an admin-only call. Arguments follow the Solidity order. */
  encodeAdminCall(call: AdminCall): { args: Record<string, string | number>; callData: string } {
    requireUint(call.agreementId, Number.MAX_SAFE_INTEGER, 'agreementId')
    switch (call.function) {
      case 'closeNoPay':
        requireUint(call.periodId, Number.MAX_SAFE_INTEGER, 'periodId')
        return { args: { agreementId: call.agreementId, periodId: call.periodId }, callData: this.iface.encodeFunctionData('closeNoPay', [call.agreementId, call.periodId]) }
      case 'refund':
        if (!/^[1-9]\d{0,30}$/.test(call.amount)) throw new EscrowError('INVALID_INPUT', 'amount must be a positive integer in tinybar')
        return { args: { agreementId: call.agreementId, amount: call.amount }, callData: this.iface.encodeFunctionData('refund', [call.agreementId, BigInt(call.amount)]) }
      case 'setFunder':
        if (!/^0x[0-9a-fA-F]{40}$/.test(call.newFunder)) throw new EscrowError('INVALID_INPUT', 'newFunder must be an EVM address')
        return { args: { agreementId: call.agreementId, newFunder: call.newFunder.toLowerCase() }, callData: this.iface.encodeFunctionData('setFunder', [call.agreementId, call.newFunder]) }
      case 'deactivateAgreement':
        return { args: { agreementId: call.agreementId }, callData: this.iface.encodeFunctionData('deactivateAgreement', [call.agreementId]) }
    }
  }

  /**
   * Free simulation of a call as the given signer (Mirror Node). Returns null when it would succeed, or the
   * name of the custom error it reverts with ('unknown' when the revert data names none). Nothing is sent.
   */
  async simulateAs(from: string, callData: string): Promise<string | null> {
    try {
      await this.ledger.query(this.address, callData, { from, gas: SIMULATION_GAS })
      return null
    } catch (error) {
      const revertData = (error as { code?: string; revertData?: string })?.code === 'REVERTED' ? (error as { revertData?: string }).revertData : undefined
      if ((error as { code?: string })?.code !== 'REVERTED') throw error
      if (!revertData) return 'unknown'
      const parsed = this.iface.parseError(revertData)
      return parsed?.name ?? 'unknown'
    }
  }

  /** Current admin of the escrow (the account that must sign admin calls). */
  async getAdmin(): Promise<string> {
    const result = await this.ledger.query(this.address, this.iface.encodeFunctionData('admin', []))
    return String(this.iface.decodeFunctionResult('admin', result)[0]).toLowerCase()
  }

  /** Uncommitted balance of an agreement, in tinybar. */
  async freeBalance(agreementId: number): Promise<string> {
    requireUint(agreementId, Number.MAX_SAFE_INTEGER, 'agreementId')
    const result = await this.ledger.query(this.address, this.iface.encodeFunctionData('freeBalance', [agreementId]))
    return (this.iface.decodeFunctionResult('freeBalance', result)[0] as bigint).toString()
  }

  async getAgreement(agreementId: number): Promise<EscrowAgreement> {
    requireUint(agreementId, Number.MAX_SAFE_INTEGER, 'agreementId')
    const [a] = await this.read('getAgreement', [agreementId])
    return {
      producer: String(a.producer).toLowerCase(),
      funder: String(a.funder).toLowerCase(),
      periodAmount: a.periodAmount.toString(),
      scoreThreshold: Number(a.scoreThreshold),
      mode: governanceModeAt(a.mode),
      active: a.active,
      deposited: a.deposited.toString(),
      released: a.released.toString(),
      refunded: a.refunded.toString(),
      committed: a.committed.toString(),
      periodCount: Number(a.periodCount),
      periodsOpened: Number(a.periodsOpened)
    }
  }

  async getPeriod(agreementId: number, periodId: number): Promise<EscrowPeriod> {
    requireUint(agreementId, Number.MAX_SAFE_INTEGER, 'agreementId')
    requireUint(periodId, Number.MAX_SAFE_INTEGER, 'periodId')
    const [p] = await this.read('getPeriod', [agreementId, periodId])
    return {
      state: periodStateAt(p.state),
      auditHash: String(p.auditHash).slice(2),
      score: Number(p.score),
      scoreVersion: Number(p.scoreVersion),
      approvalDeadline: Number(p.approvalDeadline),
      submitter: String(p.submitter).toLowerCase()
    }
  }

  /** How many times the period was reopened (at most MAX_REOPENINGS). */
  async getReopenings(agreementId: number, periodId: number): Promise<number> {
    requireUint(agreementId, Number.MAX_SAFE_INTEGER, 'agreementId')
    requireUint(periodId, Number.MAX_SAFE_INTEGER, 'periodId')
    const result = await this.ledger.query(this.address, this.iface.encodeFunctionData('reopenings', [agreementId, periodId]))
    return Number(this.iface.decodeFunctionResult('reopenings', result)[0])
  }

  /** Whether the contract is paused (a paused escrow refuses reopen()). */
  async isPaused(): Promise<boolean> {
    const result = await this.ledger.query(this.address, this.iface.encodeFunctionData('paused', []))
    return Boolean(this.iface.decodeFunctionResult('paused', result)[0])
  }

  private async executeOrFail(data: string, label: string, onPrepared?: OnPrepared): Promise<ContractExecution> {
    const execution = await this.ledger.execute(this.address, data, onPrepared)
    if (execution.status !== 'SUCCESS') {
      throw new EscrowError('TX_FAILED', `${label} failed on the ledger with status ${execution.status} (${execution.transactionId})`)
    }
    return execution
  }

  private async read(name: 'getAgreement' | 'getPeriod', args: number[]) {
    const result = await this.ledger.query(this.address, this.iface.encodeFunctionData(name, args))
    return this.iface.decodeFunctionResult(name, result)
  }

  /** Finds an event emitted by the escrow contract itself; logs from any other address are ignored. */
  private findEvent(execution: ContractExecution, name: string, match: (e: LogDescription) => boolean): LogDescription | undefined {
    for (const log of execution.logs) {
      if (log.address.toLowerCase() !== this.address) continue
      const parsed = this.iface.parseLog({ topics: log.topics, data: log.data })
      if (parsed && parsed.name === name && match(parsed)) return parsed
    }
    return undefined
  }
}
