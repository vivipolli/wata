/**
 * Mirror Node contract reader (D2): free, keyless reads through POST /api/v1/contracts/call.
 * The URL must be https (plain http only on loopback), and nothing can be sent as a transaction.
 */
import { MirrorContractReader, MirrorReadError, resolveMirrorUrl, readOnlyLedger, createMirrorEscrowReader } from '../../src/services/mirrorReader'

const BASE = 'https://testnet.mirrornode.hedera.com'
const TO = '0x0000000000000000000000000000000000aa8f45'
const ok = (body: unknown, status = 200) => jest.fn(async () => new Response(JSON.stringify(body), { status }))

describe('MirrorContractReader.query', () => {
  it('posts to /api/v1/contracts/call with to, data and the latest block', async () => {
    const fetchFn = ok({ result: '0x01' })
    const out = await new MirrorContractReader(BASE, fetchFn as any).query(TO, '0xabcdef')
    expect(out).toBe('0x01')
    const [url, init] = (fetchFn.mock.calls[0] as unknown) as [string, RequestInit]
    expect(url).toBe(`${BASE}/api/v1/contracts/call`)
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ to: TO, data: '0xabcdef', block: 'latest' })
  })

  it.each([{ result: 'not-hex' }, { result: 12 }, {}])('rejects a result that is not hex: %j', async (body) => {
    await expect(new MirrorContractReader(BASE, ok(body) as any).query(TO, '0x00')).rejects.toMatchObject({ code: 'BAD_RESPONSE' })
  })

  it('maps 429 to RATE_LIMITED and 5xx to UNAVAILABLE', async () => {
    await expect(new MirrorContractReader(BASE, ok({}, 429) as any).query(TO, '0x00')).rejects.toMatchObject({ code: 'RATE_LIMITED' })
    await expect(new MirrorContractReader(BASE, ok({}, 503) as any).query(TO, '0x00')).rejects.toMatchObject({ code: 'UNAVAILABLE' })
  })

  it('reports a contract revert with its revert data', async () => {
    const fetchFn = ok({ _status: { messages: [{ message: 'CONTRACT_REVERT_EXECUTED', detail: '', data: '0x9cc59cb9' }] } }, 400)
    const err = await new MirrorContractReader(BASE, fetchFn as any).query(TO, '0x00').catch((e) => e)
    expect(err).toMatchObject({ code: 'REVERTED', revertData: '0x9cc59cb9' })
    await expect(new MirrorContractReader(BASE, ok({ _status: { messages: [{ message: 'Invalid' }] } }, 400) as any).query(TO, '0x00'))
      .rejects.toMatchObject({ code: 'BAD_RESPONSE' })
  })

  it('times out when the Mirror Node does not answer', async () => {
    const hang = jest.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    }))
    const err = await new MirrorContractReader(BASE, hang as any, 20).query(TO, '0x00').catch((e) => e)
    expect(err).toBeInstanceOf(MirrorReadError)
    expect(err.code).toBe('TIMEOUT')
  })
})

describe('resolveMirrorUrl', () => {
  it('maps testnet and mainnet', () => {
    expect(resolveMirrorUrl({ HEDERA_NETWORK: 'testnet' })).toBe('https://testnet.mirrornode.hedera.com')
    expect(resolveMirrorUrl({ HEDERA_NETWORK: 'mainnet' })).toBe('https://mainnet.mirrornode.hedera.com')
  })

  it('fails fast on an unknown or missing network', () => {
    expect(() => resolveMirrorUrl({ HEDERA_NETWORK: 'previewnet' })).toThrow()
    // The local network never falls back to a public Mirror Node
    expect(() => resolveMirrorUrl({ HEDERA_NETWORK: 'local' })).toThrow('loopback')
    expect(() => resolveMirrorUrl({ HEDERA_NETWORK: 'local', MIRROR_NODE_URL: 'https://testnet.mirrornode.hedera.com' })).toThrow('loopback')
    expect(resolveMirrorUrl({ HEDERA_NETWORK: 'local', MIRROR_NODE_URL: 'http://127.0.0.1:38081' })).toBe('http://127.0.0.1:38081')
    expect(() => resolveMirrorUrl({})).toThrow()
  })

  it('accepts an https override and http only on loopback', () => {
    expect(resolveMirrorUrl({ MIRROR_NODE_URL: 'https://mirror.example.org/' })).toBe('https://mirror.example.org')
    expect(resolveMirrorUrl({ MIRROR_NODE_URL: 'http://127.0.0.1:5551' })).toBe('http://127.0.0.1:5551')
    expect(() => resolveMirrorUrl({ MIRROR_NODE_URL: 'http://mirror.example.org' })).toThrow()
  })
})

describe('read-only escrow client', () => {
  it('refuses to execute or look up transactions', async () => {
    const ledger = readOnlyLedger({ query: jest.fn() })
    await expect(ledger.execute(TO, '0x00')).rejects.toThrow('read-only')
    await expect(ledger.lookup('0.0.1@1.1')).rejects.toThrow('read-only')
  })

  it('requires a valid escrow address', () => {
    expect(() => createMirrorEscrowReader({ HEDERA_NETWORK: 'testnet' })).toThrow('ESCROW_CONTRACT_ADDRESS')
    expect(() => createMirrorEscrowReader({ HEDERA_NETWORK: 'testnet', ESCROW_CONTRACT_ADDRESS: '0.0.11177797' })).toThrow('ESCROW_CONTRACT_ADDRESS')
  })
})
