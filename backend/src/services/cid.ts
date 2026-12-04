import crypto from 'crypto'
import { rawCid } from './certificate'

/**
 * The CIDs a provider may legitimately return for the exact bytes of a file. Which of them the provider
 * really uses is decided by a real upload (see src/scripts/pinataCidCheck.ts), not assumed here.
 *  - raw-v1:     CIDv1, codec raw (0x55): the bytes are the block.
 *  - dag-pb-v0:  CIDv0 (Qm...), UnixFS file wrapped in a dag-pb node.
 *  - dag-pb-v1:  CIDv1, codec dag-pb (0x70), same multihash as dag-pb-v0, base32.
 */
export const CID_FORMATS = ['raw-v1', 'dag-pb-v0', 'dag-pb-v1'] as const
export type CidFormat = (typeof CID_FORMATS)[number]

/** Default UnixFS chunk size of IPFS importers: a larger file is split into several blocks and has no single-block CID. */
export const SINGLE_BLOCK_MAX_BYTES = 262_144

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

function base32(bytes: Uint8Array): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
    value &= (1 << bits) - 1
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31]
  return out
}

function base58(bytes: Uint8Array): string {
  let n = BigInt('0x' + Buffer.from(bytes).toString('hex'))
  let out = ''
  while (n > 0n) {
    out = BASE58[Number(n % 58n)] + out
    n /= 58n
  }
  for (const byte of bytes) {
    if (byte !== 0) break
    out = '1' + out
  }
  return out
}

function varint(value: number): Buffer {
  const out: number[] = []
  let v = value
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80)
    v = Math.floor(v / 128)
  }
  out.push(v)
  return Buffer.from(out)
}

/** dag-pb node of a UnixFS file made of one block: PBNode{Data = UnixFS{Type=File, Data=content, filesize}}. */
function unixfsFileNode(content: Uint8Array): Buffer {
  const data = Buffer.from(content)
  const unixfs = Buffer.concat([Buffer.from([0x08, 0x02, 0x12]), varint(data.length), data, Buffer.from([0x18]), varint(data.length)])
  return Buffer.concat([Buffer.from([0x0a]), varint(unixfs.length), unixfs])
}

/** Local CIDs of the content by format. dag-pb formats exist only for non-empty content that fits one block (importers encode an empty file differently). */
export function localCids(content: Uint8Array): Partial<Record<CidFormat, string>> {
  const out: Partial<Record<CidFormat, string>> = { 'raw-v1': rawCid(content) }
  if (content.length > 0 && content.length <= SINGLE_BLOCK_MAX_BYTES) {
    const digest = crypto.createHash('sha256').update(unixfsFileNode(content)).digest()
    out['dag-pb-v0'] = base58(Buffer.concat([Buffer.from([0x12, 0x20]), digest]))
    out['dag-pb-v1'] = 'b' + base32(Buffer.concat([Buffer.from([0x01, 0x70, 0x12, 0x20]), digest]))
  }
  return out
}
