/**
 * The Hedera SDK still encodes and decodes after the protobufjs and @grpc/grpc-js overrides
 * (package.json "resolutions", audit 2026-11-20): the SDK pins vulnerable versions of both. Everything here is
 * offline: transactions and queries are built, frozen with fixed node ids, signed, serialized and parsed back.
 */
import fs from 'fs'
import path from 'path'
import {
  AccountId, ContractExecuteTransaction, ContractId, Hbar, PrivateKey, TopicMessageSubmitTransaction,
  Transaction, TransactionId, TransferTransaction, TopicId, Timestamp, AccountBalanceQuery, Query
} from '@hashgraph/sdk'

const NODE = AccountId.fromString('0.0.3')
const PAYER = AccountId.fromString('0.0.1002')
const txId = () => TransactionId.withValidStart(PAYER, new Timestamp(1_763_640_000, 0))

describe('SDK protobuf round trip (offline)', () => {
  it('serializes and parses back a signed transfer with its fields and signature', async () => {
    const key = PrivateKey.generateECDSA()
    const tx = new TransferTransaction()
      .setTransactionId(txId()).setNodeAccountIds([NODE])
      .addHbarTransfer(PAYER, Hbar.fromTinybars(-150)).addHbarTransfer(AccountId.fromString('0.0.2002'), Hbar.fromTinybars(150))
      .setMaxTransactionFee(Hbar.fromTinybars(2_000_000)).setTransactionMemo('round trip')
      .freeze()
    await tx.sign(key)
    const back = Transaction.fromBytes(tx.toBytes()) as TransferTransaction
    expect(back).toBeInstanceOf(TransferTransaction)
    expect(back.transactionId!.toString()).toBe(txId().toString())
    expect(back.transactionMemo).toBe('round trip')
    expect(back.maxTransactionFee!.toTinybars().toString()).toBe('2000000')
    expect(back.hbarTransfers.get(PAYER)!.toTinybars().toString()).toBe('-150')
    const signatures = back.getSignatures().get(NODE)!.get(txId())!
    expect(signatures.get(key.publicKey)).toBeDefined()
  })

  it('keeps contract call data and topic messages byte for byte', () => {
    const data = Uint8Array.from([0xde, 0xad, 0xbe, 0xef, 1, 2, 3])
    const call = new ContractExecuteTransaction().setTransactionId(txId()).setNodeAccountIds([NODE])
      .setContractId(ContractId.fromString('0.0.11262099')).setGas(120_000).setFunctionParameters(data).freeze()
    const callBack = Transaction.fromBytes(call.toBytes()) as ContractExecuteTransaction
    expect(Buffer.from(callBack.functionParameters!)).toEqual(Buffer.from(data))
    expect(callBack.gas!.toString()).toBe('120000')

    const msg = new TopicMessageSubmitTransaction().setTransactionId(txId()).setNodeAccountIds([NODE])
      .setTopicId(TopicId.fromString('0.0.5005')).setMessage('{"audit":"ok"}').freeze()
    const msgBack = Transaction.fromBytes(msg.toBytes()) as TopicMessageSubmitTransaction
    expect(Buffer.from(msgBack.getMessage()!).toString()).toBe('{"audit":"ok"}')
  })

  it('serializes and parses back a query', () => {
    const q = new AccountBalanceQuery().setAccountId(PAYER)
    const back = Query.fromBytes(q.toBytes()) as AccountBalanceQuery
    expect(back).toBeInstanceOf(AccountBalanceQuery)
    expect(back.accountId!.toString()).toBe('0.0.1002')
  })

  it('runs on the overridden protobufjs and @grpc/grpc-js, not the vulnerable versions the SDK pins', () => {
    const version = (name: string) => {
      const sdkDir = path.dirname(require.resolve('@hashgraph/sdk/package.json'))
      return JSON.parse(fs.readFileSync(require.resolve(`${name}/package.json`, { paths: [sdkDir] }), 'utf8')).version as string
    }
    const parts = (v: string) => v.split('.').map(Number)
    const atLeast = (v: string, floor: string) => {
      const [a, b] = [parts(v), parts(floor)]
      for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
      return true
    }
    // First versions with every advisory reported by yarn audit on 2026-11-20 fixed
    expect(atLeast(version('protobufjs'), '8.6.6')).toBe(true)
    expect(atLeast(version('@grpc/grpc-js'), '1.13.6')).toBe(true)
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'))
    expect(pkg.resolutions).toMatchObject({ protobufjs: expect.any(String), '@grpc/grpc-js': expect.any(String) })
  })
})
