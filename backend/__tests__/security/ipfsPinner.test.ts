/**
 * IPFS pinning (F5): the exact metadata bytes are uploaded, so the returned CID covers what the
 * certificate hashed. fetch is stubbed; no request leaves the machine.
 */
import { PinataPinner, pinnerFromEnv, cidFormatsFromEnv } from '../../src/services/ipfs'
import { CidMismatchError } from '../../src/services/ipfsErrors'
import { localCids } from '../../src/services/cid'

afterEach(() => jest.restoreAllMocks())

describe('PinataPinner', () => {
  it('uploads the exact bytes with the bearer token and returns the CID', async () => {
    let sent: any
    const expected = localCids(Buffer.from('{"a":1}'))['raw-v1']!
    jest.spyOn(global, 'fetch').mockImplementation(async (url: any, init: any) => {
      sent = { url: String(url), init }
      return { ok: true, status: 200, json: async () => ({ IpfsHash: expected }) } as any
    })

    const cid = await new PinataPinner('jwt-for-test').pinJson('{"a":1}', 'c.json')

    expect(cid).toBe(expected)
    expect(sent.url).toBe('https://api.pinata.cloud/pinning/pinFileToIPFS')
    expect(sent.init.headers.Authorization).toBe('Bearer jwt-for-test')
    expect(await (sent.init.body.get('file') as Blob).text()).toBe('{"a":1}')
  })

  it('fails on an HTTP error', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(async () => ({ ok: false, status: 401, json: async () => ({}) }) as any)
    await expect(new PinataPinner('x').pinJson('{}', 'c.json')).rejects.toThrow('401')
  })
})

describe('PinataPinner CID check', () => {
  const content = '{"a":1}'
  const local = localCids(Buffer.from(content))
  const stub = (cid: string) => jest.spyOn(global, 'fetch').mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ IpfsHash: cid }) }) as any)

  it('accepts by default only the raw CIDv1, the format the real upload showed Pinata returns', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    stub(local['raw-v1']!)
    await expect(new PinataPinner('jwt').pinJson(content, 'c.json')).resolves.toBe(local['raw-v1'])
    for (const other of ['dag-pb-v0', 'dag-pb-v1'] as const) {
      stub(local[other]!)
      await expect(new PinataPinner('jwt').pinJson(content, 'c.json')).rejects.toBeInstanceOf(CidMismatchError)
    }
  })

  it.each(['raw-v1', 'dag-pb-v0', 'dag-pb-v1'] as const)('accepts the %s CID of the same bytes when that format is configured', async format => {
    stub(local[format]!)
    await expect(new PinataPinner('jwt', undefined, [format]).pinJson(content, 'c.json')).resolves.toBe(local[format])
  })

  it('refuses a well-formed CID that belongs to other bytes, logs the detail under a correlation id and never logs the credential', async () => {
    const other = localCids(Buffer.from('{"a":2}'))['raw-v1']!
    stub(other)
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)

    const error = await new PinataPinner('secret-jwt-value').pinJson(content, 'c.json').catch(e => e)

    expect(error).toBeInstanceOf(CidMismatchError)
    expect(error.correlationId).toMatch(/^[0-9a-f-]{36}$/)
    const line = JSON.parse(String(log.mock.calls[0][0]))
    expect(line).toMatchObject({ level: 'error', context: 'ipfs.cidMismatch', correlationId: error.correlationId, returnedCid: other, localCids: local })
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret-jwt-value')
    expect(error.message).not.toContain('secret-jwt-value')
  })

  it('refuses an empty answer', async () => {
    stub('')
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(new PinataPinner('jwt').pinJson(content, 'c.json')).rejects.toBeInstanceOf(CidMismatchError)
  })

  it('accepts only the configured formats once the real upload has settled which one is used', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    stub(local['raw-v1']!)
    await expect(new PinataPinner('jwt', undefined, ['dag-pb-v1']).pinJson(content, 'c.json')).rejects.toBeInstanceOf(CidMismatchError)
    await expect(new PinataPinner('jwt', undefined, ['raw-v1']).pinJson(content, 'c.json')).resolves.toBe(local['raw-v1'])
  })

  it('upload() reports the answer without judging it, and unpin() sends DELETE to the unpin path', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ IpfsHash: 'x', PinSize: 7, isDuplicate: true }) }) as any)
    await expect(new PinataPinner('jwt').upload(content, 'c.json', { wata: 'test' })).resolves.toEqual({ cid: 'x', size: 7, isDuplicate: true })
    await new PinataPinner('jwt').unpin('bafyabc')
    const last = (global.fetch as jest.Mock).mock.calls.at(-1)
    expect(String(last[0])).toBe('https://api.pinata.cloud/pinning/unpin/bafyabc')
    expect(last[1].method).toBe('DELETE')
  })
})

describe('cidFormatsFromEnv', () => {
  it('defaults to raw-v1, accepts a subset and refuses an unknown one', () => {
    expect(cidFormatsFromEnv(undefined)).toEqual(['raw-v1'])
    expect(cidFormatsFromEnv('')).toEqual(['raw-v1'])
    expect(cidFormatsFromEnv('raw-v1, dag-pb-v1')).toEqual(['raw-v1', 'dag-pb-v1'])
    expect(() => cidFormatsFromEnv('raw-v2')).toThrow('raw-v2')
  })
})

describe('pinnerFromEnv', () => {
  it('requires a supported provider and its credential', () => {
    const saved = { ...process.env }
    delete process.env.IPFS_PROVIDER
    expect(() => pinnerFromEnv()).toThrow('IPFS_PROVIDER')
    process.env.IPFS_PROVIDER = 'pinata'
    delete process.env.PINATA_JWT
    expect(() => pinnerFromEnv()).toThrow('PINATA_JWT')
    Object.assign(process.env, saved)
  })
})
