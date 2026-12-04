/**
 * Every escrow call the backend sends carries an explicit fee cap. Without it the SDK falls back to
 * its default of 2 HBAR per call, about 16x what a contract call cost on testnet. The transaction is
 * built for real and stopped by onPrepared before it is sent, exactly where the release flow records it.
 */
import { AccountId, Client, ContractExecuteTransaction, PrivateKey } from '@hashgraph/sdk'
import { HederaService, ESCROW_EXECUTE_MAX_FEE_TINYBAR } from '../../src/services/hedera'

describe('HederaService.execute fee cap', () => {
  let client: Client

  beforeEach(() => {
    // A local network map: nothing is contacted, the transaction is never sent
    client = Client.forNetwork({ '127.0.0.1:50211': AccountId.fromString('0.0.3') })
    client.setOperator(AccountId.fromString('0.0.1001'), PrivateKey.generateECDSA())
  })

  afterEach(() => {
    client.close()
    jest.restoreAllMocks()
  })

  it('caps every escrow call at 0.5 HBAR, set explicitly on the transaction', async () => {
    const service = Object.create(HederaService.prototype) as HederaService
    ;(service as any).client = client
    ;(service as any).options = {}
    // The free simulation passes; the cap is checked on the transaction built after it
    ;(service as any).reader = { query: async () => '0x' }
    const stop = new Error('stopped before sending')
    const spy = jest.spyOn(ContractExecuteTransaction.prototype, 'setMaxTransactionFee')

    await expect(service.execute('0x' + '11'.repeat(20), '0x12345678', async () => { throw stop })).rejects.toBe(stop)
    const cap = (spy.mock.calls[0]?.[0] as any)?.toTinybars().toString()

    expect(ESCROW_EXECUTE_MAX_FEE_TINYBAR).toBe(50_000_000n)
    expect(cap).toBe('50000000')
  })
})
