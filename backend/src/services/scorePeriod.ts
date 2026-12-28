import crypto from 'crypto'
import { computeScore, type Measurement } from '../score/engine'
import { canonicalJson } from './certificate'
import { PILOT_RULE } from '../score/rules'
import type { ScoreRule } from '../score/rule'
import type { EscrowService } from './escrow'
import type { HederaConsensusService } from './hcs'

// LEDGER_MISMATCH: the on-chain period carries another audit hash than the stored batch (never resent)
// OUTCOME_PENDING: an earlier submission of the same batch may still land; nothing is resent until it is known
// NOT_REOPENED: the period is not in the Reopened state on-chain; PERIOD_MISMATCH: the dates or period id are not those of a
// period of this agreement; NO_CHANGE: the new measurements give the audit hash the contract already holds
export type ScorePeriodErrorCode = 'INVALID_PERIOD' | 'NOT_FOUND' | 'NOT_READY' | 'OVERLAP' | 'LEDGER' | 'LEDGER_MISMATCH' | 'OUTCOME_PENDING'
  | 'NOT_REOPENED' | 'PERIOD_MISMATCH' | 'NO_CHANGE'

export class ScorePeriodError extends Error {
  constructor(public readonly code: ScorePeriodErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'ScorePeriodError'
  }
}

interface ScorePeriodDatabase {
  getAgreement(id: number): Promise<any>
  getMeasurements(stationCode: string, from: Date, to: Date): Promise<any[]>
  reserveScoreBatch(data: {
    agreementId: number; auditHash: string; score: number; readingsCount: number
    periodStart: Date; periodEnd: Date; scoreVersion: number; auditDocument: string; reopenPeriodId?: number
  }): Promise<{ batchId: number; resumed: boolean } | { overlap: number } | { unchanged: number }>
  getBatchOfPeriod(agreementId: number, periodId: number): Promise<{ period_start: Date | string | null; period_end: Date | string | null } | null>
  updateBatchStatus(batchId: number, status: string, submittedAt?: Date, periodId?: number): Promise<void>
  createOracleLog(data: { batchId: number; action: string; details?: string; transactionHash?: string }): Promise<number>
  getOracleLogForBatchAction(batchId: number, action: string): Promise<{ details: string | null } | null>
  attachBatchLedgerReferences(batchId: number, info: { hcsTransactionId?: string | null }): Promise<void>
}

type AuditPublisher = Pick<HederaConsensusService, 'publishAuditRecord'>
type EscrowPort = Pick<EscrowService, 'submitBatch' | 'getPeriod' | 'transactionOutcome'>

/** Where a failure that does not stop the request is recorded (the route logs it with the request id). */
export type FailureLog = (context: string, error: unknown) => void

// Oracle log actions of one submission: the transaction id before sending, then the outcome
export const SCORE_PREPARED = 'score_period_prepared'
export const SCORE_SUBMITTED = 'score_period_submitted'
export const SCORE_RECONCILED = 'score_period_reconciled'

// A Hedera transaction can reach consensus only inside its valid window (SDK default 120 s, docs.hedera.com
// "transaction valid duration"); past this margin, one not on the Mirror Node will never execute.
export const SUBMISSION_SETTLE_SECONDS = 180

const SDK_TRANSACTION_ID = /^\d+\.\d+\.\d+@(\d+)\.\d{1,9}$/

/**
 * Scores an agreement's monitoring station over a period from stored measurements and submits the
 * result to the escrow. The audit document lists every measurement used (with its source record),
 * the rule and the result; its SHA-256 is the on-chain audit hash, so anyone can recompute it.
 */
export class ScorePeriodOracle {
  constructor(
    private readonly database: ScorePeriodDatabase,
    private readonly escrow: () => EscrowPort,
    private readonly audit: () => Promise<AuditPublisher>,
    private readonly rule: ScoreRule = PILOT_RULE
  ) {}

  /**
   * Computes the score of a period from the stored measurements without reserving a batch or touching the
   * ledger: the free preview the manager reads before paying for the submission. Same checks and the same
   * computation as scorePeriod, so the preview and the submitted score cannot differ for the same data.
   */
  async previewPeriod(agreementId: number, from: Date, to: Date) {
    const { result, rows } = await this.compute(agreementId, from, to)
    return { status: 'preview' as const, measurements: rows.length, report: result }
  }

  private async compute(agreementId: number, from: Date, to: Date) {
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
      throw new ScorePeriodError('INVALID_PERIOD', 'from and to must be valid dates with from <= to')
    }
    const agreement = await this.database.getAgreement(agreementId)
    if (!agreement) throw new ScorePeriodError('NOT_FOUND', 'Agreement not found')
    // On-chain IDs start at 0, so only null means "not linked"
    if (!agreement.station_code || agreement.blockchain_id == null) {
      throw new ScorePeriodError('NOT_READY', 'The agreement needs a monitoring station and an on-chain link')
    }

    const rows = await this.database.getMeasurements(agreement.station_code, from, to)
    const measurements: Measurement[] = rows.map(r => ({
      parameter: r.parameter, value: r.value, unit: r.unit, qualifier: r.qualifier,
      station: r.station_code, sampledAt: new Date(r.sampled_at).toISOString()
    }))
    const result = computeScore(measurements, this.rule)
    return { agreement, rows, result }
  }

  /**
   * logFailure records failures that do not stop the submission (the HCS publication); the route passes
   * one bound to the request id. now() is injectable for the settle-window tests.
   */
  async scorePeriod(agreementId: number, from: Date, to: Date, logFailure: FailureLog, now: () => number = Date.now, reopenPeriodId?: number) {
    const { agreement, rows, result } = await this.compute(agreementId, from, to)
    if (result.status !== 'scored' || result.score === null || result.onchainScore === null) {
      return { status: 'no_score' as const, report: result }
    }

    // Measurements sorted by source record so the document does not depend on query order
    const used = rows
      .map(r => ({
        ref: `${r.source}:${r.source_ref}`, parameter: r.parameter, value: r.value, unit: r.unit,
        qualifier: r.qualifier, sampledAt: new Date(r.sampled_at).toISOString()
      }))
      .sort((a, b) => (a.ref + a.parameter < b.ref + b.parameter ? -1 : a.ref + a.parameter > b.ref + b.parameter ? 1 : 0))
    // A reopened period is scored again under its own on-chain id: same period, same dates, a new audit hash
    if (reopenPeriodId !== undefined) await this.checkReopened(agreement.blockchain_id, agreement.id, reopenPeriodId, from, to)
    const auditDocument = canonicalJson({
      type: 'wata-score-period',
      agreementId,
      onchainAgreementId: agreement.blockchain_id,
      station: agreement.station_code,
      period: { from: from.toISOString(), to: to.toISOString() },
      rule: this.rule,
      measurements: used,
      result
    })
    const auditHash = crypto.createHash('sha256').update(auditDocument).digest('hex')

    const reservation = await this.database.reserveScoreBatch({
      agreementId, auditHash, score: result.score, readingsCount: rows.length,
      periodStart: from, periodEnd: to, scoreVersion: this.rule.version, auditDocument,
      ...(reopenPeriodId !== undefined ? { reopenPeriodId } : {})
    })
    if ('overlap' in reservation) {
      throw new ScorePeriodError('OVERLAP', `The period overlaps batch ${reservation.overlap} of this agreement`)
    }
    if ('unchanged' in reservation) {
      throw new ScorePeriodError('NO_CHANGE', `The measurements give the same audit hash as batch ${reservation.unchanged}, which the contract already holds: add or correct measurements before scoring the period again`)
    }
    const batchId = reservation.batchId
    // The batch is the on-chain period, except when the period is the one the manager reopened
    const periodId = reopenPeriodId ?? batchId

    const escrow = this.escrow()
    let submission: { transactionId: string | null; transactionHash: string | null; state: string }
    let reconciled = false
    // A batch reserved before (resumed) may already be on-chain with its outcome lost:
    // reconcile it from the ledger first and never resend blindly.
    const known = reservation.resumed ? await this.reconcile(escrow, agreement.blockchain_id, periodId, batchId, auditHash, now) : null
    if (known) {
      submission = known
      reconciled = true
    } else {
      try {
        submission = await escrow.submitBatch({
          agreementId: agreement.blockchain_id, periodId, auditHash, score: result.onchainScore, scoreVersion: this.rule.version
        }, async transactionId => {
          // Recorded before sending: a lost outcome can then be found on the ledger by this id
          await this.database.createOracleLog({ batchId, action: SCORE_PREPARED, details: JSON.stringify({ transactionId }) })
        })
      } catch (error) {
        // The batch stays unsubmitted; a retry reconciles the prepared transaction before sending again
        throw new ScorePeriodError('LEDGER', 'Escrow submission failed', error)
      }
    }

    await this.database.updateBatchStatus(batchId, 'submitted', new Date(), periodId)
    await this.database.createOracleLog({
      batchId,
      action: reconciled ? SCORE_RECONCILED : SCORE_SUBMITTED,
      details: JSON.stringify({ transactionId: submission.transactionId, periodId, onchainState: submission.state, ruleVersion: this.rule.version }),
      transactionHash: submission.transactionHash ?? undefined
    })

    let hcsTransactionId: string | undefined
    try {
      hcsTransactionId = await (await this.audit()).publishAuditRecord({
        agreementId: String(agreementId),
        batchId,
        auditHash,
        score: result.score,
        timestamp: new Date().toISOString(),
        transactionHash: submission.transactionHash ?? submission.transactionId ?? auditHash,
        producerAddress: agreement.producer_address
      })
      await this.database.attachBatchLedgerReferences(batchId, { hcsTransactionId })
    } catch (error) {
      // The submission is final on-chain; a failed publication never undoes it. It is recorded with the
      // request id and the answer says hcsPublished: false, so it can be published again.
      logFailure(`oracle.scorePeriod.hcs batch ${batchId}`, error)
    }

    return {
      status: 'submitted' as const,
      batchId, periodId, auditHash, onchainScore: result.onchainScore, onchainState: submission.state,
      transactionId: submission.transactionId, transactionHash: submission.transactionHash, hcsTransactionId,
      hcsPublished: hcsTransactionId !== undefined, reconciled, report: result
    }
  }

  private async checkReopened(onchainAgreementId: number, agreementId: number, periodId: number, from: Date, to: Date) {
    let state: string
    try {
      state = (await this.escrow().getPeriod(onchainAgreementId, periodId)).state
    } catch (error) {
      throw new ScorePeriodError('LEDGER', 'Reading the period on the ledger failed; nothing was reserved', error)
    }
    if (state !== 'Reopened') throw new ScorePeriodError('NOT_REOPENED', `Period ${periodId} is ${state} on-chain: only a period the manager reopened can be scored again`)
    const earlier = await this.database.getBatchOfPeriod(agreementId, periodId)
    const same = (a: Date | string | null | undefined, b: Date) => a != null && new Date(a).getTime() === b.getTime()
    if (!earlier || !same(earlier.period_start, from) || !same(earlier.period_end, to)) {
      throw new ScorePeriodError('PERIOD_MISMATCH', `Period ${periodId} was scored over other dates: a reopened period is scored again over the same dates`)
    }
  }

  /**
   * State of a resumed batch on the ledger. Returns the submission when the period already carries this
   * audit hash; null when it is certainly not on-chain (safe to send); throws when the period holds another
   * hash, or when an earlier transaction may still reach consensus.
   */
  private async reconcile(escrow: EscrowPort, onchainAgreementId: number, periodId: number, batchId: number, auditHash: string, now: () => number) {
    let prepared: string | null = null
    const log = await this.database.getOracleLogForBatchAction(batchId, SCORE_PREPARED)
    if (log?.details) {
      const parsed = JSON.parse(log.details) as { transactionId?: unknown }
      if (typeof parsed.transactionId === 'string') prepared = parsed.transactionId
    }
    let transactionHash: string | null = null
    try {
      if (prepared) {
        const outcome = await escrow.transactionOutcome(prepared)
        if (outcome.status === 'success') transactionHash = outcome.transactionHash
        if (outcome.status === 'not_found') {
          const validStart = Number(SDK_TRANSACTION_ID.exec(prepared)?.[1] ?? NaN)
          if (!Number.isFinite(validStart) || now() / 1000 < validStart + SUBMISSION_SETTLE_SECONDS) {
            throw new ScorePeriodError('OUTCOME_PENDING', `The earlier submission of this period (${prepared}) may still reach consensus; try again in a few minutes`)
          }
        }
      }
      const period = await escrow.getPeriod(onchainAgreementId, periodId)
      // None: never submitted. Reopened with another hash: the period still holds the score the manager reopened
      if (period.state === 'None' || (period.state === 'Reopened' && period.auditHash.toLowerCase() !== auditHash.toLowerCase())) return null
      if (period.auditHash.toLowerCase() !== auditHash.toLowerCase()) {
        throw new ScorePeriodError('LEDGER_MISMATCH', `Period ${periodId} on-chain carries another audit hash than batch ${batchId}`)
      }
      return { transactionId: prepared, transactionHash, state: period.state }
    } catch (error) {
      if (error instanceof ScorePeriodError) throw error
      throw new ScorePeriodError('LEDGER', 'Reading the period on the ledger failed; nothing was sent', error)
    }
  }
}
