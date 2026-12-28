import express, { Request, Response } from 'express'
import { isIsoDate } from '../utils/isoDate'
import type { batches } from '@prisma/client'
import { PrismaDatabase } from '../services/orm/prismaDatabase'
import { HederaService } from '../services/hedera'
import { AuthMiddleware } from '../middleware/auth'
import { ScorePeriodOracle, ScorePeriodError, SCORE_RECONCILED, SCORE_SUBMITTED, type ScorePeriodErrorCode } from '../services/scorePeriod'
import type { ApiResponse } from '../types/index'
import { parseIdParam, parseLimit } from '../utils/params'
import { logServerError, sendServerError } from '../utils/serverError'
import { toBatchSummary } from './dto/batch'
import { ACCESS_DENIED_STATUS, canReadAddress, canReadAgreement, canReadGlobal, viewerOf } from '../middleware/agreementAccess'

const SCORE_PERIOD_STATUS: Record<ScorePeriodErrorCode, number> = {
  INVALID_PERIOD: 400, NOT_FOUND: 404, NOT_READY: 409, OVERLAP: 409, LEDGER: 502, LEDGER_MISMATCH: 409, OUTCOME_PENDING: 409,
  NOT_REOPENED: 409, PERIOD_MISMATCH: 409, NO_CHANGE: 409
}
// The per-period oracle logs the escrow submission with its transaction hash, either when it sent it or when
// it found a lost submission on the ledger (reconciled)
const SUBMITTED_ACTIONS = [SCORE_SUBMITTED, SCORE_RECONCILED]

// Average of the scores computed per period (0-100 with a rule version); null when there are none
function averagePeriodScore(list: batches[]): number | null {
  const scored = list.filter(b => b.score_version != null)
  if (scored.length === 0) return null
  return Math.round((scored.reduce((sum, b) => sum + b.score, 0) / scored.length) * 100) / 100
}

export default function oracleRoutes(
  database: PrismaDatabase,
  hederaService: HederaService,
  deps: { scorePeriod?: Pick<ScorePeriodOracle, 'scorePeriod' | 'previewPeriod'> } = {}
) {
  const router = express.Router()
  // The HCS service builds its client from the environment on import, so it is loaded on first use
  const scorePeriodOracle = deps.scorePeriod ?? new ScorePeriodOracle(
    database as any, () => hederaService.getEscrowService(), async () => (await import('../services/hcs')).getHcsService()
  )
  const authMiddleware = new AuthMiddleware(database)
  const requireManager = authMiddleware.requireRole('MANAGER')
  const denied = (res: Response) => res.status(ACCESS_DENIED_STATUS).json({ success: false, error: 'Access denied' } as ApiResponse)

  async function submissionHash(batchId: number): Promise<string | null> {
    for (const action of SUBMITTED_ACTIONS) {
      const hash = (await database.getOracleLogForBatchAction(batchId, action))?.transaction_hash
      if (hash) return hash
    }
    return null
  }
  const summaries = (list: batches[]) => Promise.all(list.map(async b => toBatchSummary(b, await submissionHash(b.id))))

  // Every oracle route requires an authenticated user; scoring requires MANAGER
  router.use(authMiddleware.authenticate)

  /**
   * POST /api/oracle/score-period (MANAGER)
   * Scores the agreement's station over [from, to] from stored measurements with the pilot rule and,
   * when there is a score, submits it to the escrow. No score: 200 with the report, nothing on-chain.
   */
  const scoreInput = (req: Request) => {
    const { agreementId, from, to, reopenPeriodId } = req.body ?? {}
    // Only a whole non-negative number names a period to score again; anything else is refused, never ignored
    const reopenOk = reopenPeriodId === undefined || (Number.isSafeInteger(reopenPeriodId) && reopenPeriodId >= 0)
    const ok = Number.isSafeInteger(agreementId) && agreementId >= 0 && isIsoDate(from) && isIsoDate(to) && reopenOk
    return ok ? { agreementId: agreementId as number, from: new Date(from), to: new Date(to), reopenPeriodId: reopenPeriodId as number | undefined } : null
  }
  const invalidPeriod = (res: Response) =>
    res.status(400).json({ success: false, error: 'agreementId (integer) and ISO from/to dates are required', data: { code: 'INVALID_PERIOD' } } as ApiResponse)
  // Refusals written for the user keep their message; ledger and unexpected failures are logged with a request id
  const scoreFailure = (res: Response, error: unknown) => {
    if (error instanceof ScorePeriodError && error.code !== 'LEDGER') {
      // guard-allow: error-leak ScorePeriodError messages other than LEDGER are written for the user (no internals)
      return res.status(SCORE_PERIOD_STATUS[error.code]).json({ success: false, error: error.message, data: { code: error.code } } as ApiResponse)
    }
    // LEDGER: the submission was refused or its outcome is unknown; the batch stays reserved and unsubmitted
    if (error instanceof ScorePeriodError) {
      return sendServerError(res, error, 'The escrow submission failed; check the period on the agreement before trying again', 'oracle.scorePeriod', SCORE_PERIOD_STATUS[error.code], { code: error.code })
    }
    return sendServerError(res, error, 'Failed to score period', 'oracle.scorePeriod', 500, { code: 'INTERNAL' })
  }

  /**
   * POST /api/oracle/score-period/preview (MANAGER)
   * The score of the period from stored measurements, free: no batch is reserved and nothing is sent. A route of
   * its own, so a backend without it answers 404 instead of treating a preview request as a paid submission.
   */
  router.post('/score-period/preview', requireManager, async (req: Request, res: Response) => {
    const input = scoreInput(req)
    if (!input) return invalidPeriod(res)
    try {
      res.json({ success: true, data: await scorePeriodOracle.previewPeriod(input.agreementId, input.from, input.to) } as ApiResponse)
    } catch (error) {
      scoreFailure(res, error)
    }
  })

  /**
   * POST /api/oracle/score-period (MANAGER)
   * Scores the agreement's station over [from, to] from stored measurements with the pilot rule and,
   * when there is a score, submits it to the escrow (paid by the oracle account). No score: 200 with the
   * report, nothing on-chain. A body that asks for a preview here is refused: previews have their own route.
   */
  router.post('/score-period', requireManager, async (req: Request, res: Response) => {
    const input = scoreInput(req)
    if (!input || (req.body as Record<string, unknown>).preview !== undefined) return invalidPeriod(res)
    try {
      // A failure that does not stop the submission (HCS publication) is logged under this request id
      const logFailure = (context: string, error: unknown) => { logServerError(res, context, error) }
      const outcome = input.reopenPeriodId === undefined
        ? await scorePeriodOracle.scorePeriod(input.agreementId, input.from, input.to, logFailure)
        : await scorePeriodOracle.scorePeriod(input.agreementId, input.from, input.to, logFailure, undefined, input.reopenPeriodId)
      res.status(outcome.status === 'submitted' ? 201 : 200).json({ success: true, data: outcome } as ApiResponse)
    } catch (error) {
      scoreFailure(res, error)
    }
  })

  // Scoring status of each agreement of a producer address
  router.get('/producer/:producerAddress/status', async (req: Request, res: Response) => {
    try {
      const producerAddress = req.params.producerAddress
      if (!canReadAddress(viewerOf(req), producerAddress)) return denied(res)
      const agreements = await database.getAgreementsByProducer(producerAddress)
      const contracts = await Promise.all(agreements.map(async agreement => {
        const list = await database.getBatchesByAgreement(agreement.id, 10)
        return {
          agreementId: agreement.id,
          agreementHash: agreement.agreement_hash,
          producerName: agreement.producer_name,
          hectares: agreement.hectares,
          stationCode: agreement.station_code,
          isActive: agreement.is_active,
          createdAt: agreement.created_at,
          oracleStatus: {
            totalBatches: list.length,
            pendingBatches: list.filter(b => b.validation_status !== 'submitted').length,
            submittedBatches: list.filter(b => b.validation_status === 'submitted').length,
            averageScore: averagePeriodScore(list),
            lastActivity: list[0]?.created_at ?? null,
            recentBatches: await summaries(list.slice(0, 5))
          }
        }
      }))
      const all = contracts.flatMap(c => c.oracleStatus.recentBatches)
      const scored = contracts.filter(c => c.oracleStatus.averageScore != null)
      res.json({
        success: true,
        data: {
          producerAddress,
          totalAgreements: agreements.length,
          contracts,
          summary: {
            totalBatches: contracts.reduce((n, c) => n + c.oracleStatus.totalBatches, 0),
            pendingBatches: contracts.reduce((n, c) => n + c.oracleStatus.pendingBatches, 0),
            submittedBatches: contracts.reduce((n, c) => n + c.oracleStatus.submittedBatches, 0),
            averageScore: scored.length > 0
              ? Math.round((scored.reduce((n, c) => n + c.oracleStatus.averageScore!, 0) / scored.length) * 100) / 100
              : null,
            lastActivity: all.reduce<Date | null>((latest, b) => (!latest || b.created_at > latest ? b.created_at : latest), null)
          }
        }
      } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch producer oracle status', 'oracle.producerStatus')
    }
  })

  // Scoring status of one agreement, with its recent batches and their logs
  router.get('/contract/:agreementId/status', async (req: Request, res: Response) => {
    try {
      const agreementId = parseIdParam(req.params.agreementId)
      if (agreementId === null) return res.status(400).json({ success: false, error: 'Invalid agreement ID' } as ApiResponse)
      const agreement = await database.getAgreement(agreementId)
      if (!agreement) return res.status(404).json({ success: false, error: 'Agreement not found' } as ApiResponse)
      if (!canReadAgreement(viewerOf(req), agreement)) return denied(res)

      const list = await database.getBatchesByAgreement(agreementId, 50)
      const recent = list.slice(0, 10)
      const logs = (await Promise.all(recent.map(b => database.getOracleLogsByBatch(b.id)))).flat()
        .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
      res.json({
        success: true,
        data: {
          agreement: {
            id: agreement.id,
            agreementHash: agreement.agreement_hash,
            producerName: agreement.producer_name,
            producerAddress: agreement.producer_address,
            hectares: agreement.hectares,
            stationCode: agreement.station_code,
            isActive: agreement.is_active,
            createdAt: agreement.created_at
          },
          oracleStatus: {
            totalBatches: list.length,
            pendingBatches: list.filter(b => b.validation_status !== 'submitted').length,
            submittedBatches: list.filter(b => b.validation_status === 'submitted').length,
            averageScore: averagePeriodScore(list),
            lastActivity: list[0]?.created_at ?? null,
            recentBatches: await summaries(recent),
            recentLogs: logs.slice(0, 20).map(log => ({
              id: log.id,
              batchId: log.batch_id,
              action: log.action,
              details: log.details,
              timestamp: log.timestamp,
              transactionHash: log.transaction_hash
            }))
          }
        }
      } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch contract oracle status', 'oracle.contractStatus')
    }
  })

  router.get('/contract/:agreementId/batches', async (req: Request, res: Response) => {
    try {
      const agreementId = parseIdParam(req.params.agreementId)
      const limit = parseLimit(req.query.limit, 50)
      if (agreementId === null || limit === null) return res.status(400).json({ success: false, error: 'Invalid agreement ID or limit' } as ApiResponse)
      const agreement = await database.getAgreement(agreementId)
      if (!agreement) return res.status(404).json({ success: false, error: 'Agreement not found' } as ApiResponse)
      if (!canReadAgreement(viewerOf(req), agreement)) return denied(res)
      const batchList = await summaries(await database.getBatchesByAgreement(agreementId, limit))
      res.json({ success: true, data: { agreementId, totalBatches: batchList.length, batches: batchList } } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch contract batches', 'oracle.contractBatches')
    }
  })

  router.get('/batch/:batchId', async (req: Request, res: Response) => {
    try {
      const batchId = parseIdParam(req.params.batchId)
      if (batchId === null) return res.status(400).json({ success: false, error: 'Invalid batch ID' } as ApiResponse)
      const batch = await database.getBatch(batchId)
      if (!batch) return res.status(404).json({ success: false, error: 'Batch not found' } as ApiResponse)
      const agreement = await database.getAgreement(batch.agreement_id)
      if (!agreement || !canReadAgreement(viewerOf(req), agreement)) return denied(res)
      const logs = await database.getOracleLogsByBatch(batchId)
      const hash = logs.find(l => SUBMITTED_ACTIONS.includes(l.action) && l.transaction_hash)?.transaction_hash ?? null
      res.json({ success: true, data: { batch: toBatchSummary(batch, hash), logs } } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch batch', 'oracle.batch')
    }
  })

  // The canonical audit document of a batch (its SHA-256 is the batch audit_hash), same access rule
  router.get('/batch/:batchId/audit-document', async (req: Request, res: Response) => {
    try {
      const batchId = parseIdParam(req.params.batchId)
      if (batchId === null) return res.status(400).json({ success: false, error: 'Invalid batch ID' } as ApiResponse)
      const batch = await database.getBatch(batchId)
      if (!batch) return res.status(404).json({ success: false, error: 'Batch not found' } as ApiResponse)
      const agreement = await database.getAgreement(batch.agreement_id)
      if (!agreement || !canReadAgreement(viewerOf(req), agreement)) return denied(res)
      if (batch.audit_document == null) return res.status(404).json({ success: false, error: 'This batch has no audit document' } as ApiResponse)
      res.json({ success: true, data: { batchId, auditHash: batch.audit_hash, document: batch.audit_document } } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch the audit document', 'oracle.auditDocument')
    }
  })

  router.get('/batches/agreement/:agreementId', async (req: Request, res: Response) => {
    try {
      const agreementId = parseIdParam(req.params.agreementId)
      const limit = parseLimit(req.query.limit, 50)
      if (agreementId === null || limit === null) return res.status(400).json({ success: false, error: 'Invalid agreement ID or limit' } as ApiResponse)
      const agreement = await database.getAgreement(agreementId)
      if (!agreement) return res.status(404).json({ success: false, error: 'Agreement not found' } as ApiResponse)
      if (!canReadAgreement(viewerOf(req), agreement)) return denied(res)
      res.json({ success: true, data: await summaries(await database.getBatchesByAgreement(agreementId, limit)) } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch batches', 'oracle.batchesByAgreement')
    }
  })

  router.get('/logs', async (req: Request, res: Response) => {
    try {
      if (!canReadGlobal(viewerOf(req))) return denied(res)
      const limit = parseLimit(req.query.limit, 100)
      if (limit === null) return res.status(400).json({ success: false, error: 'limit must be a positive integer' } as ApiResponse)
      res.json({ success: true, data: await database.getRecentOracleLogs(limit) } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch oracle logs', 'oracle.logs')
    }
  })

  router.get('/stats', async (req: Request, res: Response) => {
    try {
      if (!canReadGlobal(viewerOf(req))) return denied(res)
      const pendingBatches = await database.getPendingBatches()
      const recentLogs = await database.getRecentOracleLogs(50)
      res.json({
        success: true,
        data: {
          pendingBatches: pendingBatches.length,
          recentSubmissions: recentLogs.filter(log => SUBMITTED_ACTIONS.includes(log.action)).length,
          lastActivity: recentLogs[0]?.timestamp ?? null
        }
      } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch oracle statistics', 'oracle.stats')
    }
  })

  return router
}
