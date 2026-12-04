/**
 * The operator key is read by one parser. Before it, the HCS service read a 0x ECDSA key (the Hedera
 * portal format) as ED25519 and would have signed every topic message with the wrong key, while the
 * escrow service read the same value correctly. Client factories are stubbed: no connection is opened.
 */
import { Client, PrivateKey } from '@hashgraph/sdk'
import { operatorKeyFromEnv, parsePrivateKey } from '../../src/services/operatorKey'
import { HederaService } from '../../src/services/hedera'
import { HederaConsensusService } from '../../src/services/hcs'

const ENV_KEYS = ['HEDERA_NETWORK', 'HEDERA_ACCOUNT_ID', 'HEDERA_PRIVATE_KEY'] as const
const savedEnv: Record<string, string | undefined> = {}
const stubClient = { setOperator() { return this } }

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k]
  jest.spyOn(Client, 'forTestnet').mockReturnValue(stubClient as any)
  process.env.HEDERA_NETWORK = 'testnet'
  process.env.HEDERA_ACCOUNT_ID = '0.0.1001'
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  jest.restoreAllMocks()
})

describe('parsePrivateKey', () => {
  it('reads 0x hex as ECDSA and DER with its own type', () => {
    const ecdsa = PrivateKey.generateECDSA()
    const ed = PrivateKey.generateED25519()
    expect(parsePrivateKey('0x' + ecdsa.toStringRaw()).type).toBe('secp256k1')
    expect(parsePrivateKey(ecdsa.toStringDer()).publicKey.toStringRaw()).toBe(ecdsa.publicKey.toStringRaw())
    expect(parsePrivateKey(ed.toStringDer()).publicKey.toStringRaw()).toBe(ed.publicKey.toStringRaw())
  })

  it('refuses raw hex without 0x, whose type would be a guess, without echoing the value', () => {
    const raw = PrivateKey.generateECDSA().toStringRaw()
    expect(() => parsePrivateKey(raw)).toThrow('0x-prefixed hex (ECDSA) or DER hex')
    try { parsePrivateKey(raw) } catch (e) { expect(String(e)).not.toContain(raw) }
  })

  it('refuses raw hex that starts like DER (the SDK would read it as an unrelated ED25519 key)', () => {
    let raw: string
    do { raw = PrivateKey.generateECDSA().toStringRaw() } while (!raw.startsWith('30'))
    expect(() => parsePrivateKey(raw)).toThrow('0x-prefixed hex (ECDSA) or DER hex')
  })

  it('refuses a missing operator key', () => {
    expect(() => operatorKeyFromEnv({})).toThrow('HEDERA_PRIVATE_KEY is not set')
  })
})

describe('both services sign with the same operator key', () => {
  it.each([
    ['0x ECDSA (portal format)', () => { const k = PrivateKey.generateECDSA(); return [k, '0x' + k.toStringRaw()] as const }],
    ['DER ECDSA', () => { const k = PrivateKey.generateECDSA(); return [k, k.toStringDer()] as const }],
    ['DER ED25519', () => { const k = PrivateKey.generateED25519(); return [k, k.toStringDer()] as const }],
  ])('%s', async (_name, make) => {
    const [key, value] = make()
    process.env.HEDERA_PRIVATE_KEY = value
    const escrow = new HederaService()
    await escrow.initialize()
    const hcs = new HederaConsensusService()
    const expected = key.publicKey.toStringRaw()
    expect((escrow as any).privateKey.publicKey.toStringRaw()).toBe(expected)
    expect((hcs as any).operatorKey.publicKey.toStringRaw()).toBe(expected)
  })
})
