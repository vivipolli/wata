import express, { Request, Response } from 'express'
import type { PrismaDatabase } from '../services/orm/prismaDatabase'
import { AuthMiddleware } from '../middleware/auth'
import { MAX_REOPENINGS, type EscrowService } from '../services/escrow'
import { MirrorReadError, createMirrorEscrowReader } from '../services/mirrorReader'
import { createGateConfig, type GateConfig } from '../services/coorreGate'
import { KIND_HUMAN, buildDecisionDocument, buildReopenDocument, encodeDecide, encodeReopen, gateErrorName, normalizeReason, type Verdict } from '../lib/coorreDecision'
import { parseIdParam } from '../utils/params'
import { logServerError, requestIdOf } from '../utils/serverError'

/**
 * Manager decisions through the CoorRe mandate gate. The server prepares the decision document
 * and the exact gate call; the delegate signs it in the wallet; the server then reconciles the
 * outcome from the ledger. The server never signs a decision and never spends.
 */

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const TX_HASH = /^0x[0-9a-fA-F]{64}$/
const HEX64 = /^[0-9a-fA-F]{64}$/

export interface DecisionDeps {
  // Read-only escrow (Mirror Node); never the paid query path
  escrow?: Pick<EscrowService, 'getPeriod' | 'contractAddress'> & Partial<Pick<EscrowService, 'getAgreement' | 'getReopenings' | 'isPaused'>>
  gate?: GateConfig
  now?: () => number
}

export default function decisionRoutes(database: PrismaDatabase, deps: DecisionDeps = {}) {
  const router = express.Router()
  const auth = new AuthMiddleware(database)
  const now = deps.now ?? (() => Date.now() / 1000)
  // Resolved per request so a missing configuration fails the request, not the startup
  const getEscrow = () => deps.escrow ?? createMirrorEscrowReader()
  const getGate = () => deps.gate ?? createGateConfig()

  router.use(auth.authenticate)
  router.use(auth.requireRole('MANAGER'))

  // Client errors carry a stable code; server errors are logged in full with a request id.
  const fail = (res: Response, status: number, code: string, error: string, extra?: Record<string, unknown>) =>
    res.status(status).json({ success: false, code, error, ...(extra ?? {}), requestId: requestIdOf(res) })
  const failInternal = (res: Response, error: unknown, context: string) => {
    // Full detail goes to the redacting server log; the client only gets a code and the request id
    const requestId = logServerError(res, context, error)
    if (error instanceof MirrorReadError) {
      return fail(res, 502, 'LEDGER_UNAVAILABLE', 'The ledger could not be read; nothing was changed', { requestId })
    }
    return fail(res, 500, 'INTERNAL', 'Unexpected error; nothing was changed', { requestId })
  }

  // Prepare the gate decision for the delegate's wallet.
  router.post('/call/:agreementId/:periodId', async (req: Request, res: Response) => {
    try {
      const { agreementId: rawAgreement, periodId: rawPeriod } = req.params
      const verdict: unknown = req.body?.verdict
      const agreementId = parseIdParam(rawAgreement)
      const periodId = parseIdParam(rawPeriod)
      if (agreementId === null || periodId === null) {
        return fail(res, 400, 'INVALID_ID', 'agreementId and periodId must be non-negative integers')
      }
      if (verdict !== 'approve' && verdict !== 'reject') {
        return fail(res, 400, 'INVALID_VERDICT', 'verdict must be approve or reject')
      }
      // A delegate is identified only by a wallet address proven by signature, never by a declared one
      const user = (req as any).user
      const delegate = String(user?.address ?? '').toLowerCase()
      if (user?.addressVerified !== true || !EVM_ADDRESS.test(delegate)) {
        return fail(res, 409, 'WALLET_NOT_VERIFIED', 'Link and verify your wallet before deciding')
      }

      const agreement = await database.getAgreement(agreementId)
      if (!agreement || agreement.is_active === false) return fail(res, 404, 'AGREEMENT_NOT_FOUND', 'Agreement not found')
      if (agreement.blockchain_id == null) return fail(res, 409, 'NOT_LINKED', 'Agreement is not linked to the escrow')
      const onchainId: number = agreement.blockchain_id

      const { client: gate, mandateId, chainId } = getGate()
      const escrow = getEscrow()
      // The gate must be bound to the escrow this backend reads; a mismatch means a misconfiguration.
      if ((await gate.escrow()) !== escrow.contractAddress.toLowerCase()) {
        throw new Error('COORRE_GATE_ADDRESS is not bound to ESCROW_CONTRACT_ADDRESS')
      }

      const mandate = await gate.getMandate(mandateId)
      const t = now()
      if (!mandate.registered || mandate.revoked || t < mandate.validFrom || t > mandate.validUntil) {
        return fail(res, 409, 'MANDATE_NOT_ACTIVE', 'The mandate is not active')
      }
      if ((verdict === 'approve' && !mandate.allowApprove) || (verdict === 'reject' && !mandate.allowReject)) {
        return fail(res, 403, 'VERDICT_NOT_ALLOWED', `The mandate does not allow ${verdict}`)
      }
      // Managers decide as human delegates; agent delegates are not driven from this route.
      if ((await gate.delegateKind(mandateId, delegate)) !== KIND_HUMAN) {
        return fail(res, 403, 'NOT_A_DELEGATE', 'Your linked wallet is not a delegate of the active mandate')
      }
      if (!mandate.allAgreements && !(await gate.agreementInScope(mandateId, onchainId))) {
        return fail(res, 403, 'OUT_OF_SCOPE', 'This agreement is outside the mandate')
      }

      const period = await escrow.getPeriod(onchainId, periodId)
      if (period.state !== 'PendingApproval') {
        return fail(res, 409, 'PERIOD_NOT_PENDING', `The period is ${period.state} on-chain, not awaiting a decision`)
      }
      if (t > period.approvalDeadline) {
        return fail(res, 409, 'DEADLINE_PASSED', 'The approval deadline has passed')
      }

      const { document, evidenceHash } = buildDecisionDocument({
        chainId, escrow: escrow.contractAddress, agreementId: onchainId, periodId, auditHash: period.auditHash,
        score: period.score, scoreVersion: period.scoreVersion, verdict: verdict as Verdict, mandateId, delegate
      })
      const data = encodeDecide(document, evidenceHash)

      // Free simulation as the delegate: if the gate would revert, nothing is handed to the wallet.
      try {
        await gate.simulateDecide(data, delegate)
      } catch (error) {
        if (error instanceof MirrorReadError && error.code === 'REVERTED') {
          return fail(res, 409, 'WOULD_REVERT', 'The gate would refuse this decision', { reason: gateErrorName(error.revertData) ?? 'unknown' })
        }
        throw error
      }

      await database.saveDecisionDocument({
        agreementId: agreement.id, onchainAgreementId: onchainId, periodId, verdict, delegate, mandateId,
        gate: gate.address, evidenceHash, documentJson: JSON.stringify(document), createdBy: (req as any).user.id
      })

      res.json({ success: true, data: { to: gate.address, data, evidenceHash, document, approvalDeadline: period.approvalDeadline } })
    } catch (error) {
      failInternal(res, error, 'Error preparing a mandate decision')
    }
  })

  // Prepare the gate reopen call for the delegate's wallet. Every rule of the contract is checked here first, from the
  // chain, so the wallet is never handed a call that the contract or the gate would refuse.
  router.post('/reopen/:agreementId/:periodId', async (req: Request, res: Response) => {
    try {
      const agreementId = parseIdParam(req.params.agreementId)
      const periodId = parseIdParam(req.params.periodId)
      if (agreementId === null || periodId === null) {
        return fail(res, 400, 'INVALID_ID', 'agreementId and periodId must be non-negative integers')
      }
      let reason: string
      try {
        reason = normalizeReason(req.body?.reason)
      } catch {
        return fail(res, 400, 'INVALID_REASON', 'The reason must be text of 10 to 2000 characters')
      }
      const user = (req as any).user
      const delegate = String(user?.address ?? '').toLowerCase()
      if (user?.addressVerified !== true || !EVM_ADDRESS.test(delegate)) {
        return fail(res, 409, 'WALLET_NOT_VERIFIED', 'Link and verify your wallet before reopening a period')
      }

      const agreement = await database.getAgreement(agreementId)
      if (!agreement || agreement.is_active === false) return fail(res, 404, 'AGREEMENT_NOT_FOUND', 'Agreement not found')
      if (agreement.blockchain_id == null) return fail(res, 409, 'NOT_LINKED', 'Agreement is not linked to the escrow')
      const onchainId: number = agreement.blockchain_id

      const { client: gate, mandateId, chainId } = getGate()
      const escrow = getEscrow()
      if ((await gate.escrow()) !== escrow.contractAddress.toLowerCase()) {
        throw new Error('COORRE_GATE_ADDRESS is not bound to ESCROW_CONTRACT_ADDRESS')
      }

      const mandate = await gate.getMandate(mandateId)
      const t = now()
      if (!mandate.registered || mandate.revoked || t < mandate.validFrom || t > mandate.validUntil) {
        return fail(res, 409, 'MANDATE_NOT_ACTIVE', 'The mandate is not active')
      }
      // The gate lets a delegate reopen under the review power of the mandate
      if (!mandate.allowReview) return fail(res, 403, 'VERDICT_NOT_ALLOWED', 'The mandate does not allow review, which reopening needs')
      if ((await gate.delegateKind(mandateId, delegate)) !== KIND_HUMAN) {
        return fail(res, 403, 'NOT_A_DELEGATE', 'Your linked wallet is not a delegate of the active mandate')
      }
      if (!mandate.allAgreements && !(await gate.agreementInScope(mandateId, onchainId))) {
        return fail(res, 403, 'OUT_OF_SCOPE', 'This agreement is outside the mandate')
      }

      if (!escrow.getAgreement || !escrow.getReopenings || !escrow.isPaused) throw new Error('The escrow reader cannot check reopening rules')
      if (!(await escrow.getAgreement(onchainId)).active) return fail(res, 409, 'AGREEMENT_INACTIVE', 'The agreement is inactive in the contract')
      if (await escrow.isPaused()) return fail(res, 409, 'CONTRACT_PAUSED', 'The contract is paused')
      const period = await escrow.getPeriod(onchainId, periodId)
      if (period.state !== 'BelowThreshold') {
        return fail(res, 409, 'PERIOD_NOT_BELOW_THRESHOLD', `The period is ${period.state} on-chain; only a score below the threshold is reopened`)
      }
      if (period.submitter === delegate) {
        return fail(res, 403, 'SUBMITTER_CANNOT_REOPEN', 'The account that submitted the score cannot reopen it')
      }
      if ((await escrow.getReopenings(onchainId, periodId)) >= MAX_REOPENINGS) {
        return fail(res, 409, 'REOPEN_LIMIT_REACHED', `The period was already reopened ${MAX_REOPENINGS} times`, { limit: MAX_REOPENINGS })
      }

      const { document, evidenceHash, reasonHash } = buildReopenDocument({
        chainId, escrow: escrow.contractAddress, agreementId: onchainId, periodId, auditHash: period.auditHash,
        score: period.score, scoreVersion: period.scoreVersion, mandateId, delegate, reason
      })
      const data = encodeReopen(document, evidenceHash)

      try {
        await gate.simulateDecide(data, delegate)
      } catch (error) {
        if (error instanceof MirrorReadError && error.code === 'REVERTED') {
          return fail(res, 409, 'WOULD_REVERT', 'The gate would refuse this reopening', { reason: gateErrorName(error.revertData) ?? 'unknown' })
        }
        throw error
      }

      await database.saveDecisionDocument({
        agreementId: agreement.id, onchainAgreementId: onchainId, periodId, verdict: 'reopen', delegate, mandateId,
        gate: gate.address, evidenceHash, documentJson: JSON.stringify(document), createdBy: (req as any).user.id,
        reasonText: reason, reasonHash
      })

      res.json({ success: true, data: { to: gate.address, data, evidenceHash, reasonHash, document } })
    } catch (error) {
      failInternal(res, error, 'Error preparing a reopening')
    }
  })

  // Reconcile a decision from the ledger once the wallet has sent it.
  router.post('/confirm', async (req: Request, res: Response) => {
    try {
      const evidenceHash = String(req.body?.evidenceHash ?? '').replace(/^0x/i, '').toLowerCase()
      const transactionHash = String(req.body?.transactionHash ?? '')
      if (!HEX64.test(evidenceHash)) return fail(res, 400, 'INVALID_EVIDENCE_HASH', 'evidenceHash must be 32-byte hex')
      if (!TX_HASH.test(transactionHash)) return fail(res, 400, 'INVALID_TRANSACTION_HASH', 'transactionHash must be a 0x 32-byte hash')

      const doc = await database.getDecisionDocument(evidenceHash)
      if (!doc) return fail(res, 404, 'DECISION_NOT_FOUND', 'No prepared decision with this evidence hash')
      if (doc.status !== 'prepared') {
        return res.json({ success: true, data: { status: doc.status, transactionHash: doc.transaction_hash, executedOnEscrow: doc.executed_on_escrow } })
      }

      const { client: gate } = getGate()
      if (doc.verdict === 'reopen') {
        const reopened = await gate.lookupReopen(transactionHash)
        if (reopened.status === 'not_found') {
          return fail(res, 409, 'NOT_VISIBLE_YET', 'The transaction is not on the Mirror Node yet; try again in a few seconds', { retryAfterSeconds: 5 })
        }
        if (reopened.status === 'failed') {
          return fail(res, 409, 'TRANSACTION_FAILED', 'The transaction failed on the ledger; the reopening was not recorded', { result: reopened.result })
        }
        if (reopened.status === 'no_decision') {
          return fail(res, 409, 'NOT_A_DECISION', 'The transaction does not contain a reopening from this gate')
        }
        const r = reopened.reopening
        const same = r.evidenceHash === evidenceHash && r.delegate === doc.delegate && r.mandateId === doc.mandate_id.replace(/^0x/, '') &&
          r.agreementId === String(doc.onchain_agreement_id) && r.periodId === String(doc.period_id) && r.reasonHash === doc.reason_hash
        if (!same) return fail(res, 409, 'DECISION_MISMATCH', 'The anchored reopening does not match the prepared document')
        const done = await database.settleDecisionDocument(evidenceHash, { status: 'anchored', transactionHash, executedOnEscrow: r.executedOnEscrow })
        const now_ = done ? null : await database.getDecisionDocument(evidenceHash)
        return res.json({ success: true, data: { status: 'anchored', transactionHash: now_?.transaction_hash ?? transactionHash, executedOnEscrow: r.executedOnEscrow } })
      }
      const lookup = await gate.lookupDecision(transactionHash)
      if (lookup.status === 'not_found') {
        return fail(res, 409, 'NOT_VISIBLE_YET', 'The transaction is not on the Mirror Node yet; try again in a few seconds', { retryAfterSeconds: 5 })
      }
      if (lookup.status === 'failed') {
        // A reverted transaction does not settle the document: the decision can still be taken with a new transaction.
        return fail(res, 409, 'TRANSACTION_FAILED', 'The transaction failed on the ledger; the decision was not recorded', { result: lookup.result })
      }
      if (lookup.status === 'no_decision') {
        return fail(res, 409, 'NOT_A_DECISION', 'The transaction does not contain a decision from this gate')
      }
      const d = lookup.decision
      const matches = d.evidenceHash === evidenceHash && d.delegate === doc.delegate && d.mandateId === doc.mandate_id.replace(/^0x/, '') &&
        d.agreementId === String(doc.onchain_agreement_id) && d.periodId === String(doc.period_id)
      if (!matches) {
        return fail(res, 409, 'DECISION_MISMATCH', 'The anchored decision does not match the prepared document')
      }
      const settled = await database.settleDecisionDocument(evidenceHash, { status: 'anchored', transactionHash, executedOnEscrow: d.executedOnEscrow })
      const current = settled ? null : await database.getDecisionDocument(evidenceHash)
      res.json({ success: true, data: { status: 'anchored', transactionHash: current?.transaction_hash ?? transactionHash, executedOnEscrow: d.executedOnEscrow } })
    } catch (error) {
      failInternal(res, error, 'Error reconciling a mandate decision')
    }
  })

  return router
}
