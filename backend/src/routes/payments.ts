import express, { Request, Response } from 'express'
import { HederaService } from '../services/hedera'
import type { PrismaDatabase } from '../services/orm/prismaDatabase'
import { AuthMiddleware } from '../middleware/auth'
import type { HederaConsensusService } from '../services/hcs'
import { isUniqueViolation } from '../utils/prismaErrors'
import { parseIdParam, parseLimit, parsePaymentStatus, PAYMENT_STATUSES } from '../utils/params'
import { logServerError, sendServerError } from '../utils/serverError'
import type { EscrowErrorCode } from '../services/escrow'

// Client messages for a transaction that is readable but does not prove a deposit; the escrow error itself is logged.
const NOT_A_DEPOSIT_MESSAGE: Record<Exclude<EscrowErrorCode, 'MISSING_HASH'>, string> = {
  MISSING_EVENT: 'The transaction has no deposit event for this agreement',
  TX_FAILED: 'The transaction failed on the ledger',
  NOT_ETHEREUM_TX: 'The reference is not a wallet transaction',
  INVALID_INPUT: 'The transaction reference is not valid',
  INVALID_STATE: 'The escrow returned an unexpected state',
  WOULD_REVERT: 'The transaction would revert on-chain',
  PREFLIGHT_UNAVAILABLE: 'The ledger could not be checked; try again',
  RECORD_PENDING: 'The transaction is not visible on the Mirror Node yet; try again'
}
import { ACCESS_DENIED_STATUS, canReadAddress, canReadAgreement, canReadGlobal, viewerOf } from '../middleware/agreementAccess'
import type { TriggerCheckRequest, ApiResponse } from '../types/index'
import { EscrowError, type EscrowService, type EscrowPeriod, type ReleaseResult } from '../services/escrow'

type EscrowPort = Pick<EscrowService, 'getPeriod' | 'getAgreement' | 'release' | 'findRelease' | 'encodeCall' | 'encodeWithdrawPending' | 'contractAddress' | 'findDeposit'>

// A transaction unknown to the ledger this long after its valid start can no longer reach consensus:
// the SDK's valid duration (120 s) plus a margin for Mirror Node lag.
const UNKNOWN_TX_GRACE_SECONDS = 180
// A processing payment without a transaction id this old was never sent (the id is stored first).
const NO_TX_GRACE_SECONDS = 300
const SDK_TRANSACTION_ID = /^\d+\.\d+\.\d+@(\d+)\.\d+$/
// 32-byte hash of an Ethereum transaction: what a wallet reports after sending through the JSON-RPC relay
const EVM_TRANSACTION_HASH = /^0x[0-9a-fA-F]{64}$/
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
// Positive integer as a decimal string: uint256 values do not fit a JSON number
const POSITIVE_DECIMAL = /^[1-9][0-9]*$/
type AuditPublisher = Pick<HederaConsensusService, 'publishAuditRecord'>

interface PaymentDeps {
  escrow?: EscrowPort
  // Publishes each release to HCS as an immutable audit record; defaults to the HCS service
  audit?: AuditPublisher
  // Pending withdrawal of an address in tinybar (decimal string), read free through the Mirror Node
  pendingWithdrawal?: (address: string) => Promise<string>
}

// Local context of a payment, used for its audit record
interface ReleaseContext {
  paymentId: number
  agreementId: number
  batchId: number | null
  auditHash: string | null
  score: number | null
}

interface PaymentCheckResult {
  success: boolean
  message: string
  paymentId: number
  outcome: ReleaseResult['outcome']
  // Decimal string in the contract's native unit
  amount: string
  transactionId: string
  transactionHash: string
  hcsTransactionId?: string
}

interface PaymentStats {
  pendingPayments: number
  // Decimal string: amounts are summed exactly
  totalPendingAmount: string
}

export default function paymentRoutes(hederaService: HederaService, database: PrismaDatabase, deps: PaymentDeps = {}) {
  const { escrow } = deps
  // The HCS service builds its client from the environment on import, so it is loaded on first use
  const getAudit = async (): Promise<AuditPublisher> => deps.audit ?? (await import('../services/hcs')).getHcsService()
  const router = express.Router()
  const authMiddleware = new AuthMiddleware(database)
  const requireManager = authMiddleware.requireRole('MANAGER')

  // Every payments route requires an authenticated user
  router.use(authMiddleware.authenticate)

  // Resolved per request so a missing ESCROW_CONTRACT_ADDRESS fails the request, not the startup
  const getEscrow = (): EscrowPort => escrow ?? hederaService.getEscrowService()

  const fail = (res: Response, status: number, error: string, data?: unknown) => {
    const response: ApiResponse = { success: false, error, ...(data ? { data } : {}) }
    return res.status(status).json(response)
  }

  /**
   * Explains why an on-chain period cannot be released. Returns null when it is Approved for
   * this audit hash. The chain decides: local scores and statuses are never used for this.
   */
  async function blockReason(port: EscrowPort, onchainAgreementId: number, period: EscrowPeriod, auditHash: string | null) {
    if (auditHash && period.auditHash.toLowerCase() !== auditHash.replace(/^0x/i, '').toLowerCase()) {
      return { status: 409, error: 'The on-chain period holds a different audit hash than the local record', data: { code: 'AUDIT_HASH_MISMATCH' } }
    }
    switch (period.state) {
      case 'Approved':
        return null
      case 'PendingApproval':
        return { status: 409, error: 'Period is awaiting approval by the financial manager', data: { code: 'PENDING_APPROVAL', approvalDeadline: period.approvalDeadline } }
      case 'Released':
        return { status: 409, error: 'Period was already released on-chain; reconcile the payment from the ledger record', data: { code: 'ALREADY_RELEASED' } }
      case 'None':
        return { status: 409, error: 'Batch is not registered on-chain for this period', data: { code: 'NOT_SUBMITTED' } }
      case 'BelowThreshold': {
        const terms = await port.getAgreement(onchainAgreementId)
        return { status: 400, error: `Score ${period.score} is below the on-chain threshold of ${terms.scoreThreshold}`, data: { code: 'BELOW_THRESHOLD', score: period.score, scoreThreshold: terms.scoreThreshold } }
      }
      case 'Rejected':
        return { status: 409, error: 'Period was rejected by the financial manager', data: { code: 'REJECTED' } }
      case 'Reopened':
        return { status: 409, error: 'The financial manager reopened this period: it waits for a new score before it can be released', data: { code: 'REOPENED' } }
      default:
        return { status: 400, error: `Period is ${period.state} on-chain and cannot be released`, data: { code: 'NOT_RELEASABLE', state: period.state } }
    }
  }

  // Publishes a recorded release to HCS. The release is final on-chain; a failed publication is logged and never undoes it.
  async function publishRelease(res: Response, context: ReleaseContext, release: ReleaseResult, periodId: number): Promise<string | undefined> {
    try {
      const hcsTransactionId = await (await getAudit()).publishAuditRecord({
        agreementId: String(context.agreementId),
        batchId: context.batchId ?? periodId,
        auditHash: context.auditHash ?? '',
        score: context.score ?? 0,
        timestamp: new Date().toISOString(),
        transactionHash: release.transactionHash,
        producerAddress: release.producer
      })
      await database.attachPaymentHcs(context.paymentId, hcsTransactionId)
      return hcsTransactionId
    } catch (error) {
      // Not fatal: the release stands; the audit can be republished from the ledger record
      logServerError(res, `payments.hcsPublish payment ${context.paymentId}`, error)
      return undefined
    }
  }

  // Executes the release of a claimed payment, records the ledger outcome and publishes it to HCS
  async function executeRelease(res: Response, port: EscrowPort, context: ReleaseContext, onchainAgreementId: number, periodId: number) {
    const { paymentId } = context
    let release: ReleaseResult
    let sentTransactionId: string | null = null
    try {
      // The transaction id is stored before sending, so a lost outcome can be reconciled from the ledger
      release = await port.release(onchainAgreementId, periodId, async transactionId => {
        if (!(await database.setPaymentTransactionId(paymentId, transactionId))) {
          throw new Error('Payment is no longer being processed; release not sent')
        }
        sentTransactionId = transactionId
      })
    } catch (error) {
      const requestId = logServerError(res, 'payments.release', error)
      // TX_FAILED is the ledger's own receipt saying the release failed: that is a known outcome, not an unknown one
      const ledgerSaidFailed = error instanceof EscrowError && error.code === 'TX_FAILED'
      if (sentTransactionId !== null && !ledgerSaidFailed) {
        // Sent: the outcome is unknown, not failed. The payment stays in processing with its
        // transaction id until /reconcile reads the ledger; a retry could otherwise pay twice or lose the record.
        return res.status(202).json({ success: true, data: { paymentId, transactionId: sentTransactionId, outcome: 'unknown' }, message: 'Release sent; outcome pending, reconcile from the ledger', requestId })
      }
      await database.markPaymentFailed(paymentId)
      if (error instanceof EscrowError && error.code === 'WOULD_REVERT') {
        return fail(res, 409, 'The release would revert on-chain; nothing was sent', { paymentId, code: 'WOULD_REVERT', requestId })
      }
      // The reason stays in the server log; the client gets the request id to quote
      return fail(res, 502, 'Escrow release failed', { paymentId, code: ledgerSaidFailed ? 'TX_FAILED' : 'RELEASE_FAILED', requestId })
    }
    await database.recordPaymentRelease(paymentId, {
      status: release.outcome === 'released' ? 'completed' : 'deferred',
      transactionId: release.transactionId,
      transactionHash: release.transactionHash,
      onchainState: 'Released'
    })

    const hcsTransactionId = await publishRelease(res, context, release, periodId)

    const response: ApiResponse<PaymentCheckResult> = {
      success: true,
      data: {
        success: true,
        message: release.outcome === 'released'
          ? `Period ${periodId} released to the producer`
          : `Period ${periodId} released; the payout is held by the contract for the producer to withdraw`,
        paymentId,
        outcome: release.outcome,
        amount: release.amount,
        transactionId: release.transactionId,
        transactionHash: release.transactionHash,
        hcsTransactionId
      }
    }
    return res.json(response)
  }

  // Release the latest validated period of an agreement through the escrow contract
  router.post('/trigger-check/:agreementId', requireManager, async (req: Request, res: Response) => {
    try {
      const agreementId = parseIdParam(req.params.agreementId)
      if (agreementId === null) {
        return fail(res, 400, 'Invalid agreement ID', { code: 'INVALID_ID' })
      }
      const agreement = await database.getAgreement(agreementId)
      if (!agreement) {
        return fail(res, 404, 'Agreement not found', { code: 'NOT_FOUND' })
      }
      const batches = await database.getBatchesByAgreement(agreementId, 1)
      if (batches.length === 0) {
        return fail(res, 404, 'No batches found for this agreement', { code: 'NO_BATCH' })
      }
      const latestBatch = batches[0]

      // On-chain IDs start at 0, so only null means "not on-chain"
      if (agreement.blockchain_id == null) {
        return fail(res, 409, 'Agreement is not linked to an on-chain agreement', { code: 'NOT_LINKED' })
      }
      if (latestBatch.period_id == null) {
        return fail(res, 409, 'Latest batch has not been submitted to the escrow contract', { code: 'NOT_SUBMITTED' })
      }

      // Idempotency: one payment record per validated batch (keyed by audit hash)
      const existingPayments = await database.getPaymentsByAgreement(agreementId)
      const existing = existingPayments.find(p => p.audit_hash === latestBatch.audit_hash)
      if (existing) {
        return fail(res, 409, 'A payment already exists for the latest validated batch', { code: 'PAYMENT_EXISTS', paymentId: existing.id, status: existing.status })
      }

      const port = getEscrow()
      // Free reads before anything is sent: a ledger outage here means nothing was sent
      let period: EscrowPeriod
      let blocked: Awaited<ReturnType<typeof blockReason>>
      let terms: Awaited<ReturnType<EscrowPort['getAgreement']>>
      try {
        period = await port.getPeriod(agreement.blockchain_id, latestBatch.period_id)
        blocked = await blockReason(port, agreement.blockchain_id, period, latestBatch.audit_hash)
        // The amount is the contract's, not a local computation
        terms = blocked ? null : await port.getAgreement(agreement.blockchain_id)
      } catch (error) {
        return sendServerError(res, error, 'The ledger could not be read; nothing was sent', 'payments.triggerCheck.read', 502, { code: 'LEDGER_UNAVAILABLE' })
      }
      if (blocked) {
        return fail(res, blocked.status, blocked.error, blocked.data)
      }

      // Reserve the payment before touching the ledger: the unique (agreement, audit hash) index
      // lets exactly one request through to the release.
      let paymentId: number
      try {
        paymentId = await database.createPayment({
          agreementId,
          batchId: latestBatch.id,
          amount: terms.periodAmount,
          status: 'processing',
          auditHash: latestBatch.audit_hash,
          score: latestBatch.score,
          periodId: latestBatch.period_id,
          onchainState: period.state
        })
      } catch (error) {
        if (isUniqueViolation(error)) {
          return fail(res, 409, 'A payment already exists for the latest validated batch', { code: 'PAYMENT_EXISTS' })
        }
        throw error
      }

      const context = { paymentId, agreementId, batchId: latestBatch.id, auditHash: latestBatch.audit_hash, score: latestBatch.score }
      return await executeRelease(res, port, context, agreement.blockchain_id, latestBatch.period_id)
    } catch (error) {
      sendServerError(res, error, 'Failed to trigger payment check', 'payments.failedToTriggerPaymentCheck')
    }
  })

  // Get payment status for an agreement
  router.get('/agreement/:agreementId', async (req: Request, res: Response) => {
    try {
      const agreementId = parseIdParam(req.params.agreementId)
      if (agreementId === null) return res.status(400).json({ success: false, error: 'Invalid agreement ID' } as ApiResponse)
      const agreement = await database.getAgreement(agreementId)
      if (!agreement) return res.status(404).json({ success: false, error: 'Agreement not found' } as ApiResponse)
      if (!canReadAgreement(viewerOf(req), agreement)) return res.status(ACCESS_DENIED_STATUS).json({ success: false, error: 'Access denied' } as ApiResponse)
      res.json({ success: true, data: await database.getPaymentsByAgreement(agreementId) } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch payments', 'payments.byAgreement')
    }
  })

  // Get all pending payments
  router.get('/pending', async (req: Request, res: Response) => {
    try {
      if (!canReadGlobal(viewerOf(req))) return res.status(ACCESS_DENIED_STATUS).json({ success: false, error: 'Access denied' } as ApiResponse)
      res.json({ success: true, data: await database.getPendingPayments() } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch pending payments', 'payments.pending')
    }
  })

  // Retry the release of a pending or failed payment (idempotent: the chain state decides)
  router.post('/process/:paymentId', requireManager, async (req: Request, res: Response) => {
    try {
      const paymentId = parseIdParam(req.params.paymentId)
      if (paymentId === null) {
        return fail(res, 400, 'Invalid payment ID', { code: 'INVALID_ID' })
      }
      const payment = await database.getPayment(paymentId)
      if (!payment) {
        return fail(res, 404, 'Payment not found', { code: 'NOT_FOUND' })
      }
      if (payment.status !== 'pending' && payment.status !== 'failed') {
        return fail(res, 409, `Payment is ${payment.status} and cannot be processed`, { code: 'NOT_RETRYABLE', status: payment.status })
      }
      const agreement = await database.getAgreement(payment.agreement_id)
      if (!agreement || agreement.blockchain_id == null || payment.period_id == null) {
        return fail(res, 409, 'Payment is not linked to an on-chain period', { code: 'NOT_LINKED' })
      }
      const port = getEscrow()
      let blocked: Awaited<ReturnType<typeof blockReason>>
      try {
        const period = await port.getPeriod(agreement.blockchain_id, payment.period_id)
        blocked = await blockReason(port, agreement.blockchain_id, period, payment.audit_hash)
      } catch (error) {
        return sendServerError(res, error, 'The ledger could not be read; nothing was sent', 'payments.process.read', 502, { code: 'LEDGER_UNAVAILABLE' })
      }
      if (blocked) {
        return fail(res, blocked.status, blocked.error, blocked.data)
      }

      // Only the request that moves the payment to 'processing' may release it
      if (!(await database.claimPaymentForRelease(paymentId))) {
        return fail(res, 409, 'Payment is already being processed', { code: 'ALREADY_PROCESSING' })
      }

      const context = { paymentId, agreementId: payment.agreement_id, batchId: payment.batch_id, auditHash: payment.audit_hash, score: payment.score }
      return await executeRelease(res, port, context, agreement.blockchain_id, payment.period_id)
    } catch (error) {
      sendServerError(res, error, 'Failed to process payment', 'payments.failedToProcessPayment')
    }
  })

  // Reconcile payments whose release outcome was lost (crash, timeout) from the ledger record.
  // Nothing is sent: outcomes are read by the stored transaction id and recorded only if they check out.
  router.post('/reconcile', requireManager, async (req: Request, res: Response) => {
    try {
      const port = getEscrow()
      const now = Date.now() / 1000
      const results: Array<{ paymentId: number; action: string; reason?: string }> = []

      for (const payment of await database.getPaymentsToReconcile()) {
        const done = (action: string, reason?: string) => results.push({ paymentId: payment.id, action, ...(reason ? { reason } : {}) })
        const agreement = await database.getAgreement(payment.agreement_id)
        if (!agreement || agreement.blockchain_id == null || payment.period_id == null) {
          done('error', 'Payment is not linked to an on-chain period')
          continue
        }

        const transactionId = payment.transaction_id
        if (!transactionId) {
          // The id is stored before sending, so no id means the release was never sent
          if (payment.status === 'processing' && now - payment.created_at.getTime() / 1000 > NO_TX_GRACE_SECONDS) {
            await database.markPaymentFailed(payment.id, null)
            done('failed')
          } else {
            done('waiting')
          }
          continue
        }

        let lookup
        try {
          lookup = await port.findRelease(transactionId, agreement.blockchain_id, payment.period_id)
        } catch (error) {
          done('error', `Ledger lookup failed (request ${logServerError(res, 'payments.reconcile', error)})`)
          continue
        }

        if (lookup.status === 'released') {
          const fromStatus = payment.status === 'failed' ? 'failed' : 'processing'
          await database.recordPaymentRelease(payment.id, {
            status: lookup.release.outcome === 'released' ? 'completed' : 'deferred',
            transactionId: lookup.release.transactionId,
            transactionHash: lookup.release.transactionHash,
            onchainState: 'Released'
          }, fromStatus, transactionId)
          await publishRelease(res, {
            paymentId: payment.id, agreementId: payment.agreement_id, batchId: payment.batch_id,
            auditHash: payment.audit_hash, score: payment.score
          }, lookup.release, payment.period_id)
          done(lookup.release.outcome === 'released' ? 'completed' : 'deferred')
          continue
        }

        const validStart = Number(SDK_TRANSACTION_ID.exec(transactionId)?.[1] ?? NaN)
        const settled = lookup.status === 'failed' || (Number.isFinite(validStart) && now - validStart > UNKNOWN_TX_GRACE_SECONDS)
        if (!settled) {
          done('waiting')
        } else if (payment.status === 'processing') {
          await database.markPaymentFailed(payment.id, transactionId)
          done('failed')
        } else {
          done('unchanged')
        }
      }

      const response: ApiResponse = { success: true, data: results }
      res.json(response)
    } catch (error) {
      sendServerError(res, error, 'Failed to reconcile payments', 'payments.failedToReconcilePayments')
    }
  })

  // Query filters answer 400 with a stable code instead of running a query that can only come back empty
  const invalidLimit = (res: Response) =>
    res.status(400).json({ success: false, error: 'limit must be a positive integer', data: { code: 'INVALID_LIMIT' } } as ApiResponse)
  const invalidStatus = (res: Response) =>
    res.status(400).json({ success: false, error: `status must be one of ${PAYMENT_STATUSES.join(', ')}`, data: { code: 'INVALID_STATUS' } } as ApiResponse)

  // Get payment history
  router.get('/history', async (req: Request, res: Response) => {
    try {
      if (!canReadGlobal(viewerOf(req))) return res.status(ACCESS_DENIED_STATUS).json({ success: false, error: 'Access denied' } as ApiResponse)
      const limit = parseLimit(req.query.limit, 50)
      if (limit === null) return invalidLimit(res)
      const status = parsePaymentStatus(req.query.status)
      if (status === null) return invalidStatus(res)
      const payments = await database.getPaymentHistory({ limit, status })
      res.json({ success: true, data: { payments } } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch payment history', 'payments.history')
    }
  })

  // Get payments by user address (for producers)
  router.get('/user-payments/:userAddress', async (req: Request, res: Response) => {
    try {
      const userAddress = req.params.userAddress
      if (!canReadAddress(viewerOf(req), userAddress)) return res.status(ACCESS_DENIED_STATUS).json({ success: false, error: 'Access denied' } as ApiResponse)
      const limit = parseLimit(req.query.limit, 50)
      if (limit === null) return invalidLimit(res)
      const status = parsePaymentStatus(req.query.status)
      if (status === null) return invalidStatus(res)
      const payments = await database.getPaymentsByProducerAddress({ producerAddress: userAddress, limit, status })
      res.json({ success: true, data: { payments } } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch user payments', 'payments.byUser')
    }
  })

  // Get payment statistics
  router.get('/stats', async (req: Request, res: Response) => {
    try {
      if (!canReadGlobal(viewerOf(req))) return res.status(ACCESS_DENIED_STATUS).json({ success: false, error: 'Access denied' } as ApiResponse)
      const pendingPayments = await database.getPendingPayments()
      const totalPendingAmount = pendingPayments.reduce((sum, p) => sum + BigInt(p.amount), 0n).toString()
      res.json({ success: true, data: { pendingPayments: pendingPayments.length, totalPendingAmount } } as ApiResponse<PaymentStats>)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch payment statistics', 'payments.stats')
    }
  })

  // Operator-funded investments are disabled. The previous handler signed and paid the
  // investment with the system operator key, so any caller could drain the operator account.
  // Investments must be signed and paid by the investor's own wallet.
  router.post('/contribute/:agreementId', (req: Request, res: Response) => {
    const response: ApiResponse = {
      success: false,
      error: 'Operator-funded investments are disabled. The investor must sign and pay from their own wallet.'
    }
    res.status(410).json(response)
  })

  // Prepare the deposit call for the investor's own wallet. The server never moves investor funds.
  // Each refusal names its reason so the wallet screen does not have to parse messages.
  router.post('/deposit-call/:agreementId', authMiddleware.requireRole('INVESTOR'), async (req: Request, res: Response) => {
    try {
      const agreementId = parseIdParam(req.params.agreementId)
      const amountTinybar = req.body?.amountTinybar
      const investorAddress: string | undefined = (req as any).user?.address
      if (agreementId === null) {
        return fail(res, 400, 'Invalid agreement ID')
      }
      if (typeof amountTinybar !== 'string' || !POSITIVE_DECIMAL.test(amountTinybar)) {
        return fail(res, 400, 'amountTinybar must be a positive integer written as a decimal string', { reason: 'invalid_amount' })
      }
      if (!investorAddress || !EVM_ADDRESS.test(investorAddress)) {
        return fail(res, 409, 'Register a 0x EVM wallet address before depositing', { reason: 'no_wallet' })
      }

      const agreement = await database.getAgreement(agreementId)
      if (!agreement) {
        return fail(res, 404, 'Agreement not found', { reason: 'not_found' })
      }
      if (agreement.blockchain_id == null) {
        return fail(res, 409, 'Agreement is not linked to an on-chain agreement', { reason: 'not_linked' })
      }

      const port = getEscrow()
      const onchain = await port.getAgreement(agreement.blockchain_id)
      if (!onchain.active) {
        return fail(res, 409, 'The on-chain agreement is not active', { reason: 'inactive' })
      }
      // Only the funder the admin fixed on-chain can deposit; the contract refuses anyone else
      if (onchain.funder.toLowerCase() !== investorAddress.toLowerCase()) {
        return fail(res, 403, 'Only the funder set for this agreement can deposit', { reason: 'not_funder' })
      }

      const response: ApiResponse = {
        success: true,
        data: {
          contract: port.contractAddress,
          function: 'deposit',
          args: { agreementId: agreement.blockchain_id },
          payableTinybar: amountTinybar,
          callData: port.encodeCall('deposit', agreement.blockchain_id),
          signer: investorAddress.toLowerCase()
        }
      }
      res.json(response)
    } catch (error) {
      sendServerError(res, error, 'Failed to prepare deposit call', 'payments.failedToPrepareDepositCall')
    }
  })

  // Record a deposit the investor's wallet sent, after reading it from the ledger record.
  // transactionId is the Hedera transaction id or, from a wallet on the JSON-RPC relay, the Ethereum
  // transaction hash; the record always stores the Hedera id the ledger resolves it to.
  router.post('/deposits/confirm', authMiddleware.requireRole('INVESTOR'), async (req: Request, res: Response) => {
    try {
      const { agreementId, transactionId } = req.body ?? {}
      const investorAddress: string | undefined = (req as any).user?.address
      if (!Number.isSafeInteger(agreementId) || agreementId < 0) {
        return fail(res, 400, 'agreementId must be a non-negative integer')
      }
      if (typeof transactionId !== 'string' || !(SDK_TRANSACTION_ID.test(transactionId) || EVM_TRANSACTION_HASH.test(transactionId))) {
        return fail(res, 400, 'transactionId must look like 0.0.1234@1700000000.000000001 or be a 0x-prefixed 32-byte transaction hash')
      }
      if (!investorAddress || !EVM_ADDRESS.test(investorAddress)) {
        return fail(res, 409, 'Register a 0x EVM wallet address before depositing')
      }

      const agreement = await database.getAgreement(agreementId)
      if (!agreement) {
        return fail(res, 404, 'Agreement not found')
      }
      if (agreement.blockchain_id == null) {
        return fail(res, 409, 'Agreement is not linked to an on-chain agreement')
      }

      // reason tells the wallet screen apart outcomes that share a status code
      let deposit
      try {
        deposit = await getEscrow().findDeposit(transactionId, agreement.blockchain_id)
      } catch (error) {
        // The record was read and does not prove a deposit for this agreement. MISSING_HASH is an
        // incomplete record, not proof of the opposite: it falls through as unknown, like an outage.
        if (error instanceof EscrowError && error.code !== 'MISSING_HASH') {
          // The escrow message carries internal details (ids, ledger status): logged, never sent
          logServerError(res, 'payments.confirmDeposit.notADeposit', error)
          return fail(res, 409, NOT_A_DEPOSIT_MESSAGE[error.code], { reason: 'not_a_deposit' })
        }
        // The ledger could not be read: the outcome is still unknown, nothing is recorded
        return sendServerError(res, error, 'Could not read the transaction from the ledger; try again shortly', 'payments.confirmDeposit', 502, { reason: 'ledger_unavailable' })
      }
      if (deposit.status === 'not_found') {
        return fail(res, 404, 'Transaction not found on the ledger yet; try again shortly', { reason: 'not_found' })
      }
      if (deposit.status === 'failed') {
        return fail(res, 409, `Deposit transaction failed on the ledger: ${deposit.ledgerStatus}`, { reason: 'ledger_failed', ledgerStatus: deposit.ledgerStatus })
      }
      // Only the funder's own deposit can be recorded under this investor
      if (deposit.funder.toLowerCase() !== investorAddress.toLowerCase()) {
        return fail(res, 403, 'The deposit was made by another address', { reason: 'other_funder' })
      }

      let investmentId: number
      try {
        investmentId = await database.createInvestment({
          agreementId,
          investorAddress: deposit.funder,
          amount: deposit.amount,
          transactionId: deposit.transactionId,
          transactionHash: deposit.transactionHash,
          status: 'confirmed'
        })
      } catch (error) {
        if (isUniqueViolation(error)) {
          return fail(res, 409, 'This deposit is already recorded', { reason: 'already_recorded', transactionId: deposit.transactionId })
        }
        throw error
      }

      const response: ApiResponse = {
        success: true,
        data: { investmentId, amount: deposit.amount, transactionId: deposit.transactionId, transactionHash: deposit.transactionHash }
      }
      res.status(201).json(response)
    } catch (error) {
      sendServerError(res, error, 'Failed to confirm deposit', 'payments.failedToConfirmDeposit')
    }
  })

  // Prepare withdrawPending() for the producer's own wallet: payouts the contract kept because the push
  // failed. The amount is read free from the Mirror Node; the server never sends the call or moves funds.
  router.post('/withdraw-call', authMiddleware.requireRole('PRODUCER'), async (req: Request, res: Response) => {
    try {
      // Only an address proven by a wallet signature counts (the auth middleware drops an unproven one)
      const address: string | undefined = (req as any).user?.address
      if (!address || !EVM_ADDRESS.test(address)) {
        return fail(res, 409, 'Link and verify your wallet before withdrawing', { reason: 'no_wallet' })
      }
      const owner = address.toLowerCase()
      let amount: string
      try {
        const read = deps.pendingWithdrawal ?? (await import('./periods')).createMirrorPeriodReader().pendingWithdrawal
        amount = await read(owner)
      } catch (error) {
        return sendServerError(res, error, 'Could not read the pending withdrawal from the ledger; nothing was prepared', 'payments.withdrawCall.read', 502, { reason: 'ledger_unavailable' })
      }
      if (typeof amount !== 'string' || !/^\d+$/.test(amount)) {
        return sendServerError(res, new Error(`pending withdrawal is not an unsigned integer: ${String(amount)}`), 'The ledger returned an unexpected amount; nothing was prepared', 'payments.withdrawCall.amount', 502, { reason: 'ledger_unavailable' })
      }
      if (BigInt(amount) === 0n) {
        return fail(res, 409, 'There is nothing to withdraw for this wallet', { reason: 'nothing_to_withdraw' })
      }
      const port = getEscrow()
      res.json({
        success: true,
        data: { contract: port.contractAddress, function: 'withdrawPending', callData: port.encodeWithdrawPending(), signer: owner, amountTinybar: amount }
      } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to prepare the withdrawal call', 'payments.withdrawCall')
    }
  })

  // Get investments for an agreement
  router.get('/investments/:agreementId', async (req: Request, res: Response) => {
    try {
      const agreementId = parseIdParam(req.params.agreementId)
      if (agreementId === null) return res.status(400).json({ success: false, error: 'Invalid agreement ID' } as ApiResponse)
      const agreement = await database.getAgreement(agreementId)
      if (!agreement) return res.status(404).json({ success: false, error: 'Agreement not found' } as ApiResponse)
      if (!canReadAgreement(viewerOf(req), agreement)) return res.status(ACCESS_DENIED_STATUS).json({ success: false, error: 'Access denied' } as ApiResponse)
      res.json({ success: true, data: await database.getInvestmentsByAgreement(agreementId) } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch investments', 'payments.investments')
    }
  })

  // Get investments by user address
  router.get('/user-investments/:userAddress', async (req: Request, res: Response) => {
    try {
      const userAddress = req.params.userAddress
      if (!canReadAddress(viewerOf(req), userAddress)) return res.status(ACCESS_DENIED_STATUS).json({ success: false, error: 'Access denied' } as ApiResponse)
      res.json({ success: true, data: await database.getInvestmentsByUser(userAddress) } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch user investments', 'payments.investmentsByUser')
    }
  })

  // Get blockchain records for a user
  router.get('/blockchain-records', async (req: Request, res: Response) => {
    try {
      const userAddress = typeof req.query.userAddress === 'string' ? req.query.userAddress : ''
      if (!userAddress) return res.status(400).json({ success: false, error: 'userAddress is required' } as ApiResponse)
      if (!canReadAddress(viewerOf(req), userAddress)) return res.status(ACCESS_DENIED_STATUS).json({ success: false, error: 'Access denied' } as ApiResponse)
      const limit = parseLimit(req.query.limit, 20)
      if (limit === null) return invalidLimit(res)
      const payments = await database.getPaymentsWithBlockchainData({ producerAddress: userAddress, limit })
      res.json({ success: true, data: { records: payments, total: payments.length, userAddress } } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch blockchain records', 'payments.blockchainRecords')
    }
  })

  return router
}
