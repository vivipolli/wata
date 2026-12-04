/**
 * HCS audit publishing reads its topic from HCS_TOPIC_ID. Before this, the variable was never read:
 * every publication failed and the failure only reached the log. The module is also inert on import,
 * so a route that never publishes does not need the operator configured. No connection is opened.
 */
import { Client, PrivateKey, TopicMessageSubmitTransaction } from '@hashgraph/sdk'
import { HCS_MESSAGE_MAX_FEE_TINYBAR, HederaConsensusService, topicIdFromEnv } from '../../src/services/hcs'

const ENV_KEYS = ['HEDERA_NETWORK', 'HEDERA_ACCOUNT_ID', 'HEDERA_PRIVATE_KEY', 'HCS_TOPIC_ID'] as const
const savedEnv: Record<string, string | undefined> = {}
const stubClient = { setOperator() { return this } }

const record = {
  agreementId: '1', batchId: 2, auditHash: 'ab'.repeat(32), score: 80,
  timestamp: '2026-11-02T00:00:00Z', transactionHash: '0x' + 'cd'.repeat(32), producerAddress: '0x' + '11'.repeat(20),
}

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k]
  jest.spyOn(Client, 'forTestnet').mockReturnValue(stubClient as any)
  process.env.HEDERA_NETWORK = 'testnet'
  process.env.HEDERA_ACCOUNT_ID = '0.0.1001'
  process.env.HEDERA_PRIVATE_KEY = PrivateKey.generateED25519().toStringDer()
  delete process.env.HCS_TOPIC_ID
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  jest.restoreAllMocks()
})

describe('topicIdFromEnv', () => {
  it('reads a topic id, treats unset as none and refuses a malformed value', () => {
    expect(topicIdFromEnv({ HCS_TOPIC_ID: '0.0.4242' })?.toString()).toBe('0.0.4242')
    expect(topicIdFromEnv({})).toBeNull()
    expect(topicIdFromEnv({ HCS_TOPIC_ID: '  ' })).toBeNull()
    expect(() => topicIdFromEnv({ HCS_TOPIC_ID: 'topic-1' })).toThrow('0.0.N')
  })
})

describe('HederaConsensusService', () => {
  it('publishes to the configured topic with the 1 HBAR ceiling', async () => {
    process.env.HCS_TOPIC_ID = '0.0.4242'
    const sent: TopicMessageSubmitTransaction[] = []
    jest.spyOn(TopicMessageSubmitTransaction.prototype, 'execute').mockImplementation(function (this: TopicMessageSubmitTransaction) {
      sent.push(this)
      return Promise.resolve({ transactionId: { toString: () => '0.0.1001@1.2' }, getReceipt: async () => ({}) }) as any
    })
    const id = await new HederaConsensusService().publishAuditRecord(record)
    expect(id).toBe('0.0.1001@1.2')
    expect(sent).toHaveLength(1)
    expect(sent[0].topicId?.toString()).toBe('0.0.4242')
    expect(sent[0].maxTransactionFee?.toTinybars().toString()).toBe(HCS_MESSAGE_MAX_FEE_TINYBAR.toString())
    expect(JSON.parse(String(Buffer.from(sent[0].getMessage()!))).data.auditHash).toBe(record.auditHash)
  })

  it('refuses to publish without a topic and sends nothing', async () => {
    const execute = jest.spyOn(TopicMessageSubmitTransaction.prototype, 'execute')
    await expect(new HederaConsensusService().publishAuditRecord(record)).rejects.toThrow('HCS_TOPIC_ID is not set')
    expect(execute).not.toHaveBeenCalled()
  })

  it('is inert on import: no environment read, no client', () => {
    for (const k of ENV_KEYS) delete process.env[k]
    jest.isolateModules(() => {
      expect(() => require('../../src/services/hcs')).not.toThrow()
    })
  })
})
