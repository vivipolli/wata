import express, { Request, Response } from 'express'
import { Interface } from 'ethers'
import { PrismaDatabase } from '../services/orm/prismaDatabase'
import { AuthMiddleware } from '../middleware/auth'
import { PERIOD_STATES, type EscrowAgreement, type EscrowPeriod, type PeriodState } from '../services/escrow'
import { createMirrorEscrowReader, MirrorContractReader, resolveMirrorUrl } from '../services/mirrorReader'
import type { ApiResponse } from '../types/index'
import { parseIdParam } from '../utils/params'
import { sendServerError } from '../utils/serverError'
import { ACCESS_DENIED_STATUS, canReadAgreement, viewerOf } from '../middleware/agreementAccess'

/**
 * On-chain state of the periods of an agreement, read from PESEscrowV3 through the Mirror Node
 * (free, no key; never ContractCallQuery, never a transaction). The period ids come from the
 * oracle batches stored for the agreement, so periods without a payment row are covered too.
 * Also returns the pending withdrawal of the producer the contract pays (getAgreement(id).producer:
 * payouts it kept because the push failed) and whether that address is the one stored for the agreement.
 */

// Public getter of the `pendingWithdrawals` mapping; checked against the compiled artifact in the tests
export const PENDING_WITHDRAWALS_ABI = ['function pendingWithdrawals(address) view returns (uint256)']

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const UINT_DECIMAL = /^\d+$/
// Reads per page view stay bounded: the most recent periods only, a few calls at a time
export const MAX_PERIODS = 40
const READ_CONCURRENCY = 4
const BATCH_SCAN = 500
const TTL_MS = 15_000
const CACHE_MAX = 1000

export interface PeriodReader {
  getAgreement(onchainAgreementId: number): Promise<Pick<EscrowAgreement, 'producer'>>
  getPeriod(onchainAgreementId: number, periodId: number): Promise<EscrowPeriod>
  // Times the manager reopened the period (at most 2)
  getReopenings(onchainAgreementId: number, periodId: number): Promise<number>
  // Tinybar amount as a decimal string
  pendingWithdrawal(address: string): Promise<string>
}

/** Mirror Node reader bound to ESCROW_CONTRACT_ADDRESS. Throws if the escrow settings are missing. */
export function createMirrorPeriodReader(env: NodeJS.ProcessEnv = process.env, fetchFn: typeof fetch = fetch): PeriodReader {
  const escrow = createMirrorEscrowReader(env, fetchFn)
  const contract = (env.ESCROW_CONTRACT_ADDRESS as string).toLowerCase()
  const raw = new MirrorContractReader(resolveMirrorUrl(env), fetchFn)
  const iface = new Interface(PENDING_WITHDRAWALS_ABI)
  return {
    getAgreement: (agreementId) => escrow.getAgreement(agreementId),
    getPeriod: (agreementId, periodId) => escrow.getPeriod(agreementId, periodId),
    getReopenings: (agreementId, periodId) => escrow.getReopenings(agreementId, periodId),
    async pendingWithdrawal(address) {
      const result = await raw.query(contract, iface.encodeFunctionData('pendingWithdrawals', [address]))
      const [amount] = iface.decodeFunctionResult('pendingWithdrawals', result)
      return BigInt(amount).toString()
    }
  }
}

class InvalidLedgerData extends Error {}

// A state outside the enum means the contract and this backend disagree: fail, never guess
function checkPeriod(p: EscrowPeriod): EscrowPeriod {
  if (!(PERIOD_STATES as readonly string[]).includes(p?.state as string)) throw new InvalidLedgerData(`unknown period state ${String(p?.state)}`)
  if (!Number.isInteger(p.score) || p.score < 0 || p.score > 100) throw new InvalidLedgerData(`score out of range ${p.score}`)
  return p
}

async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

type StoredBatch = { id: number; period_id: number | null; audit_hash: string; period_start: Date | string | null; period_end?: Date | string | null }

// The batch behind a period: the one whose audit hash the contract holds (several batches can target
// one period after a rejection), else the most recent one (batches come newest first).
function batchOf(batches: StoredBatch[], periodId: number, auditHash: string | null) {
  const own = batches.filter(b => b.period_id === periodId)
  const b = (auditHash ? own.find(x => x.audit_hash.toLowerCase() === auditHash.toLowerCase()) : undefined) ?? own[0]
  if (!b) return null
  const day = (v: Date | string | null | undefined) => {
    const d = v == null ? null : new Date(v)
    return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null
  }
  // The dates a reopened period must be scored over again
  return { id: b.id, periodStart: day(b.period_start), periodEnd: day(b.period_end) }
}

export default function periodRoutes(database: PrismaDatabase, deps: { reader?: PeriodReader } = {}) {
  const router = express.Router()
  const authMiddleware = new AuthMiddleware(database)
  router.use(authMiddleware.authenticate)

  let reader = deps.reader
  // Short cache and shared in-flight reads keep page views well under the Mirror Node rate limits
  const cache = new Map<string, { at: number; value: unknown }>()
  const inFlight = new Map<string, Promise<unknown>>()
  function cached<T>(key: string, read: () => Promise<T>): Promise<T> {
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.value as T)
    const pending = inFlight.get(key)
    if (pending) return pending as Promise<T>
    const p = read().then((value) => {
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string)
      cache.set(key, { at: Date.now(), value })
      return value
    }).finally(() => inFlight.delete(key))
    inFlight.set(key, p)
    return p
  }

  router.get('/agreement/:id', async (req: Request, res: Response) => {
    const fail = (status: number, error: string) => res.status(status).json({ success: false, error } as ApiResponse)
    try {
      const id = parseIdParam(req.params.id)
      if (id === null) {
        return fail(400, 'Invalid agreement ID')
      }
      const agreement = await database.getAgreement(id)
      if (!agreement || !agreement.is_active) {
        return fail(404, 'Agreement not found')
      }
      // The shared read rule (a producer only through a verified address of their own)
      if (!canReadAgreement(viewerOf(req), agreement)) {
        return fail(ACCESS_DENIED_STATUS, 'Access denied')
      }
      // On-chain IDs start at 0, so only null means "not linked"
      if (agreement.blockchain_id == null) {
        return fail(409, 'Agreement is not linked to an on-chain agreement')
      }
      const onchainId = agreement.blockchain_id

      const batches = await database.getBatchesByAgreement(id, BATCH_SCAN) as StoredBatch[]
      const ids = [...new Set(batches.map(b => b.period_id).filter((p): p is number => Number.isSafeInteger(p) && (p as number) >= 0))].sort((a, b) => a - b)
      const selected = ids.slice(-MAX_PERIODS)
      let periods: (EscrowPeriod & { periodId: number; reopenings: number | null })[]
      let producer: string
      let pending: string
      try {
        reader ??= createMirrorPeriodReader()
        const r = reader
        // The contract pays getAgreement(id).producer, so that is the address whose withdrawal counts
        const pendingRead = cached(`a:${onchainId}`, () => r.getAgreement(onchainId)).then(async (a) => {
          const address = String(a?.producer ?? '').toLowerCase()
          if (!EVM_ADDRESS.test(address)) throw new InvalidLedgerData('on-chain producer is not an EVM address')
          return [address, await cached(`w:${address}`, () => r.pendingWithdrawal(address))] as const
        })
        ;[periods, [producer, pending]] = await Promise.all([
          mapLimited(selected, READ_CONCURRENCY, async (periodId) => {
            const p = checkPeriod(await cached(`p:${onchainId}:${periodId}`, () => r.getPeriod(onchainId, periodId)))
            // Only a score below the threshold can be reopened, and a reopened one has been: the others read no count
            const counted = p.state === 'BelowThreshold' || p.state === 'Reopened'
            const reopenings = counted ? await cached(`r:${onchainId}:${periodId}`, () => r.getReopenings(onchainId, periodId)) : null
            return { periodId, ...p, reopenings }
          }),
          pendingRead
        ])
        if (!UINT_DECIMAL.test(pending)) throw new InvalidLedgerData('pending withdrawal is not an unsigned integer')
      } catch (error) {
        return sendServerError(res, error, 'Could not read the on-chain periods', 'periods.ledgerRead', 502)
      }

      res.json({
        success: true,
        data: {
          agreementId: agreement.id,
          onchainId,
          unit: 'tinybar',
          source: 'mirror-node',
          readAt: new Date().toISOString(),
          truncated: ids.length > selected.length,
          periods: periods.map(p => ({
            periodId: p.periodId,
            batch: batchOf(batches, p.periodId, p.state === 'None' ? null : p.auditHash),
            state: p.state as PeriodState,
            // Times the manager reopened the period; null where the state has no such count
            reopenings: p.reopenings,
            // The contract keeps score 0 and no hash until a batch reaches the period
            score: p.state === 'None' ? null : p.score,
            scoreVersion: p.state === 'None' ? null : p.scoreVersion,
            auditHash: p.state === 'None' ? null : p.auditHash,
            approvalDeadline: p.approvalDeadline > 0 ? new Date(p.approvalDeadline * 1000).toISOString() : null,
            // HYBRID period past its deadline with no decision: nobody can approve it any more; it waits for
            // expire() (moves it to InReview) and then a re-score or closeNoPay. Decided here, from the chain.
            expired: p.state === 'PendingApproval' && p.approvalDeadline > 0 && Date.now() / 1000 > p.approvalDeadline
          })),
          // Payouts the contract kept for the on-chain producer, across all of its agreements
          pendingWithdrawal: {
            address: producer,
            amount: pending,
            matchesRegistered: producer === agreement.producer_address.toLowerCase()
          }
        }
      } as ApiResponse)
    } catch (error) {
      return sendServerError(res, error, 'Failed to fetch the periods', 'periods.byAgreement')
    }
  })

  return router
}
