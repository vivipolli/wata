import { EscrowService, type EscrowLedger } from './escrow'

/**
 * Read-only access to the escrow contract through the Mirror Node REST API
 * (POST /api/v1/contracts/call). The Mirror Node runs these calls at no cost and needs no
 * key, unlike ContractCallQuery, which charges a query fee to the operator account.
 */

export type MirrorErrorCode = 'RATE_LIMITED' | 'UNAVAILABLE' | 'TIMEOUT' | 'BAD_RESPONSE' | 'REVERTED'

export class MirrorReadError extends Error {
  // For REVERTED: the revert data returned by the contract (custom error selector and arguments)
  constructor(public readonly code: MirrorErrorCode, message: string, public readonly revertData?: string) {
    super(message)
    this.name = 'MirrorReadError'
  }
}

const NETWORK_MIRRORS: Record<string, string> = {
  testnet: 'https://testnet.mirrornode.hedera.com',
  mainnet: 'https://mainnet.mirrornode.hedera.com'
}
const LOOPBACK_HTTP = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/
const HEX = /^0x[0-9a-fA-F]*$/
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const TIMEOUT_MS = 10_000

/** Mirror base URL: MIRROR_NODE_URL (https, or http on loopback) or the one for HEDERA_NETWORK. */
export function resolveMirrorUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.MIRROR_NODE_URL?.trim().replace(/\/+$/, '')
  // The local network has no public Mirror Node: its address must be given, and only on loopback
  if (env.HEDERA_NETWORK === 'local' && (!explicit || !LOOPBACK_HTTP.test(explicit))) {
    throw new Error('MIRROR_NODE_URL must be the loopback address of the local Mirror Node')
  }
  if (explicit) {
    if (!explicit.startsWith('https://') && !LOOPBACK_HTTP.test(explicit)) {
      throw new Error('MIRROR_NODE_URL must use https (plain http only on loopback)')
    }
    return explicit
  }
  const network = env.HEDERA_NETWORK ?? ''
  const url = NETWORK_MIRRORS[network]
  if (!url) {
    throw new Error('HEDERA_NETWORK must be testnet or mainnet to read the Mirror Node')
  }
  return url
}

type Fetch = typeof fetch

/** EscrowLedger.query implemented with the Mirror Node contract call endpoint. */
export class MirrorContractReader {
  constructor(private readonly baseUrl: string, private readonly fetchFn: Fetch = fetch, private readonly timeoutMs = TIMEOUT_MS) {}

  // opts.from/gas simulate a write as its signer (free); without them it is a plain read
  async query(contractAddress: string, callData: string, opts: { from?: string; gas?: number } = {}): Promise<string> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    let response: Response
    try {
      response = await this.fetchFn(`${this.baseUrl}/api/v1/contracts/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: contractAddress, data: callData, block: 'latest', ...(opts.from ? { from: opts.from } : {}), ...(opts.gas ? { gas: opts.gas } : {}) }),
        signal: controller.signal
      })
    } catch (error) {
      if (controller.signal.aborted) throw new MirrorReadError('TIMEOUT', 'Mirror Node did not answer in time')
      throw new MirrorReadError('UNAVAILABLE', 'Mirror Node could not be reached')
    } finally {
      clearTimeout(timer)
    }
    if (response.status === 429) throw new MirrorReadError('RATE_LIMITED', 'Mirror Node rate limit reached')
    if (response.status === 400) {
      // A contract revert comes back as 400 CONTRACT_REVERT_EXECUTED with the revert data
      const first = await response.json().then((b: any) => b?._status?.messages?.[0], () => undefined)
      if (first?.message === 'CONTRACT_REVERT_EXECUTED') {
        const data = typeof first.data === 'string' && HEX.test(first.data) ? first.data : undefined
        throw new MirrorReadError('REVERTED', 'Contract call reverted', data)
      }
      throw new MirrorReadError('BAD_RESPONSE', 'Mirror Node rejected the call')
    }
    if (!response.ok) throw new MirrorReadError('UNAVAILABLE', `Mirror Node answered ${response.status}`)
    let body: unknown
    try {
      body = await response.json()
    } catch {
      throw new MirrorReadError('BAD_RESPONSE', 'Mirror Node answered with invalid JSON')
    }
    const result = (body as { result?: unknown })?.result
    if (typeof result !== 'string' || !HEX.test(result)) {
      throw new MirrorReadError('BAD_RESPONSE', 'Mirror Node answered without a hex result')
    }
    return result
  }
}

/** Ledger that can only read: any attempt to send a transaction fails before reaching the network. */
export function readOnlyLedger(reader: Pick<MirrorContractReader, 'query'>): EscrowLedger {
  const refuse = async (): Promise<never> => {
    throw new Error('This escrow client is read-only')
  }
  return {
    query: (contractAddress, callData, opts) => reader.query(contractAddress, callData, opts),
    execute: refuse,
    lookup: refuse
  }
}

/** Read-only EscrowService bound to ESCROW_CONTRACT_ADDRESS, reading through the Mirror Node. */
export function createMirrorEscrowReader(env: NodeJS.ProcessEnv = process.env, fetchFn: Fetch = fetch): EscrowService {
  const address = env.ESCROW_CONTRACT_ADDRESS
  if (!address || !EVM_ADDRESS.test(address)) {
    throw new Error('ESCROW_CONTRACT_ADDRESS must be set to the 0x-prefixed EVM address of PESEscrowV3')
  }
  return new EscrowService(readOnlyLedger(new MirrorContractReader(resolveMirrorUrl(env), fetchFn)), address)
}
