import type { batches } from '@prisma/client'

/**
 * What a batch exposes by default: the verifiable facts (audit hash, score, rule version, period,
 * ledger references). The canonical audit document is served only by its own route, and legacy
 * fields (HMAC signature, turbidity averages) are never sent.
 */
export interface BatchSummary {
  id: number
  agreement_id: number
  audit_hash: string
  score: number
  score_version: number | null
  validation_status: string
  period_id: number | null
  period_start: Date | null
  period_end: Date | null
  readings_count: number
  created_at: Date
  submitted_at: Date | null
  hcs_transaction_id: string | null
  hfs_file_id: string | null
  has_audit_document: boolean
  transaction_hash: string | null
}

export function toBatchSummary(batch: batches, transactionHash: string | null = null): BatchSummary {
  return {
    id: batch.id,
    agreement_id: batch.agreement_id,
    audit_hash: batch.audit_hash,
    score: batch.score,
    score_version: batch.score_version,
    validation_status: batch.validation_status,
    period_id: batch.period_id,
    period_start: batch.period_start,
    period_end: batch.period_end,
    readings_count: batch.readings_count,
    created_at: batch.created_at,
    submitted_at: batch.submitted_at,
    hcs_transaction_id: batch.hcs_transaction_id,
    hfs_file_id: batch.hfs_file_id,
    has_audit_document: batch.audit_document != null,
    transaction_hash: transactionHash
  }
}
