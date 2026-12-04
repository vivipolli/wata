import {
  Client,
  TopicMessageSubmitTransaction,
  TopicId,
  PrivateKey,
  AccountId,
  Hbar,
} from '@hashgraph/sdk'
import { config } from 'dotenv'
import { createHederaClient } from '../utils/hederaNetwork'
import { operatorKeyFromEnv } from './operatorKey'

config()

export interface AuditRecord {
  agreementId: string
  batchId: number
  auditHash: string
  score: number
  timestamp: string
  transactionHash: string
  producerAddress: string
  investorAddress?: string
}

// Fee ceiling of one audit message, the same as the pilot cycle's (1 HBAR = 100,000,000 tinybar).
// A topic message cannot be simulated, so the ceiling is what bounds its cost.
export const HCS_MESSAGE_MAX_FEE_TINYBAR = 100_000_000n

/** HCS_TOPIC_ID as a topic id, or null when unset. A malformed value is refused, never ignored. */
export function topicIdFromEnv(env: NodeJS.ProcessEnv = process.env): TopicId | null {
  const raw = env.HCS_TOPIC_ID?.trim()
  if (!raw) return null
  if (!/^0\.0\.[0-9]+$/.test(raw)) throw new Error('HCS_TOPIC_ID must be a topic id like 0.0.N')
  return TopicId.fromString(raw)
}

export class HederaConsensusService {
  private client: Client
  private topicId: TopicId | null
  private operatorId: AccountId
  private operatorKey: PrivateKey

  constructor() {
    this.operatorId = AccountId.fromString(process.env.HEDERA_ACCOUNT_ID!)
    this.operatorKey = operatorKeyFromEnv()
    this.topicId = topicIdFromEnv()
    this.client = createHederaClient()
    this.client.setOperator(this.operatorId, this.operatorKey)
  }

  async publishAuditRecord(record: AuditRecord): Promise<string> {
    // The audit topic is created once by the deploy tooling; publishing never creates (and pays for) a new one.
    if (!this.topicId) {
      throw new Error('HCS_TOPIC_ID is not set: create the audit topic with the deploy tooling and configure it')
    }

    const message = JSON.stringify({
      type: 'audit_record',
      data: record,
      timestamp: new Date().toISOString(),
      version: '1.0'
    })

    const submitResponse = await new TopicMessageSubmitTransaction()
      .setTopicId(this.topicId)
      .setMessage(message)
      .setMaxTransactionFee(Hbar.fromTinybars(HCS_MESSAGE_MAX_FEE_TINYBAR.toString()))
      .execute(this.client)
    // The receipt throws on any status other than SUCCESS
    await submitResponse.getReceipt(this.client)

    const transactionId = submitResponse.transactionId.toString()
    console.log(`Audit record published to HCS: ${transactionId}`)
    return transactionId
  }
}

// Built on first use, not on import: importing this module reads no environment and opens no client.
let instance: HederaConsensusService | null = null
export function getHcsService(): HederaConsensusService {
  instance ??= new HederaConsensusService()
  return instance
}
