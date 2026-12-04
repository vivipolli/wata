/**
 * Free reads of tokens, accounts, NFTs, schedules and transactions from the Mirror Node REST API (no key, no fee),
 * for the certificate delivery and the signature counter. Shapes follow the official OpenAPI of the Mirror Node
 * (GET /api/v1/docs/openapi.yml, read on 2026-11-03). Any answer outside that shape is an error, never a guess.
 */
import { TokenId } from '@hashgraph/sdk'
import { scheduleExpiry, type MirrorSchedule } from './hedera'

const ENTITY_ID = /^\d+\.\d+\.\d+$/
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const SDK_TRANSACTION_ID = /^(\d+\.\d+\.\d+)@(\d+)\.(\d{1,9})$/
const TIMEOUT_MS = 10_000
// Pages of token relationships read to count used automatic associations (100 per page)
const MAX_RELATIONSHIP_PAGES = 20

export class MirrorTokenError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MirrorTokenError'
  }
}

// ------------------------------------------------------------------------------------------------ keys

/** A Hedera Key as protobuf (HAPI basic_types.proto): only the shapes a supply key can take here. */
export type DecodedKey =
  | { type: 'ED25519' | 'ECDSA_SECP256K1'; bytes: Buffer }
  | { type: 'threshold'; threshold: number; keys: DecodedKey[] }
  | { type: 'list'; keys: DecodedKey[] }
  | { type: 'other'; field: number }

function readVarint(buf: Buffer, at: number): [number, number] {
  let value = 0
  let shift = 0
  for (let i = at; i < buf.length && shift < 35; i++) {
    value += (buf[i] & 0x7f) * 2 ** shift
    if ((buf[i] & 0x80) === 0) return [value, i + 1]
    shift += 7
  }
  throw new MirrorTokenError('Malformed protobuf varint in a key')
}

/** Fields of one protobuf message: [field number, wire type, value (bytes for length-delimited, number for varint)]. */
function fields(buf: Buffer): Array<[number, number, Buffer | number]> {
  const out: Array<[number, number, Buffer | number]> = []
  let at = 0
  while (at < buf.length) {
    const [tag, next] = readVarint(buf, at)
    const field = Math.floor(tag / 8)
    const wire = tag % 8
    if (wire === 0) {
      const [v, after] = readVarint(buf, next)
      out.push([field, wire, v]); at = after
    } else if (wire === 2) {
      const [len, start] = readVarint(buf, next)
      if (start + len > buf.length) throw new MirrorTokenError('Truncated protobuf field in a key')
      out.push([field, wire, buf.subarray(start, start + len)]); at = start + len
    } else {
      throw new MirrorTokenError(`Unsupported protobuf wire type ${wire} in a key`)
    }
  }
  return out
}

const keyList = (buf: Buffer): DecodedKey[] => fields(buf).filter(([f, w]) => f === 1 && w === 2).map(([, , v]) => decodeKey(v as Buffer))

/** Key { ed25519 = 2; thresholdKey = 5; keyList = 6; ECDSA_secp256k1 = 7 } (HAPI basic_types.proto). */
export function decodeKey(buf: Buffer): DecodedKey {
  const all = fields(buf)
  if (all.length !== 1 || all[0][1] !== 2) throw new MirrorTokenError('A key must hold exactly one key field')
  const [field, , value] = all[0] as [number, number, Buffer]
  if (field === 2) return { type: 'ED25519', bytes: Buffer.from(value) }
  if (field === 7) return { type: 'ECDSA_SECP256K1', bytes: Buffer.from(value) }
  if (field === 6) return { type: 'list', keys: keyList(value) }
  if (field === 5) {
    // ThresholdKey { threshold = 1; keys = 2 (KeyList) }
    const inner = fields(value)
    const threshold = inner.find(([f, w]) => f === 1 && w === 0)?.[2]
    const list = inner.find(([f, w]) => f === 2 && w === 2)?.[2]
    return { type: 'threshold', threshold: Number(threshold ?? 0), keys: list ? keyList(list as Buffer) : [] }
  }
  return { type: 'other', field }
}

/** Signers and how many must sign, for a single key, a key list (all) or a threshold of simple keys. */
export function signingRule(key: DecodedKey): { required: number; keys: Buffer[] } {
  const simple = (k: DecodedKey): Buffer => {
    if (k.type === 'ED25519' || k.type === 'ECDSA_SECP256K1') return k.bytes
    throw new MirrorTokenError('Nested or contract keys are not supported by the signature counter')
  }
  if (key.type === 'ED25519' || key.type === 'ECDSA_SECP256K1') return { required: 1, keys: [key.bytes] }
  if (key.type === 'list') return { required: key.keys.length, keys: key.keys.map(simple) }
  if (key.type === 'threshold') {
    if (key.threshold < 1 || key.threshold > key.keys.length) throw new MirrorTokenError('Threshold key with an impossible threshold')
    return { required: key.threshold, keys: key.keys.map(simple) }
  }
  throw new MirrorTokenError('Unsupported supply key')
}

/** How many of the signing keys have signed, from the Mirror Node signature prefixes (each key counts once). */
export function countSigned(rule: { keys: Buffer[] }, signatures: Array<{ public_key_prefix?: string }>): number {
  const prefixes = signatures.map(s => Buffer.from(String(s.public_key_prefix ?? ''), 'base64')).filter(p => p.length > 0)
  return rule.keys.filter(k => prefixes.some(p => p.length <= k.length && k.subarray(0, p.length).equals(p))).length
}

// ------------------------------------------------------------------------------------------------ reader

export interface MirrorAccount { accountId: string; maxAutoAssociations: number | null }
export type TransactionOutcome = { status: 'not_found' } | { status: 'failed'; result: string } | { status: 'success'; transactionHash: string | null }

/** 0.0.1001@1700000000.42 -> 0.0.1001-1700000000-000000042 (Mirror Node format) */
export function toMirrorTransactionId(transactionId: string): string {
  const m = SDK_TRANSACTION_ID.exec(transactionId)
  if (!m) throw new MirrorTokenError(`Malformed transaction id: ${transactionId}`)
  return `${m[1]}-${m[2]}-${m[3].padStart(9, '0')}`
}

/** Unix seconds of the transaction's valid start (the part after @). */
export function validStartOf(transactionId: string): number {
  const m = SDK_TRANSACTION_ID.exec(transactionId)
  if (!m) throw new MirrorTokenError(`Malformed transaction id: ${transactionId}`)
  return Number(m[2])
}

/** EVM address of a token (long-zero form of its entity number), where HIP-719 associate() is called. */
export const tokenEvmAddress = (tokenId: string) => '0x' + TokenId.fromString(tokenId).toSolidityAddress().toLowerCase()

export class MirrorTokenReader {
  constructor(private readonly baseUrl: string, private readonly fetchFn: typeof fetch = fetch, private readonly timeoutMs = TIMEOUT_MS) {}

  // null on 404; throws on any other non-OK answer
  private async get(path: string): Promise<any | null> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    let response: Response
    try {
      response = await this.fetchFn(`${this.baseUrl}${path}`, { signal: controller.signal })
    } catch (error) {
      throw new MirrorTokenError(controller.signal.aborted ? `Mirror Node did not answer in time for ${path}` : `Mirror Node could not be reached for ${path}`)
    } finally {
      clearTimeout(timer)
    }
    if (response.status === 404) return null
    if (!response.ok) throw new MirrorTokenError(`Mirror Node answered ${response.status} for ${path}`)
    return response.json()
  }

  private static entity(id: string, label: string) {
    if (!ENTITY_ID.test(id)) throw new MirrorTokenError(`Malformed ${label}: ${id}`)
  }

  async getToken(tokenId: string): Promise<{ treasuryAccountId: string; supplyKey: DecodedKey | null }> {
    MirrorTokenReader.entity(tokenId, 'token id')
    const token = await this.get(`/api/v1/tokens/${tokenId}`)
    if (!token || !ENTITY_ID.test(String(token.treasury_account_id))) throw new MirrorTokenError(`Token ${tokenId} not found on the Mirror Node`)
    let supplyKey: DecodedKey | null = null
    const raw = token.supply_key
    if (raw) {
      const bytes = Buffer.from(String(raw.key ?? ''), 'hex')
      if (raw._type === 'ProtobufEncoded') supplyKey = decodeKey(bytes)
      else if (raw._type === 'ED25519' || raw._type === 'ECDSA_SECP256K1') supplyKey = { type: raw._type, bytes }
      else throw new MirrorTokenError(`Unknown supply key type ${String(raw._type)}`)
    }
    return { treasuryAccountId: token.treasury_account_id, supplyKey }
  }

  /** The Hedera account behind an EVM address, or null when no account has it yet. */
  async getAccount(evmAddress: string): Promise<MirrorAccount | null> {
    if (!EVM_ADDRESS.test(evmAddress)) throw new MirrorTokenError(`Malformed EVM address: ${evmAddress}`)
    const account = await this.get(`/api/v1/accounts/${evmAddress.toLowerCase()}`)
    if (!account) return null
    if (!ENTITY_ID.test(String(account.account))) throw new MirrorTokenError('Mirror Node account without an id')
    const max = account.max_automatic_token_associations
    return { accountId: account.account, maxAutoAssociations: typeof max === 'number' ? max : null }
  }

  async isAssociated(accountId: string, tokenId: string): Promise<boolean> {
    MirrorTokenReader.entity(accountId, 'account id'); MirrorTokenReader.entity(tokenId, 'token id')
    const body = await this.get(`/api/v1/accounts/${accountId}/tokens?token.id=${tokenId}`)
    return Array.isArray(body?.tokens) && body.tokens.some((t: any) => t?.token_id === tokenId)
  }

  /** Token relationships created by automatic association (they use the account's free slots). */
  async autoAssociationsUsed(accountId: string): Promise<number> {
    MirrorTokenReader.entity(accountId, 'account id')
    let path: string | null = `/api/v1/accounts/${accountId}/tokens?limit=100`
    let used = 0
    for (let page = 0; path; page++) {
      if (page >= MAX_RELATIONSHIP_PAGES) throw new MirrorTokenError(`Account ${accountId} has more token relationships than the counter reads`)
      const body: any = await this.get(path)
      if (!body || !Array.isArray(body.tokens)) throw new MirrorTokenError(`Token relationships of ${accountId} not readable`)
      used += body.tokens.filter((t: any) => t?.automatic_association === true).length
      const next = body.links?.next
      path = typeof next === 'string' && next.startsWith('/api/v1/accounts/') ? next : null
    }
    return used
  }

  /** Current owner of an NFT serial, or null when the serial does not exist or was burned. */
  async getNftOwner(tokenId: string, serialNumber: number): Promise<string | null> {
    MirrorTokenReader.entity(tokenId, 'token id')
    if (!Number.isSafeInteger(serialNumber) || serialNumber < 1) throw new MirrorTokenError(`Malformed serial number: ${serialNumber}`)
    const nft = await this.get(`/api/v1/tokens/${tokenId}/nfts/${serialNumber}`)
    if (!nft || nft.deleted === true) return null
    return ENTITY_ID.test(String(nft.account_id)) ? nft.account_id : null
  }

  async getSchedule(scheduleId: string): Promise<MirrorSchedule & { expiresAt: number }> {
    MirrorTokenReader.entity(scheduleId, 'schedule id')
    const schedule = await this.get(`/api/v1/schedules/${scheduleId}`)
    if (!schedule) throw new MirrorTokenError(`Schedule ${scheduleId} not found on the Mirror Node`)
    return { ...schedule, expiresAt: scheduleExpiry(schedule) }
  }

  /** Outcome of a top-level transaction by its id: not on the Mirror Node yet, failed, or succeeded. */
  async transactionOutcome(transactionId: string): Promise<TransactionOutcome> {
    const body = await this.get(`/api/v1/transactions/${toMirrorTransactionId(transactionId)}`)
    if (!body) return { status: 'not_found' }
    const tx = (body.transactions ?? []).find((t: any) => t.parent_consensus_timestamp == null && (t.nonce ?? 0) === 0)
    if (!tx) return { status: 'not_found' }
    if (tx.result !== 'SUCCESS') return { status: 'failed', result: String(tx.result) }
    const hash = Buffer.from(String(tx.transaction_hash ?? ''), 'base64')
    return { status: 'success', transactionHash: hash.length > 0 ? '0x' + hash.toString('hex') : null }
  }
}
