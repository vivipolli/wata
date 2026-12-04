/**
 * The real-upload script, rehearsed against a fake Pinata on a loopback port: no request leaves the machine.
 * The fake computes nothing itself except which CID format to answer with.
 */
import http from 'http'
import type { AddressInfo } from 'net'
import { runCheck, type CheckResult } from '../../src/scripts/pinataCidCheck'
import { localCids } from '../../src/services/cid'

const JWT = 'jwt-for-the-fake-server-0123456789'

type Mode = { cid: 'raw-v1' | 'dag-pb-v0' | 'dag-pb-v1' | 'wrong'; unpin?: number; stillPinned?: boolean; upload?: number; duplicate?: boolean }

let server: http.Server
let base: string
let mode: Mode
let pinned: Set<string>
let requests: { method: string; path: string; auth: string | undefined }[]

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const url = new URL(req.url ?? '/', 'http://x')
    requests.push({ method: req.method ?? '', path: url.pathname, auth: req.headers.authorization })
    const reply = (status: number, body: string) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(body) }
    if (req.headers.authorization !== `Bearer ${JWT}`) return reply(401, '{}')
    if (req.method === 'POST' && url.pathname === '/pinning/pinFileToIPFS') {
      if (mode.upload) return reply(mode.upload, '{}')
      const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': String(req.headers['content-type']) } }).formData()
      const bytes = Buffer.from(await (form.get('file') as Blob).arrayBuffer())
      const cids = localCids(bytes)
      const cid = mode.cid === 'wrong' ? localCids(Buffer.from('other'))['raw-v1']! : cids[mode.cid]!
      pinned.add(cid)
      return reply(200, JSON.stringify({ IpfsHash: cid, PinSize: bytes.length, Timestamp: 'now', isDuplicate: mode.duplicate === true }))
    }
    if (req.method === 'DELETE' && url.pathname.startsWith('/pinning/unpin/')) {
      if (mode.unpin) return reply(mode.unpin, 'nope')
      if (!mode.stillPinned) pinned.delete(decodeURIComponent(url.pathname.split('/').pop()!))
      return reply(200, 'OK')
    }
    if (req.method === 'GET' && url.pathname === '/data/pinList') {
      return reply(200, JSON.stringify({ rows: pinned.has(url.searchParams.get('cid') ?? '') ? [{ ipfs_pin_hash: 'x' }] : [] }))
    }
    reply(404, '{}')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())))
beforeEach(() => { mode = { cid: 'raw-v1' }; pinned = new Set(); requests = [] })

const run = async (overrides: { jwt?: string; baseUrl?: string } = {}) => {
  const lines: string[] = []
  const outcome: { result?: CheckResult; error?: unknown } = await runCheck({ jwt: JWT, baseUrl: base, waitMs: 1, ...overrides }, line => lines.push(line))
    .then(result => ({ result }), error => ({ error }))
  return { lines, ...outcome }
}

describe('pinataCidCheck', () => {
  it.each(['raw-v1', 'dag-pb-v0', 'dag-pb-v1'] as const)('reports a match for %s, removes the test pin and confirms it', async format => {
    mode = { cid: format }
    const { lines, result } = await run()
    expect(result).toMatchObject({ ok: true, matchedFormats: [format], removed: true })
    expect(lines.join('\n')).toContain(`BATEM: formato ${format}`)
    expect(pinned.size).toBe(0)
    expect(requests.map(r => `${r.method} ${r.path}`)).toEqual(['POST /pinning/pinFileToIPFS', 'DELETE /pinning/unpin/' + result!.returnedCid, 'GET /data/pinList'])
  })

  it('reports a mismatch (not ok) and still removes the pin', async () => {
    mode = { cid: 'wrong' }
    const { lines, result } = await run()
    expect(result).toMatchObject({ ok: false, matchedFormats: [], removed: true })
    expect(lines.join('\n')).toContain('NÃO BATEM')
    expect(pinned.size).toBe(0)
  })

  it('never prints the credential', async () => {
    const { lines } = await run()
    expect(lines.join('\n')).not.toContain(JWT)
  })

  it('stops when the upload fails and sends nothing else', async () => {
    mode = { cid: 'raw-v1', upload: 500 }
    const { error } = await run()
    expect(String(error)).toContain('HTTP 500')
    expect(requests).toHaveLength(1)
  })

  it('fails loudly, naming the file and CID to remove by hand, when the unpin fails', async () => {
    mode = { cid: 'raw-v1', unpin: 500 }
    const { lines, error } = await run()
    expect(String(error)).toContain('unpin failed')
    expect(lines.join('\n')).toMatch(/Remover à mão.*wata-cid-check-test\.json.*CID bafkrei/)
  })

  it.each([401, 403])('says clearly that the key may not remove files (HTTP %i) and where to remove the pin by hand', async status => {
    mode = { cid: 'raw-v1', unpin: status }
    const { lines, error } = await run()
    expect(String(error)).toContain(`not allowed to unpin (HTTP ${status})`)
    const text = lines.join('\n')
    expect(text).toContain('a chave do Pinata não tem permissão de remover arquivos')
    expect(text).toMatch(/Remover à mão.*wata-cid-check-test\.json.*CID bafkrei/)
    expect(text).not.toContain(JWT)
  })

  it('fails when the pin is still listed after the removal', async () => {
    mode = { cid: 'raw-v1', stillPinned: true }
    const { error } = await run()
    expect(String(error)).toContain('not confirmed as removed')
  })

  it('does not remove a pin that Pinata reports as already existing', async () => {
    mode = { cid: 'raw-v1', duplicate: true }
    const { error } = await run()
    expect(String(error)).toContain('duplicate')
    expect(requests.map(r => r.method)).toEqual(['POST'])
  })

  it('refuses to run without the credential or against a non-loopback address, before any request', async () => {
    expect(String((await run({ jwt: '' })).error)).toContain('PINATA_JWT')
    expect(String((await run({ baseUrl: 'http://example.com:80' })).error)).toContain('loopback')
    expect(requests).toHaveLength(0)
  })
})
