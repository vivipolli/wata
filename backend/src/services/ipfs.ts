import { randomUUID } from 'crypto'
import { fetchWithTimeout, PIN_TIMEOUT_MS } from '../utils/fetchTimeout'
import type { IpfsPinner } from './certificate'
import { CID_FORMATS, localCids, type CidFormat } from './cid'
import { CidMismatchError, IpfsPermissionError } from './ipfsErrors'

const PINATA_BASE = 'https://api.pinata.cloud'

/** Settled by the real upload of 2026-11-20: Pinata answered the raw CIDv1 of the uploaded bytes (bafkrei...). */
export const DEFAULT_CID_FORMATS: readonly CidFormat[] = ['raw-v1']

export interface PinResult {
  cid: string
  size: number | null
  isDuplicate: boolean
}

/**
 * Pins exact bytes through the Pinata pinFileToIPFS endpoint (CIDv1 requested), so the CID covers the same
 * bytes the certificate hashes. The CID the provider returns is recomputed locally and must be one of the
 * accepted formats of the same bytes; a different CID means the provider stored other bytes (or the answer
 * was tampered with) and nothing is certified. The real upload of src/scripts/pinataCidCheck.ts showed that
 * Pinata returns the raw CIDv1, so only that format is accepted by default; IPFS_CID_FORMATS can widen it.
 * Provider documentation: https://docs.pinata.cloud/api-reference/endpoint/ipfs/pin-file-to-ipfs
 */
export class PinataPinner implements IpfsPinner {
  constructor(
    private readonly jwt: string,
    private readonly endpoint = `${PINATA_BASE}/pinning/pinFileToIPFS`,
    private readonly formats: readonly CidFormat[] = DEFAULT_CID_FORMATS
  ) {}

  /** Uploads the bytes and returns what the provider answered, without judging the CID. */
  async upload(content: string, name: string, keyvalues?: Record<string, string>): Promise<PinResult> {
    const form = new FormData()
    form.append('file', new Blob([content], { type: 'application/json' }), name)
    form.append('pinataOptions', JSON.stringify({ cidVersion: 1 }))
    form.append('pinataMetadata', JSON.stringify({ name, ...(keyvalues ? { keyvalues } : {}) }))
    const response = await fetchWithTimeout(this.endpoint, { method: 'POST', headers: { Authorization: `Bearer ${this.jwt}` }, body: form }, PIN_TIMEOUT_MS)
    if (!response.ok) throw new Error(`IPFS pinning failed with HTTP ${response.status}`)
    const body = await response.json() as { IpfsHash?: string; PinSize?: number; isDuplicate?: boolean }
    return { cid: String(body.IpfsHash ?? ''), size: typeof body.PinSize === 'number' ? body.PinSize : null, isDuplicate: body.isDuplicate === true }
  }

  async pinJson(content: string, name: string): Promise<string> {
    const { cid } = await this.upload(content, name)
    this.assertMatches(cid, content, name)
    return cid
  }

  /** Throws CidMismatchError (and logs the detail under a correlation id) unless the CID is one of the accepted local CIDs. */
  assertMatches(cid: string, content: string, name: string): void {
    const local = localCids(Buffer.from(content))
    const accepted = this.formats.map(format => local[format]).filter((value): value is string => value !== undefined)
    if (accepted.includes(cid)) return
    const correlationId = randomUUID()
    console.error(JSON.stringify({
      level: 'error', correlationId, context: 'ipfs.cidMismatch', time: new Date().toISOString(),
      provider: 'pinata', fileName: name, bytes: Buffer.byteLength(content), returnedCid: cid, localCids: local, acceptedFormats: this.formats
    }))
    throw new CidMismatchError(correlationId, cid, local as Record<string, string>)
  }

  /** Removes the pin of a CID (https://docs.pinata.cloud/api-reference/endpoint/ipfs/unpin-file). */
  async unpin(cid: string): Promise<void> {
    const response = await fetchWithTimeout(`${new URL(this.endpoint).origin}/pinning/unpin/${encodeURIComponent(cid)}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${this.jwt}` } }, PIN_TIMEOUT_MS)
    if (response.status === 401 || response.status === 403) throw new IpfsPermissionError('unpin', response.status)
    if (!response.ok) throw new Error(`IPFS unpin failed with HTTP ${response.status}`)
  }

  /** Whether the account still has the CID pinned (https://docs.pinata.cloud/api-reference/endpoint/ipfs/list-files, filter cid + status pinned). */
  async isPinned(cid: string): Promise<boolean> {
    const url = `${new URL(this.endpoint).origin}/data/pinList?cid=${encodeURIComponent(cid)}&status=pinned&pageLimit=1`
    const response = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${this.jwt}` } }, PIN_TIMEOUT_MS)
    if (!response.ok) throw new Error(`IPFS pin listing failed with HTTP ${response.status}`)
    const body = await response.json() as { rows?: unknown }
    if (!Array.isArray(body.rows)) throw new Error('IPFS pin listing answered without a rows list')
    return body.rows.length > 0
  }
}

/** IPFS_CID_FORMATS: comma-separated subset of CID_FORMATS; empty or unset means the default (raw-v1). */
export function cidFormatsFromEnv(value = process.env.IPFS_CID_FORMATS): readonly CidFormat[] {
  if (!value || value.trim() === '') return DEFAULT_CID_FORMATS
  const parsed = value.split(',').map(part => part.trim())
  const unknown = parsed.filter(part => !(CID_FORMATS as readonly string[]).includes(part))
  if (unknown.length > 0) throw new Error(`IPFS_CID_FORMATS has unknown format(s): ${unknown.join(', ')} (accepted: ${CID_FORMATS.join(', ')})`)
  return parsed as CidFormat[]
}

/** Pinner selected by IPFS_PROVIDER; fails clearly when none is configured. */
export function pinnerFromEnv(): IpfsPinner {
  const provider = process.env.IPFS_PROVIDER
  if (provider === 'pinata') {
    const jwt = process.env.PINATA_JWT
    if (!jwt) throw new Error('PINATA_JWT is required when IPFS_PROVIDER=pinata')
    return new PinataPinner(jwt, undefined, cidFormatsFromEnv())
  }
  throw new Error('IPFS_PROVIDER must be set to a supported provider (pinata) to pin certificate metadata')
}
