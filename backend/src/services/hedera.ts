import {
  Client,
  AccountId,
  PrivateKey,
  ContractExecuteTransaction,
  Hbar,
  ContractId,
  TransactionId,
  ScheduleCreateTransaction,
  TokenMintTransaction,
  TokenId,
  Timestamp,
  TransferTransaction,
  NftId
} from '@hashgraph/sdk'
import { ethers } from 'ethers'
import crypto from 'crypto'
import dotenv from 'dotenv'
import { createHederaClient } from '../utils/hederaNetwork'
import { operatorKeyFromEnv } from './operatorKey'
import { EscrowError, EscrowService, type EscrowLedger, type ContractExecution, type OnPrepared } from './escrow'
import { SCHEDULE_MAX_LIFETIME_SECONDS, type CertificateLedger, type ScheduledMint } from './certificate'
import { MirrorContractReader, MirrorReadError, resolveMirrorUrl } from './mirrorReader'
import { fetchWithTimeout } from '../utils/fetchTimeout'

dotenv.config()


// Gas limit for escrow v3 calls: a cap, not a charge. Testnet charges the gas used, verified on the Mirror Node:
// setFinancialManager 0.0.11173444@1793512237.805652239 used 30,735 of a 39,075 limit at 118 tinybar/gas and was
// charged 3,626,730 tinybar = 30,735 x 118 (80% of the limit would have been 3,688,680).
const ESCROW_EXECUTE_GAS = 300000
// Explicit fee cap for escrow calls: about 4x the most a contract call cost on testnet (createAgreement
// 12724690 tinybar, contracts/deployments/hedera-testnet-escrow-v3.json). Without it the SDK default is 2 HBAR.
export const ESCROW_EXECUTE_MAX_FEE_TINYBAR = 50_000_000n
// Read-after-write: the Mirror Node lists a transaction a few seconds after consensus.
// Bounded backoff, about 30 s in total; past that the outcome is reported as pending, never guessed.
const RECORD_RETRY_DELAYS_MS = [1000, 2000, 3000, 5000, 8000, 11000]
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const SDK_TRANSACTION_ID = /^(\d+\.\d+\.\d+)@(\d+)\.(\d{1,9})$/
// Hash a wallet gets back when it sends through the JSON-RPC relay (an EthereumTransaction)
const EVM_TRANSACTION_HASH = /^0x[0-9a-fA-F]{64}$/

// Transaction id as the Mirror Node writes it: 0.0.902-1700000000-000000001
const MIRROR_TRANSACTION_ID = /^(\d+\.\d+\.\d+)-(\d+)-(\d{9})$/
const CONSENSUS_TIMESTAMP = /^\d+\.\d{1,9}$/

// 0.0.1001@1700000000.42 -> 0.0.1001-1700000000-000000042 (Mirror Node format)
function toMirrorTransactionId(transactionId: string): string {
  const match = SDK_TRANSACTION_ID.exec(transactionId)
  if (!match) throw new Error(`Malformed transaction id: ${transactionId}`)
  return `${match[1]}-${match[2]}-${match[3].padStart(9, '0')}`
}


function toHex(bytes: Uint8Array): string {
  return '0x' + Buffer.from(bytes).toString('hex')
}

const ENTITY_ID = /^\d+\.\d+\.\d+$/

// ScheduleCreate fee cap: the fee schedule prices it at US$ 0.01 (about 0.14 HBAR at US$ 1 = 14.34 HBAR on
// 2026-11-03, frontend dados/custos.ts); 2 HBAR leaves room for exchange-rate moves and the inner body size.
export const SCHEDULE_CREATE_MAX_FEE_TINYBAR = 200_000_000n
// NFT transfer fee cap: US$ 0.001 by the fee schedule, plus US$ 0.05 when the receiver associates automatically
// (HIP-904); about 0.73 HBAR at US$ 1 = 14.34 HBAR (2026-11-03). 2 HBAR covers exchange-rate moves.
export const NFT_TRANSFER_MAX_FEE_TINYBAR = 200_000_000n

export interface MirrorSchedule {
  consensus_timestamp?: string
  deleted?: boolean
  executed_timestamp?: string | null
  expiration_time?: string | null
  signatures?: Array<{ public_key_prefix?: string; type?: string }>
}

/**
 * Expiration of a schedule in unix seconds. A schedule created without expiration_time expires at
 * creation + ledger.schedule.txExpiryTimeSecs (1800 s, hiero-consensus-node LedgerConfig.java default; the
 * value a given network applies is not verified here), so it is never treated as pending forever.
 */
export function scheduleExpiry(schedule: MirrorSchedule): number {
  if (schedule.expiration_time) return Math.floor(Number(schedule.expiration_time))
  const created = Number(schedule.consensus_timestamp)
  if (!Number.isFinite(created) || created <= 0) throw new Error('Mirror Node schedule has neither expiration_time nor consensus_timestamp')
  return Math.floor(created) + DEFAULT_SCHEDULE_EXPIRY_SECONDS
}
export const DEFAULT_SCHEDULE_EXPIRY_SECONDS = 1800

// Signs and sends writes; escrow reads never come here (see getEscrowService).
export class HederaService implements Pick<EscrowLedger, 'execute' | 'lookup'>, CertificateLedger {
  private client: Client | null = null
  private accountId: AccountId | null = null
  private privateKey: PrivateKey | null = null
  private reader: MirrorContractReader | null = null

  /**
   * Reads go to the Mirror Node (free, no key); writes go through the SDK. Every write is simulated on
   * the Mirror Node first, as the signer, and is not sent if it would revert. allowSendWithoutPreflight
   * is the only way to send when the simulation cannot run; nothing in the app sets it.
   */
  constructor(private readonly options: { allowSendWithoutPreflight?: boolean; recordRetryDelaysMs?: number[] } = {}) {}

  private mirror(): MirrorContractReader {
    if (!this.reader) this.reader = new MirrorContractReader(resolveMirrorUrl())
    return this.reader
  }

  // EVM address the contract sees as msg.sender: the alias of an ECDSA key, else the long-zero address
  private signerEvmAddress(): string {
    const operator = this.client!.operatorAccountId!
    if (this.privateKey && this.privateKey.type === 'secp256k1') return '0x' + this.privateKey.publicKey.toEvmAddress()
    return '0x' + operator.toSolidityAddress()
  }

  // Free simulation of a write as its signer. Throws WOULD_REVERT (with the revert data) or PREFLIGHT_UNAVAILABLE.
  private async preflight(contractAddress: string, callData: string): Promise<void> {
    try {
      await this.mirror().query(contractAddress, callData, { from: this.signerEvmAddress(), gas: ESCROW_EXECUTE_GAS })
    } catch (error) {
      if (error instanceof MirrorReadError && error.code === 'REVERTED') {
        throw new EscrowError('WOULD_REVERT', `The call would revert on-chain${error.revertData ? ` (revert data ${error.revertData})` : ''}; nothing was sent`)
      }
      if (this.options.allowSendWithoutPreflight) return
      throw new EscrowError('PREFLIGHT_UNAVAILABLE', 'The free simulation could not run; nothing was sent')
    }
  }

  async initialize(): Promise<void> {
    this.accountId = AccountId.fromString(process.env.HEDERA_ACCOUNT_ID!)
    this.privateKey = operatorKeyFromEnv()
    this.client = createHederaClient().setOperator(this.accountId, this.privateKey)
  }

  /** EscrowService bound to ESCROW_CONTRACT_ADDRESS, using this service as the ledger. */
  getEscrowService(): EscrowService {
    const address = process.env.ESCROW_CONTRACT_ADDRESS
    if (!address || !EVM_ADDRESS.test(address)) {
      throw new Error('ESCROW_CONTRACT_ADDRESS must be set to the 0x-prefixed EVM address of PESEscrowV3')
    }
    // Reads go to the Mirror Node (free, no key); only signed writes and their records use the SDK.
    const reader = new MirrorContractReader(resolveMirrorUrl())
    const ledger: EscrowLedger = {
      execute: (contract, data, onPrepared) => this.execute(contract, data, onPrepared),
      lookup: reference => this.lookup(reference),
      query: (contract, data, opts) => reader.query(contract, data, opts)
    }
    return new EscrowService(ledger, address)
  }

  // EscrowLedger: executes a contract call and reports the outcome from the receipt and record.
  // A failed receipt is returned as is (no logs, no hash) so the caller decides; nothing is fabricated.
  // The transaction id is generated here and handed to onPrepared before sending, so a lost outcome
  // can be reconciled from the ledger. If onPrepared throws, the transaction is never sent.
  async execute(contractAddress: string, callData: string, onPrepared?: OnPrepared): Promise<ContractExecution> {
    await this.preflight(contractAddress, callData)
    const transaction = new ContractExecuteTransaction()
      .setTransactionId(TransactionId.generate(this.client!.operatorAccountId!))
      .setContractId(ContractId.fromEvmAddress(0, 0, contractAddress))
      .setGas(ESCROW_EXECUTE_GAS)
      .setMaxTransactionFee(Hbar.fromTinybars(ESCROW_EXECUTE_MAX_FEE_TINYBAR.toString()))
      .setFunctionParameters(Buffer.from(callData.slice(2), 'hex'))
      .freezeWith(this.client!)
    const transactionId = transaction.transactionId!.toString()
    if (onPrepared) await onPrepared(transactionId)
    const response = await transaction.execute(this.client!)
    const receipt = await response.getReceiptQuery().setValidateStatus(false).execute(this.client!)
    const status = receipt.status.toString()
    if (status !== 'SUCCESS') {
      return { transactionId, status, transactionHash: null, logs: [] }
    }

    // Hash and logs from the Mirror Node (free), not a paid record query
    const delays = this.options.recordRetryDelaysMs ?? RECORD_RETRY_DELAYS_MS
    for (let attempt = 0; ; attempt++) {
      const execution = await this.lookup(transactionId)
      if (execution) return execution
      if (attempt >= delays.length) {
        throw new EscrowError('RECORD_PENDING', `Transaction ${transactionId} reached consensus but is not on the Mirror Node yet; reconcile it later`)
      }
      await new Promise(resolve => setTimeout(resolve, delays[attempt]))
    }
  }

  // EscrowLedger: outcome of an earlier transaction from the Mirror Node. The hash is the full record
  // hash (same as the SDK record); logs come from the contract result. Unknown transaction -> null.
  // A wallet that sent through the JSON-RPC relay only knows the 32-byte Ethereum hash: it is first
  // resolved to the Hedera transaction id, which is what the returned execution carries.
  async lookup(reference: string): Promise<ContractExecution | null> {
    const base = resolveMirrorUrl()
    let transactionId = reference
    if (EVM_TRANSACTION_HASH.test(reference)) {
      const resolved = await this.resolveEthereumHash(base, reference.toLowerCase())
      if (resolved === null) return null
      transactionId = resolved
    }
    const id = toMirrorTransactionId(transactionId)
    const txResponse = await fetchWithTimeout(`${base}/api/v1/transactions/${id}`)
    if (txResponse.status === 404) return null
    if (!txResponse.ok) throw new Error(`Mirror Node returned ${txResponse.status} for transaction ${transactionId}`)
    const body = await txResponse.json() as { transactions?: Array<Record<string, any>> }
    // The top-level transaction, not a child record it may have produced
    const tx = (body.transactions ?? []).find(t => t.parent_consensus_timestamp == null && (t.nonce ?? 0) === 0)
    if (!tx) return null
    const status = String(tx.result)
    if (status !== 'SUCCESS') {
      return { transactionId, status, transactionHash: null, logs: [] }
    }

    const resultResponse = await fetchWithTimeout(`${base}/api/v1/contracts/results/${id}`)
    if (!resultResponse.ok) throw new Error(`Mirror Node returned ${resultResponse.status} for contract result ${transactionId}`)
    const result = await resultResponse.json() as { logs?: Array<{ address: string; topics: string[]; data: string }> }
    const hash = Buffer.from(String(tx.transaction_hash ?? ''), 'base64')
    return {
      transactionId,
      status,
      transactionHash: hash.length > 0 ? toHex(hash) : null,
      logs: (result.logs ?? []).map(log => ({ address: log.address, topics: log.topics, data: log.data }))
    }
  }

  // Hedera transaction id of an Ethereum transaction, from its contract result (which accepts the
  // 32-byte hash) and the transaction at that consensus timestamp. Unknown hash -> null.
  private async resolveEthereumHash(base: string, hash: string): Promise<string | null> {
    const resultResponse = await fetchWithTimeout(`${base}/api/v1/contracts/results/${hash}`)
    if (resultResponse.status === 404) return null
    if (!resultResponse.ok) throw new Error(`Mirror Node returned ${resultResponse.status} for Ethereum transaction ${hash}`)
    const result = await resultResponse.json() as { hash?: unknown; timestamp?: unknown }
    if (typeof result.hash !== 'string' || result.hash.toLowerCase() !== hash) {
      throw new Error(`Mirror Node contract result does not belong to Ethereum transaction ${hash}`)
    }
    const timestamp = result.timestamp
    if (typeof timestamp !== 'string' || !CONSENSUS_TIMESTAMP.test(timestamp)) {
      throw new Error(`Mirror Node contract result of ${hash} has no consensus timestamp`)
    }
    const txResponse = await fetchWithTimeout(`${base}/api/v1/transactions?timestamp=${timestamp}`)
    if (!txResponse.ok) throw new Error(`Mirror Node returned ${txResponse.status} for the transaction of ${hash}`)
    const body = await txResponse.json() as { transactions?: Array<Record<string, any>> }
    const tx = (body.transactions ?? []).find(t => t.parent_consensus_timestamp == null && (t.nonce ?? 0) === 0)
    // Not listed yet: the outcome is still unknown, the same as an unknown hash
    if (!tx) return null
    // A record that is there and is not an Ethereum transaction is final: no wallet deposit to find
    if (tx.name !== 'ETHEREUMTRANSACTION') {
      throw new EscrowError('NOT_ETHEREUM_TX', `The record at the consensus timestamp of ${hash} is ${String(tx.name)}, not an Ethereum transaction`)
    }
    const match = MIRROR_TRANSACTION_ID.exec(String(tx.transaction_id))
    if (!match) throw new Error(`Malformed Mirror Node transaction id for ${hash}`)
    return `${match[1]}@${match[2]}.${match[3]}`
  }

  // CertificateLedger: schedules a TokenMint of one serial carrying the given metadata. The server only
  // pays for the schedule; the mint executes when the token's supply key (2-of-3) has signed it.
  // expiresAt (unix seconds) is explicit: without it the ledger applies its 30-minute default (certificate.ts).
  // waitForExpiry false: the mint executes as soon as the second supply-key signature lands.
  async scheduleMint(tokenId: string, metadata: string, memo: string, expiresAt: number): Promise<{ scheduleId: string; scheduledTransactionId: string }> {
    const lifetime = expiresAt - Math.floor(Date.now() / 1000)
    if (!Number.isSafeInteger(expiresAt) || lifetime <= 0 || lifetime > SCHEDULE_MAX_LIFETIME_SECONDS) {
      throw new Error(`Schedule expiration must be in the future and at most ${SCHEDULE_MAX_LIFETIME_SECONDS} s ahead`)
    }
    const mint = new TokenMintTransaction()
      .setTokenId(TokenId.fromString(tokenId))
      .addMetadata(Buffer.from(metadata, 'utf8'))
    const response = await new ScheduleCreateTransaction()
      .setScheduledTransaction(mint)
      .setScheduleMemo(memo)
      .setExpirationTime(new Timestamp(expiresAt, 0))
      .setWaitForExpiry(false)
      .setMaxTransactionFee(Hbar.fromTinybars(SCHEDULE_CREATE_MAX_FEE_TINYBAR.toString()))
      .execute(this.client!)
    const receipt = await response.getReceiptQuery().setValidateStatus(false).execute(this.client!)
    const status = receipt.status.toString()
    // An identical pending schedule is not created twice: the ledger returns the existing one
    if ((status !== 'SUCCESS' && status !== 'IDENTICAL_SCHEDULE_ALREADY_CREATED') || !receipt.scheduleId) {
      throw new Error(`Scheduling the certificate mint failed with status ${status}`)
    }
    return {
      scheduleId: receipt.scheduleId.toString(),
      scheduledTransactionId: receipt.scheduledTransactionId?.toString() ?? ''
    }
  }

  /** Account that signs and pays the server's transactions (the certificate token treasury). */
  operatorAccountId(): string {
    return this.client!.operatorAccountId!.toString()
  }

  // Transfers one NFT serial from the treasury (the operator, which signs) to the producer. The transaction id is
  // handed to onPrepared before sending; if it throws, nothing is sent.
  async transferNft(tokenId: string, serialNumber: number, from: string, to: string, onPrepared: (transactionId: string) => Promise<void>) {
    if (!ENTITY_ID.test(tokenId) || !ENTITY_ID.test(from) || !ENTITY_ID.test(to)) throw new Error('Malformed token or account id')
    if (!Number.isSafeInteger(serialNumber) || serialNumber < 1) throw new Error(`Malformed serial number: ${serialNumber}`)
    const transaction = new TransferTransaction()
      .setTransactionId(TransactionId.generate(this.client!.operatorAccountId!))
      .addNftTransfer(new NftId(TokenId.fromString(tokenId), serialNumber), AccountId.fromString(from), AccountId.fromString(to))
      .setMaxTransactionFee(Hbar.fromTinybars(NFT_TRANSFER_MAX_FEE_TINYBAR.toString()))
      .freezeWith(this.client!)
    const transactionId = transaction.transactionId!.toString()
    await onPrepared(transactionId)
    const response = await transaction.execute(this.client!)
    const receipt = await response.getReceiptQuery().setValidateStatus(false).execute(this.client!)
    const status = receipt.status.toString()
    const hash = response.transactionHash
    return { transactionId, status, transactionHash: status === 'SUCCESS' && hash?.length ? toHex(hash) : null }
  }

  // CertificateLedger: outcome of a scheduled mint from the Mirror Node.
  async findScheduledMint(scheduleId: string): Promise<ScheduledMint> {
    if (!ENTITY_ID.test(scheduleId)) throw new Error(`Malformed schedule id: ${scheduleId}`)
    const base = resolveMirrorUrl()
    const response = await fetchWithTimeout(`${base}/api/v1/schedules/${scheduleId}`)
    if (!response.ok) throw new Error(`Mirror Node returned ${response.status} for schedule ${scheduleId}`)
    const schedule = await response.json() as MirrorSchedule
    if (schedule.deleted) return { status: 'deleted' }

    if (!schedule.executed_timestamp) {
      const expiresAt = scheduleExpiry(schedule)
      if (Date.now() / 1000 > expiresAt) return { status: 'expired' }
      return { status: 'pending', expiresAt }
    }

    const txResponse = await fetchWithTimeout(`${base}/api/v1/transactions?timestamp=${schedule.executed_timestamp}`)
    if (!txResponse.ok) throw new Error(`Mirror Node returned ${txResponse.status} for the executed schedule ${scheduleId}`)
    const body = await txResponse.json() as { transactions?: Array<Record<string, any>> }
    const tx = (body.transactions ?? [])[0]
    if (!tx) throw new Error(`Executed transaction of schedule ${scheduleId} not found on the Mirror Node`)
    // Mints are NFT transfers without a sender
    const mints = (tx.nft_transfers ?? []).filter((t: any) => t.sender_account_id == null)
    const hash = Buffer.from(String(tx.transaction_hash ?? ''), 'base64')
    return {
      status: 'executed',
      result: String(tx.result),
      tokenId: mints[0]?.token_id ?? '',
      serials: mints.map((t: any) => Number(t.serial_number)),
      transactionHash: hash.length > 0 ? toHex(hash) : null
    }
  }

  // CertificateLedger: metadata of a minted serial, from the Mirror Node.
  async getNftMetadata(tokenId: string, serialNumber: number): Promise<string | null> {
    if (!ENTITY_ID.test(tokenId)) throw new Error(`Malformed token id: ${tokenId}`)
    if (!Number.isSafeInteger(serialNumber) || serialNumber < 1) throw new Error(`Malformed serial number: ${serialNumber}`)
    const response = await fetchWithTimeout(`${resolveMirrorUrl()}/api/v1/tokens/${tokenId}/nfts/${serialNumber}`)
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`Mirror Node returned ${response.status} for ${tokenId} serial ${serialNumber}`)
    const nft = await response.json() as { metadata?: string }
    return Buffer.from(String(nft.metadata ?? ''), 'base64').toString('utf8')
  }

  // EscrowLedger: read-only call through the Mirror Node (free); returns the raw ABI-encoded result.
  async query(contractAddress: string, callData: string): Promise<string> {
    return this.mirror().query(contractAddress, callData)
  }
}
