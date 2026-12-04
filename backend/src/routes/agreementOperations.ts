/**
 * Operations on a linked agreement that had no screen (MANAGER only):
 *
 * - POST /:id/periods/:periodId/expire: moves a HYBRID period whose approval deadline passed without a decision
 *   to InReview. Anyone may call expire() on-chain; the server's account sends it (it pays) after free reads
 *   and the free simulation. The transaction id is recorded before sending; a call after a lost outcome reads
 *   that transaction and the period on the ledger before anything is sent again.
 * - POST /:id/admin-call: closeNoPay, refund, setFunder and deactivateAgreement are admin-only on the escrow
 *   (the 2-of-3 admin account signs them). The server never sends them: it checks the request against the
 *   chain with free reads, simulates the call as the admin and answers the exact call to sign.
 *   setFunder does not touch the database: once the admin's transaction is on-chain, POST /:id/sync-funder
 *   copies the funder from the chain (the chain is the proof, as when linking).
 * - POST /:id/sync-funder: copies the on-chain funder into the agreement record.
 */
import express, { Request, Response } from 'express'
import { AuthMiddleware } from '../middleware/auth'
import type { PrismaDatabase } from '../services/orm/prismaDatabase'
import type { HederaService } from '../services/hedera'
import { EscrowError, type AdminCall, type EscrowService } from '../services/escrow'
import { createMirrorEscrowReader } from '../services/mirrorReader'
import { parseIdParam } from '../utils/params'
import { logServerError, sendServerError } from '../utils/serverError'
import type { ApiResponse } from '../types/index'

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const TINYBAR = /^[1-9]\d{0,30}$/
const SDK_TRANSACTION_ID = /^\d+\.\d+\.\d+@(\d+)\.\d{1,9}$/
export const ADMIN_FUNCTIONS = ['closeNoPay', 'refund', 'setFunder', 'deactivateAgreement'] as const
// Oracle log action under the period's batch: the expire transaction id, recorded before sending
export const EXPIRE_PREPARED = 'period_expire_prepared'
// A transaction can reach consensus only inside its valid window (SDK default 120 s); past this margin, one
// not on the Mirror Node never executed (same rule as the score submission and the NFT delivery)
export const EXPIRE_SETTLE_SECONDS = 180

export type ReadPort = Pick<EscrowService, 'getAgreement' | 'getPeriod' | 'freeBalance' | 'getAdmin' | 'simulateAs' | 'encodeAdminCall' | 'contractAddress'>
export type WritePort = Pick<EscrowService, 'expire' | 'transactionOutcome'>

interface OperationsDatabase {
  getUserById(id: number): Promise<any>
  getAgreement(id: number): Promise<any>
  getBatch(id: number): Promise<any>
  createOracleLog(data: { batchId: number; action: string; details?: string; transactionHash?: string }): Promise<number>
  getOracleLogForBatchAction(batchId: number, action: string): Promise<{ details: string | null } | null>
  updateAgreementFunder(id: number, funderAddress: string): Promise<void>
}

export default function agreementOperationRoutes(
  hederaService: Pick<HederaService, 'getEscrowService'>,
  database: OperationsDatabase,
  deps: { reader?: ReadPort; writer?: WritePort; now?: () => number } = {}
) {
  const router = express.Router()
  const authMiddleware = new AuthMiddleware(database as unknown as PrismaDatabase)
  const requireManager = authMiddleware.requireRole('MANAGER')
  const now = deps.now ?? Date.now
  let reader = deps.reader
  const read = () => (reader ??= createMirrorEscrowReader())
  const write = () => deps.writer ?? hederaService.getEscrowService()

  const fail = (res: Response, status: number, error: string, code: string, extra?: Record<string, unknown>) =>
    res.status(status).json({ success: false, error, data: { code, ...(extra ?? {}) } } as ApiResponse)

  // The linked agreement of :id, or an answer already sent
  async function linked(req: Request, res: Response) {
    const id = parseIdParam(req.params.id)
    if (id === null) { fail(res, 400, 'Invalid agreement ID', 'INVALID_INPUT', { field: 'id' }); return null }
    const agreement = await database.getAgreement(id)
    if (!agreement) { fail(res, 404, 'Agreement not found', 'NOT_FOUND'); return null }
    // On-chain IDs start at 0, so only null means "not linked"
    if (agreement.blockchain_id == null) { fail(res, 409, 'The agreement is not linked on-chain', 'NOT_LINKED'); return null }
    return agreement as { id: number; blockchain_id: number; producer_address: string; investor_address: string | null }
  }

  router.post('/:id/periods/:periodId/expire', authMiddleware.authenticate, requireManager, async (req: Request, res: Response) => {
    try {
      const agreement = await linked(req, res)
      if (!agreement) return
      const periodId = parseIdParam(req.params.periodId)
      if (periodId === null) return fail(res, 400, 'Invalid period ID', 'INVALID_INPUT', { field: 'periodId' })
      // The period is the scored batch of this agreement (periodId = batch id)
      const batch = await database.getBatch(periodId)
      if (!batch || batch.agreement_id !== agreement.id) return fail(res, 404, 'Period not found for this agreement', 'NOT_FOUND', { field: 'periodId' })

      // An earlier expire whose outcome was lost: read it before anything else, never resend blindly
      const prepared = await database.getOracleLogForBatchAction(periodId, EXPIRE_PREPARED)
      const earlierId = prepared?.details ? (JSON.parse(prepared.details) as { transactionId?: unknown }).transactionId : undefined
      if (typeof earlierId === 'string') {
        const earlier = await write().transactionOutcome(earlierId)
        if (earlier.status === 'success') {
          return res.json({ success: true, data: { outcome: 'already', state: 'InReview', transactionId: earlierId, transactionHash: earlier.transactionHash } } as ApiResponse)
        }
        const validStart = Number(SDK_TRANSACTION_ID.exec(earlierId)?.[1] ?? NaN)
        if (earlier.status === 'not_found' && (!Number.isFinite(validStart) || now() / 1000 < validStart + EXPIRE_SETTLE_SECONDS)) {
          return res.status(202).json({ success: true, data: { outcome: 'unknown', transactionId: earlierId } } as ApiResponse)
        }
      }

      const period = await read().getPeriod(agreement.blockchain_id, periodId)
      if (period.state === 'InReview') return res.json({ success: true, data: { outcome: 'already', state: 'InReview' } } as ApiResponse)
      if (period.state !== 'PendingApproval') return fail(res, 409, `Period ${periodId} is ${period.state}, not waiting for approval`, 'NOT_PENDING', { state: period.state })
      if (now() / 1000 <= period.approvalDeadline) {
        return fail(res, 409, 'The approval deadline has not passed yet', 'DEADLINE_NOT_REACHED', { approvalDeadline: period.approvalDeadline })
      }

      let transactionId: string | null = null
      try {
        const result = await write().expire(agreement.blockchain_id, periodId, async id => {
          await database.createOracleLog({ batchId: periodId, action: EXPIRE_PREPARED, details: JSON.stringify({ transactionId: id }) })
          transactionId = id
        })
        return res.json({ success: true, data: { outcome: 'expired', state: 'InReview', transactionId: result.transactionId, transactionHash: result.transactionHash } } as ApiResponse)
      } catch (error) {
        if (error instanceof EscrowError && error.code === 'WOULD_REVERT') {
          return sendServerError(res, error, 'The free simulation says the call would revert; nothing was sent', 'agreements.expire', 409, { code: 'WOULD_REVERT' })
        }
        if (error instanceof EscrowError && error.code === 'PREFLIGHT_UNAVAILABLE') {
          return sendServerError(res, error, 'The ledger could not be read; nothing was sent', 'agreements.expire', 502, { code: 'LEDGER_UNAVAILABLE' })
        }
        if (error instanceof EscrowError && error.code === 'TX_FAILED') {
          return sendServerError(res, error, 'The ledger refused the transaction', 'agreements.expire', 409, { code: 'TX_FAILED' })
        }
        // Sent, or maybe sent, without a final answer: unknown, reconciled by the next call
        if (transactionId) {
          const requestId = logServerError(res, 'agreements.expire', error)
          return res.status(202).json({ success: true, data: { outcome: 'unknown', transactionId }, message: 'Expire sent; outcome pending, call again to reconcile from the ledger', requestId })
        }
        throw error
      }
    } catch (error) {
      sendServerError(res, error, 'Failed to expire the period', 'agreements.expire', 502, { code: 'LEDGER_UNAVAILABLE' })
    }
  })

  router.post('/:id/admin-call', authMiddleware.authenticate, requireManager, async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>
      const fn = body.function
      if (typeof fn !== 'string' || !(ADMIN_FUNCTIONS as readonly string[]).includes(fn)) {
        return fail(res, 400, `function must be one of ${ADMIN_FUNCTIONS.join(', ')}`, 'INVALID_INPUT', { field: 'function' })
      }
      // Field checks before any read, so a malformed request costs nothing
      if (fn === 'closeNoPay' && !(Number.isSafeInteger(body.periodId) && (body.periodId as number) >= 0)) {
        return fail(res, 400, 'periodId must be a non-negative integer', 'INVALID_INPUT', { field: 'periodId' })
      }
      if (fn === 'refund' && !(typeof body.amount === 'string' && TINYBAR.test(body.amount))) {
        return fail(res, 400, 'amount must be a positive integer in tinybar, as a string', 'INVALID_INPUT', { field: 'amount' })
      }
      if (fn === 'setFunder' && !(typeof body.newFunder === 'string' && EVM_ADDRESS.test(body.newFunder))) {
        return fail(res, 400, 'newFunder must be a 0x EVM address', 'INVALID_INPUT', { field: 'newFunder' })
      }
      const agreement = await linked(req, res)
      if (!agreement) return
      const onchainId = agreement.blockchain_id
      const escrow = read()
      const onchain = await escrow.getAgreement(onchainId)
      const checks: Record<string, unknown> = { active: onchain.active }
      let call: AdminCall

      if (fn === 'closeNoPay') {
        const periodId = body.periodId as number
        const period = await escrow.getPeriod(onchainId, periodId)
        const expired = period.state === 'PendingApproval' && now() / 1000 > period.approvalDeadline
        Object.assign(checks, { state: period.state, approvalDeadline: period.approvalDeadline, expired })
        if (period.state !== 'Rejected' && period.state !== 'InReview') {
          // A period past its deadline must be expired first (InReview), then closed
          return fail(res, 409, `Only a rejected or in-review period can be closed without payment (period is ${period.state})`, 'INVALID_STATE', { state: period.state, expired })
        }
        call = { function: 'closeNoPay', agreementId: onchainId, periodId }
      } else if (fn === 'refund') {
        const free = await escrow.freeBalance(onchainId)
        Object.assign(checks, { free, deposited: onchain.deposited, funder: onchain.funder })
        if (BigInt(body.amount as string) > BigInt(free)) {
          return fail(res, 409, 'The amount exceeds the free balance of the agreement', 'EXCEEDS_FREE', { free })
        }
        call = { function: 'refund', agreementId: onchainId, amount: body.amount as string }
      } else if (fn === 'setFunder') {
        const newFunder = (body.newFunder as string).toLowerCase()
        Object.assign(checks, { deposited: onchain.deposited, funder: onchain.funder, producer: onchain.producer })
        if (newFunder === onchain.producer.toLowerCase()) return fail(res, 409, 'The funder cannot be the producer', 'SAME_ACCOUNT', { field: 'newFunder' })
        if (newFunder === onchain.funder.toLowerCase()) return fail(res, 409, 'This address is already the funder', 'UNCHANGED', { field: 'newFunder' })
        if (onchain.deposited !== '0') return fail(res, 409, 'The funder is fixed after the first deposit', 'INVALID_STATE', { deposited: onchain.deposited })
        call = { function: 'setFunder', agreementId: onchainId, newFunder }
      } else {
        if (!onchain.active) return fail(res, 409, 'The agreement is already inactive', 'ALREADY_INACTIVE')
        call = { function: 'deactivateAgreement', agreementId: onchainId }
      }

      const encoded = escrow.encodeAdminCall(call)
      const admin = await escrow.getAdmin()
      const revert = await escrow.simulateAs(admin, encoded.callData)
      if (revert !== null) return fail(res, 409, `The free simulation as the admin says the call would revert (${revert})`, 'WOULD_REVERT', { reason: revert })
      res.json({ success: true, data: { function: fn, args: encoded.args, to: escrow.contractAddress, callData: encoded.callData, signer: admin, checks } } as ApiResponse)
    } catch (error) {
      if (error instanceof EscrowError && error.code === 'INVALID_INPUT') {
        // guard-allow: error-leak INVALID_INPUT messages describe the field only
        return fail(res, 400, error.message, 'INVALID_INPUT')
      }
      sendServerError(res, error, 'The ledger could not be read; nothing was prepared', 'agreements.adminCall', 502, { code: 'LEDGER_UNAVAILABLE' })
    }
  })

  router.post('/:id/sync-funder', authMiddleware.authenticate, requireManager, async (req: Request, res: Response) => {
    try {
      const agreement = await linked(req, res)
      if (!agreement) return
      const onchain = await read().getAgreement(agreement.blockchain_id)
      const funder = onchain.funder.toLowerCase()
      const changed = (agreement.investor_address ?? '').toLowerCase() !== funder
      if (changed) await database.updateAgreementFunder(agreement.id, funder)
      res.json({ success: true, data: { funder, changed } } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'The ledger could not be read; nothing was changed', 'agreements.syncFunder', 502, { code: 'LEDGER_UNAVAILABLE' })
    }
  })

  return router
}
