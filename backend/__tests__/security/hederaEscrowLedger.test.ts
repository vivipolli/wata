/**
 * HederaService as the escrow ledger: transaction ids are generated and handed over before the
 * transaction is sent, outcomes come from the receipt, record and Mirror Node, and nothing is
 * assembled by hand. SDK calls are stubbed, so no network or operator key is involved.
 * (The legacy OracleService that also lived here was removed with the turbidity-only path; the
 * per-period oracle is covered by scorePeriod.test.ts.)
 */
import { Interface } from 'ethers'
import { AccountId, ContractExecuteTransaction, ContractCallQuery, ContractId, PrivateKey } from '@hashgraph/sdk'


import { HederaService } from '../../src/services/hedera'
import { EscrowError } from '../../src/services/escrow'
import { MirrorReadError } from '../../src/services/mirrorReader'

const TX_ID = '0.0.1001@1700000000.000000001'
const TX_HASH = '0x' + 'cd'.repeat(48)
const ESCROW = '0x00000000000000000000000000000000000004d2'

const savedEscrowAddress = process.env.ESCROW_CONTRACT_ADDRESS

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  jest.restoreAllMocks()
  process.env.ESCROW_CONTRACT_ADDRESS = savedEscrowAddress
})

describe('HederaService escrow ledger adapter', () => {
  let service: HederaService
  let sent: string[]
  let simulated: Array<{ to: string; data: string; opts: any }>
  let simulate: (to: string, data: string, opts: any) => Promise<string>
  const OPERATOR = '0.0.1013'
  const OK = { status: 'SUCCESS', transactionHash: TX_HASH, logs: [{ address: ESCROW, topics: ['0x' + '11'.repeat(32)], data: '0x2233' }] }

  beforeEach(() => {
    sent = []
    simulated = []
    simulate = async () => '0x'
    service = new HederaService({ recordRetryDelaysMs: [0, 0] })
    ;(service as any).client = { operatorAccountId: AccountId.fromString(OPERATOR) }
    ;(service as any).reader = { query: async (to: string, data: string, opts: any = {}) => { simulated.push({ to, data, opts }); return simulate(to, data, opts) } }
  })

  function stubSend(status: string) {
    jest.spyOn(ContractExecuteTransaction.prototype, 'freezeWith').mockImplementation(function (this: ContractExecuteTransaction) { return this })
    jest.spyOn(ContractExecuteTransaction.prototype, 'execute').mockImplementation(async function (this: ContractExecuteTransaction) {
      sent.push(this.transactionId!.toString())
      return {
        transactionId: this.transactionId,
        getReceiptQuery: () => ({ setValidateStatus: () => ({ execute: async () => ({ status: { toString: () => status } }) }) }),
        // A paid record query must never be used to read the outcome
        getRecord: jest.fn(async () => { throw new Error('paid record query used') })
      } as any
    })
  }

  it('requires a valid ESCROW_CONTRACT_ADDRESS', () => {
    delete process.env.ESCROW_CONTRACT_ADDRESS
    expect(() => service.getEscrowService()).toThrow('ESCROW_CONTRACT_ADDRESS')
    process.env.ESCROW_CONTRACT_ADDRESS = '0.0.1234'
    expect(() => service.getEscrowService()).toThrow('ESCROW_CONTRACT_ADDRESS')
    process.env.ESCROW_CONTRACT_ADDRESS = ESCROW
    // Reads need a Mirror Node: without MIRROR_NODE_URL or HEDERA_NETWORK the service refuses to start.
    const saved = { url: process.env.MIRROR_NODE_URL, net: process.env.HEDERA_NETWORK }
    delete process.env.MIRROR_NODE_URL; delete process.env.HEDERA_NETWORK
    try {
      expect(() => service.getEscrowService()).toThrow('Mirror Node')
      process.env.MIRROR_NODE_URL = 'http://127.0.0.1:38081'
      expect(() => service.getEscrowService()).not.toThrow()
    } finally {
      if (saved.url === undefined) delete process.env.MIRROR_NODE_URL; else process.env.MIRROR_NODE_URL = saved.url
      if (saved.net === undefined) delete process.env.HEDERA_NETWORK; else process.env.HEDERA_NETWORK = saved.net
    }
  })

  it('simulates the call for free as the signer before sending, then reads the outcome from the Mirror Node', async () => {
    stubSend('SUCCESS')
    const lookup = jest.spyOn(service, 'lookup').mockImplementation(async id => ({ transactionId: id, ...OK }))

    const execution = await service.execute(ESCROW, '0xabcdef')

    expect(simulated).toEqual([{ to: ESCROW, data: '0xabcdef', opts: { from: '0x' + AccountId.fromString(OPERATOR).toSolidityAddress(), gas: 300000 } }])
    expect(lookup).toHaveBeenCalledWith(sent[0])
    expect(execution).toEqual({ transactionId: sent[0], ...OK })
  })

  it('simulates as the ECDSA alias when the operator key is ECDSA', async () => {
    stubSend('SUCCESS')
    jest.spyOn(service, 'lookup').mockImplementation(async id => ({ transactionId: id, ...OK }))
    const key = PrivateKey.generateECDSA()
    ;(service as any).privateKey = key
    await service.execute(ESCROW, '0xabcdef')
    expect(simulated[0].opts.from).toBe('0x' + key.publicKey.toEvmAddress())
  })

  it('does not send, nor record a transaction id, when the simulation says the call reverts', async () => {
    stubSend('SUCCESS')
    simulate = async () => { throw new MirrorReadError('REVERTED', 'Contract call reverted', '0x9cc59cb9') }
    const prepared: string[] = []

    await expect(service.execute(ESCROW, '0xabcdef', async id => { prepared.push(id) })).rejects.toMatchObject({ code: 'WOULD_REVERT' })
    expect(prepared).toEqual([])
    expect(sent).toEqual([])
  })

  it('does not send when the simulation cannot run, unless the explicit override is set', async () => {
    stubSend('SUCCESS')
    simulate = async () => { throw new MirrorReadError('UNAVAILABLE', 'down') }
    await expect(service.execute(ESCROW, '0xabcdef')).rejects.toMatchObject({ code: 'PREFLIGHT_UNAVAILABLE' })
    expect(sent).toEqual([])

    const overridden = new HederaService({ allowSendWithoutPreflight: true, recordRetryDelaysMs: [] })
    ;(overridden as any).client = { operatorAccountId: AccountId.fromString(OPERATOR) }
    ;(overridden as any).reader = { query: async () => { throw new MirrorReadError('UNAVAILABLE', 'down') } }
    jest.spyOn(overridden, 'lookup').mockImplementation(async id => ({ transactionId: id, ...OK }))
    await expect(overridden.execute(ESCROW, '0xabcdef')).resolves.toMatchObject({ status: 'SUCCESS' })
    expect(sent).toHaveLength(1)
  })

  it('reports a failed receipt without reading the record or inventing a hash', async () => {
    stubSend('CONTRACT_REVERT_EXECUTED')
    const lookup = jest.spyOn(service, 'lookup')
    const execution = await service.execute(ESCROW, '0xabcdef')
    expect(execution).toEqual({ transactionId: sent[0], status: 'CONTRACT_REVERT_EXECUTED', transactionHash: null, logs: [] })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('waits for the Mirror Node after the write instead of deciding on a missing record', async () => {
    stubSend('SUCCESS')
    let calls = 0
    jest.spyOn(service, 'lookup').mockImplementation(async id => (++calls < 3 ? null : { transactionId: id, ...OK }))
    await expect(service.execute(ESCROW, '0xabcdef')).resolves.toMatchObject({ status: 'SUCCESS' })
    expect(calls).toBe(3)
  })

  it('reports RECORD_PENDING, never a failure, when the record is still not visible after the retries', async () => {
    stubSend('SUCCESS')
    jest.spyOn(service, 'lookup').mockImplementation(async () => null)
    await expect(service.execute(ESCROW, '0xabcdef')).rejects.toMatchObject({ code: 'RECORD_PENDING' })
    expect(sent).toHaveLength(1)
  })

  it('generates the transaction id, hands it over, and only then sends the transaction', async () => {
    stubSend('SUCCESS')
    jest.spyOn(service, 'lookup').mockImplementation(async id => ({ transactionId: id, ...OK }))
    const prepared: string[] = []
    const execution = await service.execute(ESCROW, '0xabcdef', async id => { prepared.push(id); expect(sent).toHaveLength(0) })
    expect(prepared).toHaveLength(1)
    expect(prepared[0].startsWith(OPERATOR + '@')).toBe(true)
    expect(sent).toEqual(prepared)
    expect(execution.transactionId).toBe(prepared[0])
  })

  it('does not send the transaction when the id cannot be recorded first', async () => {
    stubSend('SUCCESS')
    await expect(service.execute(ESCROW, '0xabcdef', async () => { throw new Error('db down') })).rejects.toThrow('db down')
    expect(sent).toHaveLength(0)
  })

  it('reads the escrow through the Mirror Node, never through a paid SDK query', async () => {
    const saved = { url: process.env.MIRROR_NODE_URL, esc: process.env.ESCROW_CONTRACT_ADDRESS }
    process.env.MIRROR_NODE_URL = 'http://127.0.0.1:38081'
    process.env.ESCROW_CONTRACT_ADDRESS = ESCROW
    const paid = jest.spyOn(ContractCallQuery.prototype, 'execute')
    const iface = new Interface(['function getAgreement(uint256 agreementId) view returns (tuple(address producer, address funder, uint256 periodAmount, uint8 scoreThreshold, uint8 mode, bool active, uint256 deposited, uint256 released, uint256 refunded, uint256 committed, uint32 periodCount, uint32 periodsOpened))'])
    const result = iface.encodeFunctionResult('getAgreement', [[ESCROW, ESCROW, 200000000n, 70, 0, true, 600000000n, 0n, 0n, 0n, 12, 0]])
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ result }) }) as any)
    try {
      const escrow = service.getEscrowService()
      await expect(escrow.getAgreement(0)).resolves.toMatchObject({ deposited: '600000000', active: true })
      expect(fetchSpy).toHaveBeenCalledWith('http://127.0.0.1:38081/api/v1/contracts/call', expect.anything())
      expect(paid).not.toHaveBeenCalled()
    } finally {
      process.env.MIRROR_NODE_URL = saved.url
      process.env.ESCROW_CONTRACT_ADDRESS = saved.esc
    }
  })

  it('reads through the Mirror Node reader, never a paid query', async () => {
    simulate = async () => '0x00ff'
    await expect(service.query(ESCROW, '0x1234')).resolves.toBe('0x00ff')
    expect(simulated).toEqual([{ to: ESCROW, data: '0x1234', opts: {} }])
  })
})

describe('HederaService mirror lookup', () => {
  const MIRROR = 'http://127.0.0.1:38081'
  const FULL_HASH_HEX = 'cd'.repeat(48)
  const savedMirror = process.env.MIRROR_NODE_URL
  let service: HederaService
  let requested: string[]

  function stubFetch(routes: Record<string, { status: number; body?: unknown }>) {
    requested = []
    jest.spyOn(global, 'fetch').mockImplementation(async (url: any) => {
      requested.push(String(url))
      const route = routes[String(url)] ?? { status: 404 }
      return { ok: route.status === 200, status: route.status, json: async () => route.body } as any
    })
  }

  beforeEach(() => {
    process.env.MIRROR_NODE_URL = MIRROR
    service = new HederaService()
  })

  afterEach(() => { process.env.MIRROR_NODE_URL = savedMirror })

  const txPath = '0.0.1001-1700000000-000000001'
  const transaction = (result: string) => ({
    status: 200,
    body: { transactions: [
      { name: 'CONTRACTCALL', result, nonce: 0, parent_consensus_timestamp: null, transaction_hash: Buffer.from(FULL_HASH_HEX, 'hex').toString('base64') }
    ] }
  })

  it('resolves the Mirror Node through the single resolver: explicit https or loopback, else from HEDERA_NETWORK', async () => {
    const savedNetwork = process.env.HEDERA_NETWORK
    try {
      delete process.env.MIRROR_NODE_URL
      delete process.env.HEDERA_NETWORK
      await expect(service.lookup(TX_ID)).rejects.toThrow('HEDERA_NETWORK')
      process.env.MIRROR_NODE_URL = 'ftp://mirror'
      await expect(service.lookup(TX_ID)).rejects.toThrow('MIRROR_NODE_URL')
      process.env.MIRROR_NODE_URL = 'http://mirror.example.com'
      await expect(service.lookup(TX_ID)).rejects.toThrow('MIRROR_NODE_URL')
      delete process.env.MIRROR_NODE_URL
      process.env.HEDERA_NETWORK = 'testnet'
      stubFetch({})
      await expect(service.lookup(TX_ID)).resolves.toBeNull()
      expect(requested).toEqual([`https://testnet.mirrornode.hedera.com/api/v1/transactions/${txPath}`])
    } finally {
      process.env.HEDERA_NETWORK = savedNetwork
      process.env.MIRROR_NODE_URL = MIRROR
    }
  })

  it('returns null when the mirror does not know the transaction', async () => {
    stubFetch({})
    await expect(service.lookup(TX_ID)).resolves.toBeNull()
    expect(requested).toEqual([`${MIRROR}/api/v1/transactions/${txPath}`])
  })

  it('maps a successful release: full 48-byte hash and logs from the contract result', async () => {
    stubFetch({
      [`${MIRROR}/api/v1/transactions/${txPath}`]: transaction('SUCCESS'),
      [`${MIRROR}/api/v1/contracts/results/${txPath}`]: { status: 200, body: {
        result: 'SUCCESS',
        logs: [{ address: ESCROW, topics: ['0x' + '11'.repeat(32)], data: '0x2233' }]
      } }
    })

    await expect(service.lookup(TX_ID)).resolves.toEqual({
      transactionId: TX_ID,
      status: 'SUCCESS',
      transactionHash: '0x' + FULL_HASH_HEX,
      logs: [{ address: ESCROW, topics: ['0x' + '11'.repeat(32)], data: '0x2233' }]
    })
  })

  it('maps a failed transaction without hash or logs', async () => {
    stubFetch({ [`${MIRROR}/api/v1/transactions/${txPath}`]: transaction('CONTRACT_REVERT_EXECUTED') })

    await expect(service.lookup(TX_ID)).resolves.toEqual({ transactionId: TX_ID, status: 'CONTRACT_REVERT_EXECUTED', transactionHash: null, logs: [] })
    expect(requested).toHaveLength(1)
  })

  it('pads the nanoseconds of the transaction id for the mirror', async () => {
    stubFetch({})
    await service.lookup('0.0.1013@1700000000.42')
    expect(requested[0]).toBe(`${MIRROR}/api/v1/transactions/0.0.1013-1700000000-000000042`)
  })

  it('rejects a malformed transaction id before any request', async () => {
    stubFetch({})
    await expect(service.lookup('0.0.1013@abc')).rejects.toThrow('transaction id')
    expect(requested).toHaveLength(0)
  })

  describe('by Ethereum transaction hash (wallet sent through the JSON-RPC relay)', () => {
    const EVM_HASH = '0x' + 'ab'.repeat(32)
    const TS = '1700000000.000000001'
    // The relay operator pays for the Ethereum transaction, so its id has the relay account
    const relayTxPath = '0.0.902-1700000000-000000001'
    const contractResult = (hash = EVM_HASH, timestamp: unknown = TS) => ({ status: 200, body: { hash, timestamp } })
    const atTimestamp = (tx: Record<string, unknown>) => ({ status: 200, body: { transactions: [tx] } })
    const ethereumTx = { name: 'ETHEREUMTRANSACTION', transaction_id: relayTxPath, nonce: 0, parent_consensus_timestamp: null }

    it('resolves the hash to the Hedera transaction id and reads that transaction', async () => {
      stubFetch({
        [`${MIRROR}/api/v1/contracts/results/${EVM_HASH}`]: contractResult(),
        [`${MIRROR}/api/v1/transactions?timestamp=${TS}`]: atTimestamp(ethereumTx),
        [`${MIRROR}/api/v1/transactions/${relayTxPath}`]: transaction('SUCCESS'),
        [`${MIRROR}/api/v1/contracts/results/${relayTxPath}`]: { status: 200, body: { logs: [] } }
      })

      await expect(service.lookup(EVM_HASH.toUpperCase().replace('0X', '0x'))).resolves.toEqual({
        transactionId: '0.0.902@1700000000.000000001',
        status: 'SUCCESS',
        transactionHash: '0x' + FULL_HASH_HEX,
        logs: []
      })
      expect(requested[0]).toBe(`${MIRROR}/api/v1/contracts/results/${EVM_HASH}`)
    })

    it('returns null while the mirror does not know the hash', async () => {
      stubFetch({})
      await expect(service.lookup(EVM_HASH)).resolves.toBeNull()
      expect(requested).toEqual([`${MIRROR}/api/v1/contracts/results/${EVM_HASH}`])
    })

    it('carries the resolved id on a failed transaction', async () => {
      stubFetch({
        [`${MIRROR}/api/v1/contracts/results/${EVM_HASH}`]: contractResult(),
        [`${MIRROR}/api/v1/transactions?timestamp=${TS}`]: atTimestamp(ethereumTx),
        [`${MIRROR}/api/v1/transactions/${relayTxPath}`]: transaction('CONTRACT_REVERT_EXECUTED')
      })
      await expect(service.lookup(EVM_HASH)).resolves.toEqual({
        transactionId: '0.0.902@1700000000.000000001', status: 'CONTRACT_REVERT_EXECUTED', transactionHash: null, logs: []
      })
    })

    it('refuses a contract result that belongs to another hash', async () => {
      stubFetch({ [`${MIRROR}/api/v1/contracts/results/${EVM_HASH}`]: contractResult('0x' + 'cd'.repeat(32)) })
      await expect(service.lookup(EVM_HASH)).rejects.toThrow('does not belong')
      expect(requested).toHaveLength(1)
    })

    it('refuses a contract result without a consensus timestamp', async () => {
      stubFetch({ [`${MIRROR}/api/v1/contracts/results/${EVM_HASH}`]: contractResult(EVM_HASH, null) })
      await expect(service.lookup(EVM_HASH)).rejects.toThrow('consensus timestamp')
    })

    it('refuses a timestamp that does not hold an Ethereum transaction', async () => {
      stubFetch({
        [`${MIRROR}/api/v1/contracts/results/${EVM_HASH}`]: contractResult(),
        [`${MIRROR}/api/v1/transactions?timestamp=${TS}`]: atTimestamp({ ...ethereumTx, name: 'CONTRACTCALL' })
      })
      // Final, not an outage: the route answers not_a_deposit instead of asking to retry forever
      const error = await service.lookup(EVM_HASH).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(EscrowError)
      expect((error as EscrowError).code).toBe('NOT_ETHEREUM_TX')
      expect((error as Error).message).toContain('CONTRACTCALL')
    })

    it('returns null while the transaction at the timestamp is not listed yet', async () => {
      stubFetch({
        [`${MIRROR}/api/v1/contracts/results/${EVM_HASH}`]: contractResult(),
        [`${MIRROR}/api/v1/transactions?timestamp=${TS}`]: { status: 200, body: { transactions: [] } }
      })
      await expect(service.lookup(EVM_HASH)).resolves.toBeNull()
    })

    it('treats a mirror inconsistency as unknown, not as a final answer', async () => {
      stubFetch({ [`${MIRROR}/api/v1/contracts/results/${EVM_HASH}`]: contractResult('0x' + 'cd'.repeat(32)) })
      const error = await service.lookup(EVM_HASH).catch((e: unknown) => e)
      expect(error).not.toBeInstanceOf(EscrowError)
    })

    it('reports a mirror error instead of a missing transaction', async () => {
      stubFetch({ [`${MIRROR}/api/v1/contracts/results/${EVM_HASH}`]: { status: 503 } })
      await expect(service.lookup(EVM_HASH)).rejects.toThrow('503')
    })
  })
})
