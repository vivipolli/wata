import { MirrorReadError, resolveMirrorUrl } from './mirrorReader'
import { resolveChainId } from '../utils/hederaNetwork'
import { GATE_IFACE } from '../lib/coorreDecision'
import { logError } from '../utils/serverError'

/**
 * Read access to the CoorRe mandate gate through the Mirror Node: mandate terms, delegate kind,
 * scope, a free simulation of decide as a given delegate, and the recorded result of a decide
 * transaction. Nothing here signs or spends: the decision is signed in the delegate's wallet.
 */

const HEX = /^0x[0-9a-fA-F]*$/
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const TX_HASH = /^0x[0-9a-fA-F]{64}$/
const TIMEOUT_MS = 10_000
type Fetch = typeof fetch

export interface MandateView {
  validFrom: number
  validUntil: number
  quorum: number
  allAgreements: boolean
  allowApprove: boolean
  allowReject: boolean
  allowReview: boolean
  issuer: string
  registered: boolean
  revoked: boolean
}

export interface AnchoredDecision {
  mandateId: string
  agreementId: string
  periodId: string
  auditHash: string
  verdict: number
  delegate: string
  evidenceHash: string
  executedOnEscrow: boolean
}

export interface ReopenedPeriod {
  mandateId: string
  agreementId: string
  periodId: string
  auditHash: string
  reasonHash: string
  delegate: string
  evidenceHash: string
  executedOnEscrow: boolean
}

export type ReopenLookup =
  | { status: 'not_found' }
  | { status: 'failed'; result: string }
  | { status: 'reopened'; reopening: ReopenedPeriod }
  | { status: 'no_decision'; result: string }

export type DecisionLookup =
  | { status: 'not_found' }
  | { status: 'failed'; result: string }
  | { status: 'anchored'; decision: AnchoredDecision }
  | { status: 'no_decision'; result: string }

export class CoorReGateClient {
  readonly address: string

  constructor(private readonly baseUrl: string, gateAddress: string, private readonly fetchFn: Fetch = fetch, private readonly timeoutMs = TIMEOUT_MS) {
    if (!EVM_ADDRESS.test(gateAddress)) throw new Error('COORRE_GATE_ADDRESS must be a 0x EVM address')
    this.address = gateAddress.toLowerCase()
  }

  private async request(path: string, init?: RequestInit): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      return await this.fetchFn(`${this.baseUrl}${path}`, { ...init, signal: controller.signal })
    } catch (error) {
      if (controller.signal.aborted) throw new MirrorReadError('TIMEOUT', `Mirror Node did not answer within ${this.timeoutMs} ms`)
      throw new MirrorReadError('UNAVAILABLE', `Mirror Node request failed: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  /** eth_call on the gate through the Mirror Node, optionally as `from`. Reverts become MirrorReadError('REVERTED'). */
  async call(data: string, from?: string): Promise<string> {
    if (from !== undefined && !EVM_ADDRESS.test(from)) throw new Error('from must be a 0x EVM address')
    const response = await this.request('/api/v1/contracts/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: this.address, data, block: 'latest', estimate: false, ...(from ? { from } : {}) })
    })
    if (response.status === 429) throw new MirrorReadError('RATE_LIMITED', 'Mirror Node rate limit reached')
    const body: any = await response.json().catch(error => { logError('coorreGate.mirrorBody', error); return null })
    if (response.status === 400) {
      const message = body?._status?.messages?.[0]
      if (message?.message === 'CONTRACT_REVERT_EXECUTED') {
        throw new MirrorReadError('REVERTED', 'The gate reverted the call', typeof message.data === 'string' ? message.data : undefined)
      }
    }
    if (!response.ok) throw new MirrorReadError('UNAVAILABLE', `Mirror Node answered HTTP ${response.status}`)
    const result = body?.result
    if (typeof result !== 'string' || !HEX.test(result)) throw new MirrorReadError('BAD_RESPONSE', 'Mirror Node returned no hex result')
    return result
  }

  private async read(fn: string, args: unknown[]) {
    const result = await this.call(GATE_IFACE.encodeFunctionData(fn, args))
    return GATE_IFACE.decodeFunctionResult(fn, result)
  }

  async escrow(): Promise<string> {
    return String((await this.read('escrow', []))[0]).toLowerCase()
  }

  async getMandate(mandateId: string): Promise<MandateView> {
    const [m] = await this.read('getMandate', [mandateId])
    return {
      validFrom: Number(m.terms.validFrom), validUntil: Number(m.terms.validUntil), quorum: Number(m.terms.quorum),
      allAgreements: m.terms.allAgreements, allowApprove: m.terms.allowApprove, allowReject: m.terms.allowReject,
      allowReview: m.terms.allowReview, issuer: String(m.issuer).toLowerCase(), registered: m.registered, revoked: m.revoked
    }
  }

  async delegateKind(mandateId: string, delegate: string): Promise<number> {
    return Number((await this.read('delegateKind', [mandateId, delegate]))[0])
  }

  async agreementInScope(mandateId: string, onchainAgreementId: number): Promise<boolean> {
    return Boolean((await this.read('agreementInScope', [mandateId, onchainAgreementId]))[0])
  }

  /** Free simulation of the exact decide call as the delegate. Throws MirrorReadError('REVERTED') if it would revert. */
  async simulateDecide(data: string, delegate: string): Promise<void> {
    await this.call(data, delegate)
  }

  /** Outcome of a decide transaction as recorded by the Mirror Node, by its EVM transaction hash. */
  async lookupDecision(transactionHash: string): Promise<DecisionLookup> {
    const found = await this.lookupEvent(transactionHash, 'DecisionAnchored')
    if (found.status !== 'event') return found
    const e = found.args
    return {
      status: 'anchored',
      decision: {
        mandateId: String(e.mandateId).slice(2).toLowerCase(),
        agreementId: e.agreementId.toString(),
        periodId: e.periodId.toString(),
        auditHash: String(e.auditHash).slice(2).toLowerCase(),
        verdict: Number(e.verdict),
        delegate: String(e.delegate).toLowerCase(),
        evidenceHash: String(e.evidenceHash).slice(2).toLowerCase(),
        executedOnEscrow: Boolean(e.executedOnEscrow)
      }
    }
  }

  /** Outcome of a gate.reopen transaction: the ReopenDecided event this gate emitted, by the EVM transaction hash. */
  async lookupReopen(transactionHash: string): Promise<ReopenLookup> {
    const found = await this.lookupEvent(transactionHash, 'ReopenDecided')
    if (found.status !== 'event') return found
    const e = found.args
    return {
      status: 'reopened',
      reopening: {
        mandateId: String(e.mandateId).slice(2).toLowerCase(),
        agreementId: e.agreementId.toString(),
        periodId: e.periodId.toString(),
        auditHash: String(e.auditHash).slice(2).toLowerCase(),
        reasonHash: String(e.reasonHash).slice(2).toLowerCase(),
        delegate: String(e.delegate).toLowerCase(),
        evidenceHash: String(e.evidenceHash).slice(2).toLowerCase(),
        executedOnEscrow: Boolean(e.executedOnEscrow)
      }
    }
  }

  private async lookupEvent(transactionHash: string, eventName: 'DecisionAnchored' | 'ReopenDecided') {
    if (!TX_HASH.test(transactionHash)) throw new Error('transactionHash must be a 0x 32-byte hash')
    const response = await this.request(`/api/v1/contracts/results/${transactionHash}`)
    if (response.status === 404) return { status: 'not_found' as const }
    if (response.status === 429) throw new MirrorReadError('RATE_LIMITED', 'Mirror Node rate limit reached')
    if (!response.ok) throw new MirrorReadError('UNAVAILABLE', `Mirror Node answered HTTP ${response.status}`)
    const body: any = await response.json().catch(error => { logError('coorreGate.mirrorBody', error); return null })
    if (!body || typeof body.result !== 'string') throw new MirrorReadError('BAD_RESPONSE', 'Mirror Node returned no contract result')
    if (body.result !== 'SUCCESS') return { status: 'failed' as const, result: body.result as string }
    for (const log of Array.isArray(body.logs) ? body.logs : []) {
      // Only events emitted by this gate count; a log from any other contract is ignored.
      if (String(log?.address).toLowerCase() !== this.address) continue
      let parsed
      try {
        parsed = GATE_IFACE.parseLog({ topics: log.topics, data: log.data })
      } catch {
        continue
      }
      if (parsed?.name === eventName) return { status: 'event' as const, args: parsed.args }
    }
    return { status: 'no_decision' as const, result: body.result as string }
  }
}

export interface GateConfig {
  client: CoorReGateClient
  mandateId: string
  chainId: number
}

/** Gate client from COORRE_GATE_ADDRESS, COORRE_MANDATE_ID and HEDERA_NETWORK / MIRROR_NODE_URL. */
export function createGateConfig(env: NodeJS.ProcessEnv = process.env, fetchFn: Fetch = fetch): GateConfig {
  const mandateId = (env.COORRE_MANDATE_ID ?? '').trim()
  if (!/^0x[0-9a-fA-F]{64}$/.test(mandateId)) throw new Error('COORRE_MANDATE_ID must be a 0x 32-byte hex id')
  const chainId = resolveChainId(env)
  return { client: new CoorReGateClient(resolveMirrorUrl(env), (env.COORRE_GATE_ADDRESS ?? '').trim(), fetchFn), mandateId: mandateId.toLowerCase(), chainId }
}
