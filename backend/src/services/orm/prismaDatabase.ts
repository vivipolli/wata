import { PrismaClient } from '@prisma/client'
import type { MeasurementInput } from '../../score/measurements'
import { isUniqueViolation } from '../../utils/prismaErrors'
import { WalletAddressError } from '../walletAddress'

declare global {
  // eslint-disable-next-line no-var
  var prisma: PrismaClient | undefined
}

const getPrismaClient = () => {
  if (process.env.NODE_ENV === 'test') {
    return new PrismaClient({
      datasources: {
        db: {
          url: process.env.DATABASE_URL
        }
      }
    })
  }
  
  return globalThis.prisma || new PrismaClient()
}
import type {
  Prisma,
  agreements,
  payments,
  batches,
  oracle_logs,
  investments,
  users
} from '@prisma/client'

export interface AgreementData {
  agreementHash: string
  producerName: string
  producerAddress: string
  baseValue: number
  hectares: number
  locationLat?: number
  locationLng?: number
  durationDays?: number
  // Escrow v3 terms: decimal string in the contract's native unit, threshold 1-100
  periodAmount?: string | null
  scoreThreshold?: number | null
  // Periods the agreement may open (escrow v3.2, 1 to 1000)
  periodCount?: number | null
  governanceMode?: 'AUTO' | 'HYBRID'
  stationCode?: string | null
  // Funder the admin fixes on-chain in createAgreement; link-onchain requires the chain to match it
  funderAddress?: string | null
}

export interface PaymentData {
  agreementId: number
  batchId?: number | null
  // Decimal string in the contract's native unit
  amount: string
  transactionHash?: string | null
  // deferred: released on-chain, payout held by the contract for the producer to withdraw
  status: 'pending' | 'processing' | 'completed' | 'deferred' | 'failed'
  auditHash?: string | null
  score?: number | null
  hcsTransactionId?: string | null
  hfsFileId?: string | null
  investorAddress?: string | null
  periodId?: number | null
  transactionId?: string | null
  onchainState?: string | null
}

export interface OracleLogData {
  batchId: number
  action: string
  details?: string | null
  oracleAddress?: string | null
  transactionHash?: string | null
}

export interface UserData {
  email: string
  name: string
  password: string
  role: string
  address?: string | null
  // Only trusted code (seed and local scripts that hold the account key) sets this; HTTP never does
  addressVerifiedAt?: Date | null
  isActive: boolean
  lastLogin?: Date | null
  createdAt?: Date
}

type UserSummary = Pick<users, 'id' | 'email' | 'name' | 'role' | 'address' | 'is_active' | 'last_login' | 'created_at'>

export class PrismaDatabase {
  private prisma: PrismaClient

  constructor() {
    this.prisma = getPrismaClient()
  }

  // Health probe: a trivial query that fails when the database is unreachable or broken.
  async ping(): Promise<void> {
    await this.prisma.$queryRaw`SELECT 1`
  }

  async initialize(): Promise<void> {
    await this.prisma.$queryRaw`SELECT 1`
  }

  async createAgreement(data: AgreementData): Promise<number> {
    const agreement = await this.prisma.agreements.create({
      data: {
        agreement_hash: data.agreementHash,
        producer_name: data.producerName,
        producer_address: data.producerAddress,
        base_value: data.baseValue,
        hectares: data.hectares,
        location_lat: data.locationLat ?? null,
        location_lng: data.locationLng ?? null,
        duration_days: data.durationDays ?? null,
        period_amount: data.periodAmount ?? null,
        score_threshold: data.scoreThreshold ?? null,
        period_count: data.periodCount ?? null,
        governance_mode: data.governanceMode ?? 'AUTO',
        station_code: data.stationCode ?? null,
        investor_address: data.funderAddress ?? null
      }
    })
    return agreement.id
  }

  async getAgreement(id: number): Promise<agreements | null> {
    return this.prisma.agreements.findUnique({ where: { id } })
  }

  async getAgreementByHash(agreementHash: string): Promise<agreements | null> {
    return this.prisma.agreements.findUnique({ where: { agreement_hash: agreementHash } })
  }

  async updateAgreementBlockchainId(id: number, blockchainId: number): Promise<void> {
    await this.prisma.agreements.update({
      where: { id },
      data: { blockchain_id: blockchainId }
    })
  }

  /**
   * Links a local agreement to its on-chain agreement. Only an unlinked agreement can be linked;
   * returns false otherwise. A second link to the same on-chain ID fails on the unique index.
   */
  async linkAgreementOnchain(id: number, blockchainId: number, transactionId?: string | null): Promise<boolean> {
    const { count } = await this.prisma.agreements.updateMany({
      where: { id, blockchain_id: null },
      data: { blockchain_id: blockchainId, transaction_id: transactionId ?? undefined }
    })
    return count === 1
  }

  /** Funder of a linked agreement, copied from the chain after the admin changed it (setFunder). */
  async updateAgreementFunder(id: number, funderAddress: string): Promise<void> {
    await this.prisma.agreements.update({ where: { id }, data: { investor_address: funderAddress.toLowerCase() } })
  }

  async updateAgreementTransactionId(id: number, transactionId: string): Promise<void> {
    await this.prisma.agreements.update({
      where: { id },
      data: { transaction_id: transactionId }
    })
  }

  async getAllAgreements(): Promise<agreements[]> {
    return this.prisma.agreements.findMany({
      where: { is_active: true },
      orderBy: { created_at: 'desc' }
    })
  }

  async getAgreementsByProducer(producerAddress: string): Promise<agreements[]> {
    return this.prisma.agreements.findMany({
      where: { producer_address: producerAddress, is_active: true },
      orderBy: { created_at: 'desc' }
    })
  }

  async createPayment(data: PaymentData): Promise<number> {
    const payment = await this.prisma.payments.create({
      data: {
        agreement_id: data.agreementId,
        batch_id: data.batchId ?? null,
        amount: data.amount,
        transaction_hash: data.transactionHash ?? null,
        status: data.status,
        audit_hash: data.auditHash ?? null,
        score: data.score ?? null,
        hcs_transaction_id: data.hcsTransactionId ?? null,
        hfs_file_id: data.hfsFileId ?? null,
        investor_address: data.investorAddress ?? null,
        period_id: data.periodId ?? null,
        transaction_id: data.transactionId ?? null,
        onchain_state: data.onchainState ?? null
      }
    })
    return payment.id
  }

  /** Moves a pending or failed payment to 'processing'. Returns false if another request got there first. */
  async claimPaymentForRelease(paymentId: number): Promise<boolean> {
    const { count } = await this.prisma.payments.updateMany({
      where: { id: paymentId, status: { in: ['pending', 'failed'] } },
      data: { status: 'processing' }
    })
    return count === 1
  }

  /** Stores the release transaction id before it is sent; only on a payment that is being processed. */
  async setPaymentTransactionId(paymentId: number, transactionId: string): Promise<boolean> {
    const { count } = await this.prisma.payments.updateMany({
      where: { id: paymentId, status: 'processing' },
      data: { transaction_id: transactionId }
    })
    return count === 1
  }

  /** Payments whose release outcome may be missing: processing, or failed with a transaction id. */
  async getPaymentsToReconcile(): Promise<payments[]> {
    return this.prisma.payments.findMany({
      where: { OR: [{ status: 'processing' }, { status: 'failed', transaction_id: { not: null } }] },
      orderBy: { created_at: 'asc' }
    })
  }

  /**
   * Records the ledger outcome of a release. Applies only while the payment is still in fromStatus
   * and, when given, still bound to expectedTransactionId (a retry may have replaced it).
   */
  async recordPaymentRelease(
    paymentId: number,
    outcome: { status: 'completed' | 'deferred'; transactionId: string; transactionHash: string; onchainState: string },
    fromStatus: 'processing' | 'failed' = 'processing',
    expectedTransactionId?: string
  ): Promise<void> {
    await this.prisma.payments.updateMany({
      where: { id: paymentId, status: fromStatus, ...(expectedTransactionId !== undefined ? { transaction_id: expectedTransactionId } : {}) },
      data: {
        status: outcome.status,
        transaction_id: outcome.transactionId,
        transaction_hash: outcome.transactionHash,
        onchain_state: outcome.onchainState,
        processed_at: new Date()
      }
    })
  }

  async attachPaymentHcs(paymentId: number, hcsTransactionId: string): Promise<void> {
    await this.prisma.payments.update({ where: { id: paymentId }, data: { hcs_transaction_id: hcsTransactionId } })
  }

  /** Marks a payment that is being processed as failed, so it can be retried; optionally only if still bound to expectedTransactionId. */
  async markPaymentFailed(paymentId: number, expectedTransactionId?: string | null): Promise<void> {
    await this.prisma.payments.updateMany({
      where: { id: paymentId, status: 'processing', ...(expectedTransactionId !== undefined ? { transaction_id: expectedTransactionId } : {}) },
      data: { status: 'failed' }
    })
  }

  async updatePaymentStatus(paymentId: number, status: string, transactionHash?: string): Promise<void> {
    await this.prisma.payments.update({
      where: { id: paymentId },
      data: {
        status,
        transaction_hash: transactionHash ?? undefined,
        processed_at: status === 'completed' ? new Date() : undefined
      }
    })
  }

  async getPaymentsByAgreement(agreementId: number): Promise<payments[]> {
    return this.prisma.payments.findMany({
      where: { agreement_id: agreementId },
      orderBy: { created_at: 'desc' }
    })
  }

  async getPendingPayments(): Promise<payments[]> {
    return this.prisma.payments.findMany({
      where: { status: 'pending' },
      orderBy: { created_at: 'asc' }
    })
  }

  async getPayment(paymentId: number): Promise<payments | null> {
    return this.prisma.payments.findUnique({ where: { id: paymentId } })
  }

  async getPaymentHistory(params: { limit: number; status?: string }): Promise<payments[]> {
    const { limit, status } = params
    return this.prisma.payments.findMany({
      where: status ? { status } : undefined,
      orderBy: { created_at: 'desc' },
      take: limit
    })
  }

  async getPaymentsByProducerAddress(params: { producerAddress: string; limit: number; status?: string }): Promise<payments[]> {
    const { producerAddress, limit, status } = params
    return this.prisma.payments.findMany({
      where: {
        agreement: {
          producer_address: producerAddress
        },
        ...(status ? { status } : {})
      },
      include: { agreement: true },
      orderBy: { created_at: 'desc' },
      take: limit
    })
  }

  async getPaymentsWithBlockchainData(params: { producerAddress: string; limit: number }): Promise<payments[]> {
    const { producerAddress, limit } = params
    return this.prisma.payments.findMany({
      where: {
        agreement: {
          producer_address: producerAddress
        },
        audit_hash: { not: null }
      },
      include: { agreement: true },
      orderBy: { created_at: 'desc' },
      take: limit
    })
  }

  async reserveScoreBatch(data: {
    agreementId: number; auditHash: string; score: number; readingsCount: number
    periodStart: Date; periodEnd: Date; scoreVersion: number; auditDocument: string
    // On-chain period the manager reopened: the batch that scored it is not an overlap, the new score replaces it
    reopenPeriodId?: number
  }): Promise<{ batchId: number; resumed: boolean } | { overlap: number } | { unchanged: number }> {
    return this.prisma.$transaction(async tx => {
      const reopen = data.reopenPeriodId
      const candidates = await tx.batches.findMany({
        where: {
          agreement_id: data.agreementId, period_start: { lte: data.periodEnd }, period_end: { gte: data.periodStart },
          // period_id is null until a batch is submitted: a plain "not equal" would drop those rows
          ...(reopen !== undefined ? { OR: [{ period_id: null }, { period_id: { not: reopen } }] } : {})
        },
        orderBy: { id: 'asc' }
      })
      // A submitted batch always wins: resuming a pending one next to it would open a second period over the same dates
      const overlapping = candidates.find(b => b.validation_status === 'submitted') ?? candidates[0]
      if (reopen !== undefined) {
        // The contract never takes an audit hash twice: the same hash means the measurements did not change
        const sameHash = await tx.batches.findUnique({ where: { audit_hash: data.auditHash } })
        if (sameHash && sameHash.agreement_id === data.agreementId && sameHash.period_id === reopen) return { unchanged: sameHash.id }
      }
      if (overlapping) {
        const resumable = overlapping.audit_hash === data.auditHash && overlapping.validation_status !== 'submitted'
        return resumable ? { batchId: overlapping.id, resumed: true } : { overlap: overlapping.id }
      }
      const batch = await tx.batches.create({
        data: {
          agreement_id: data.agreementId,
          audit_hash: data.auditHash,
          score: data.score,
          readings_count: data.readingsCount,
          validation_status: 'validated',
          period_start: data.periodStart,
          period_end: data.periodEnd,
          score_version: data.scoreVersion,
          audit_document: data.auditDocument
        }
      })
      return { batchId: batch.id, resumed: false }
    })
  }

  /** The most recent batch submitted to an on-chain period of the agreement. */
  async getBatchOfPeriod(agreementId: number, periodId: number): Promise<batches | null> {
    return this.prisma.batches.findFirst({ where: { agreement_id: agreementId, period_id: periodId }, orderBy: { id: 'desc' } })
  }

  async attachBatchLedgerReferences(batchId: number, info: { hfsFileId?: string | null; hcsTransactionId?: string | null }): Promise<void> {
    await this.prisma.batches.update({
      where: { id: batchId },
      data: {
        hfs_file_id: info.hfsFileId ?? undefined,
        hcs_transaction_id: info.hcsTransactionId ?? undefined
      }
    })
  }

  async getBatch(batchId: number): Promise<batches | null> {
    return this.prisma.batches.findUnique({ where: { id: batchId } })
  }

  async getBatchByAuditHash(auditHash: string): Promise<batches | null> {
    return this.prisma.batches.findUnique({ where: { audit_hash: auditHash } })
  }

  async getBatchesByAgreement(agreementId: number, limit = 50): Promise<batches[]> {
    return this.prisma.batches.findMany({
      where: { agreement_id: agreementId },
      orderBy: { created_at: 'desc' },
      take: limit
    })
  }

  async updateBatchStatus(batchId: number, status: string, submittedAt?: Date, periodId?: number): Promise<void> {
    await this.prisma.batches.update({
      where: { id: batchId },
      data: {
        validation_status: status,
        submitted_at: submittedAt ?? undefined,
        period_id: periodId ?? undefined
      }
    })
  }

  // Batches scored but not yet submitted to the escrow (the per-period oracle stores them as 'validated')
  async getPendingBatches(): Promise<batches[]> {
    return this.prisma.batches.findMany({
      where: { validation_status: { not: 'submitted' } },
      orderBy: { created_at: 'asc' }
    })
  }

  async createOracleLog(data: OracleLogData): Promise<number> {
    const log = await this.prisma.oracle_logs.create({
      data: {
        batch_id: data.batchId,
        action: data.action,
        details: data.details ?? null,
        oracle_address: data.oracleAddress ?? null,
        transaction_hash: data.transactionHash ?? null
      }
    })
    return log.id
  }

  async getOracleLogsByBatch(batchId: number): Promise<oracle_logs[]> {
    return this.prisma.oracle_logs.findMany({
      where: { batch_id: batchId },
      orderBy: { timestamp: 'desc' }
    })
  }

  async getRecentOracleLogs(limit = 100): Promise<oracle_logs[]> {
    return this.prisma.oracle_logs.findMany({
      orderBy: { timestamp: 'desc' },
      take: limit
    })
  }

  async getOracleLogForBatchAction(batchId: number, action: string): Promise<oracle_logs | null> {
    return this.prisma.oracle_logs.findFirst({
      where: { batch_id: batchId, action },
      orderBy: { timestamp: 'desc' }
    })
  }

  async createInvestment(data: { agreementId: number; investorAddress: string; amount: string; transactionId?: string | null; transactionHash?: string | null; status?: string }): Promise<number> {
    const investment = await this.prisma.investments.create({
      data: {
        agreement_id: data.agreementId,
        investor_address: data.investorAddress,
        amount: data.amount,
        transaction_id: data.transactionId ?? null,
        transaction_hash: data.transactionHash ?? null,
        status: data.status ?? undefined
      }
    })
    return investment.id
  }

  async getInvestmentsByAgreement(agreementId: number): Promise<investments[]> {
    return this.prisma.investments.findMany({
      where: { agreement_id: agreementId },
      orderBy: { created_at: 'desc' }
    })
  }

  async getInvestmentsByUser(userAddress: string): Promise<(investments & { agreement: agreements })[]> {
    return this.prisma.investments.findMany({
      where: { investor_address: userAddress },
      include: { agreement: true },
      orderBy: { created_at: 'desc' }
    })
  }

  async updateInvestmentTransactionHash(investmentId: number, transactionHash: string): Promise<void> {
    await this.prisma.investments.update({
      where: { id: investmentId },
      data: { transaction_hash: transactionHash }
    })
  }

  async deleteInvestment(investmentId: number): Promise<void> {
    await this.prisma.investments.delete({ where: { id: investmentId } })
  }

  /** Stores a prepared decision document; the same document (same evidence hash) is stored once. */
  async saveDecisionDocument(data: { agreementId: number; onchainAgreementId: number; periodId: number; verdict: string; delegate: string; mandateId: string; gate: string; evidenceHash: string; documentJson: string; createdBy: number; reasonText?: string; reasonHash?: string }) {
    return this.prisma.decision_documents.upsert({
      where: { evidence_hash: data.evidenceHash },
      update: {},
      create: {
        agreement_id: data.agreementId, onchain_agreement_id: data.onchainAgreementId, period_id: data.periodId, verdict: data.verdict,
        delegate: data.delegate, mandate_id: data.mandateId, gate: data.gate, evidence_hash: data.evidenceHash,
        document_json: data.documentJson, created_by: data.createdBy,
        reason_text: data.reasonText ?? null, reason_hash: data.reasonHash ?? null
      }
    })
  }

  async getDecisionDocument(evidenceHash: string) {
    return this.prisma.decision_documents.findUnique({ where: { evidence_hash: evidenceHash } })
  }

  /** prepared -> anchored or failed, recording the transaction that settled it. Returns false if it was not prepared. */
  async settleDecisionDocument(evidenceHash: string, data: { status: 'anchored' | 'failed'; transactionHash: string; executedOnEscrow?: boolean }): Promise<boolean> {
    const { count } = await this.prisma.decision_documents.updateMany({
      where: { evidence_hash: evidenceHash, status: 'prepared' },
      data: { status: data.status, transaction_hash: data.transactionHash, executed_on_escrow: data.executedOnEscrow ?? null, anchored_at: data.status === 'anchored' ? new Date() : null }
    })
    return count === 1
  }

  async createCertificate(data: { paymentId: number; metadataJson: string; metadataSha256: string }): Promise<number> {
    const certificate = await this.prisma.certificates.create({
      data: { payment_id: data.paymentId, metadata_json: data.metadataJson, metadata_sha256: data.metadataSha256 }
    })
    return certificate.id
  }

  async getCertificate(id: number) {
    return this.prisma.certificates.findUnique({ where: { id } })
  }

  async getCertificateByPayment(paymentId: number) {
    return this.prisma.certificates.findUnique({ where: { payment_id: paymentId } })
  }

  /** Parties of every agreement, for access checks that compare addresses without case. */
  async listAgreementParties(): Promise<{ id: number; producer_address: string; investor_address: string | null }[]> {
    return this.prisma.agreements.findMany({ select: { id: true, producer_address: true, investor_address: true } })
  }

  /**
   * One page of certificates with the payment, its agreement and scored batch, newest first.
   * agreementIds null means every agreement; an empty list means none. beforeId is the cursor:
   * only certificates with a lower id are returned.
   */
  async listCertificatesWithPayment(input: { agreementIds: number[] | null; beforeId?: number; take: number }) {
    return this.prisma.certificates.findMany({
      where: {
        ...(input.beforeId != null ? { id: { lt: input.beforeId } } : {}),
        ...(input.agreementIds != null ? { payment: { agreement_id: { in: input.agreementIds } } } : {})
      },
      include: { payment: { include: { agreement: true, batch: true } } },
      orderBy: { id: 'desc' },
      take: input.take
    })
  }

  /** prepared or failed -> scheduled. Returns false if the certificate was not in one of those states. */
  async markCertificateScheduled(id: number, data: { cid: string; uri: string; tokenId: string; scheduleId: string; scheduledTransactionId: string }): Promise<boolean> {
    const { count } = await this.prisma.certificates.updateMany({
      where: { id, status: { in: ['prepared', 'failed'] } },
      data: {
        status: 'scheduled',
        metadata_cid: data.cid,
        metadata_uri: data.uri,
        token_id: data.tokenId,
        schedule_id: data.scheduleId,
        scheduled_transaction_id: data.scheduledTransactionId
      }
    })
    return count === 1
  }

  /** scheduled -> minted, only for the schedule the certificate is bound to. */
  async markCertificateMinted(id: number, scheduleId: string, data: { serialNumber: number; mintTransactionHash: string | null }): Promise<boolean> {
    const { count } = await this.prisma.certificates.updateMany({
      where: { id, status: 'scheduled', schedule_id: scheduleId },
      data: { status: 'minted', serial_number: data.serialNumber, mint_transaction_hash: data.mintTransactionHash, minted_at: new Date() }
    })
    return count === 1
  }

  /**
   * Fixes the expiration of the mint schedule before it is sent (prepared or failed only). A retry after a crash
   * reuses it, so the ledger sees an identical schedule and returns the one already created.
   */
  async setCertificateScheduleExpiry(id: number, expiresAt: Date): Promise<boolean> {
    const { count } = await this.prisma.certificates.updateMany({
      where: { id, status: { in: ['prepared', 'failed'] } },
      data: { schedule_expires_at: expiresAt }
    })
    return count === 1
  }

  /** Records the transfer transaction id of a minted certificate before it is sent. */
  async setCertificateDeliveryTransaction(id: number, transactionId: string): Promise<boolean> {
    const { count } = await this.prisma.certificates.updateMany({
      where: { id, status: 'minted', delivered_at: null },
      data: { delivery_transaction_id: transactionId }
    })
    return count === 1
  }

  /** minted and not yet delivered -> delivered (the ledger shows the producer owns the serial). */
  async markCertificateDelivered(id: number, transactionId: string | null): Promise<boolean> {
    const { count } = await this.prisma.certificates.updateMany({
      where: { id, status: 'minted', delivered_at: null },
      data: { delivered_at: new Date(), ...(transactionId ? { delivery_transaction_id: transactionId } : {}) }
    })
    return count === 1
  }

  /** scheduled -> failed (schedule expired, deleted or its mint failed), so it can be scheduled again. */
  async markCertificateFailed(id: number, scheduleId: string): Promise<boolean> {
    const { count } = await this.prisma.certificates.updateMany({
      where: { id, status: 'scheduled', schedule_id: scheduleId },
      data: { status: 'failed' }
    })
    return count === 1
  }

  /** Stores measurements; a record already stored for the same source, ref and parameter is counted, not duplicated. */
  async insertMeasurements(rows: MeasurementInput[]): Promise<{ inserted: number; duplicates: number }> {
    let inserted = 0
    let duplicates = 0
    for (const m of rows) {
      try {
        await this.prisma.measurements.create({
          data: {
            station_code: m.stationCode,
            parameter: m.parameter,
            value: m.value,
            unit: m.unit,
            qualifier: m.qualifier,
            sampled_at: new Date(m.sampledAt),
            source: m.source,
            source_ref: m.sourceRef
          }
        })
        inserted++
      } catch (error) {
        if ((error as { code?: string }).code !== 'P2002') throw error
        duplicates++
      }
    }
    return { inserted, duplicates }
  }

  /** Measurements of a station sampled in [from, to], in sampling order. */
  async getMeasurements(stationCode: string, from: Date, to: Date) {
    return this.prisma.measurements.findMany({
      where: { station_code: stationCode, sampled_at: { gte: from, lte: to } },
      orderBy: [{ sampled_at: 'asc' }, { id: 'asc' }]
    })
  }

  async getInvestment(investmentId: number): Promise<investments | null> {
    return this.prisma.investments.findUnique({ where: { id: investmentId } })
  }

  async createUser(data: UserData): Promise<number> {
    const user = await this.prisma.users.create({
      data: {
        email: data.email,
        name: data.name,
        password: data.password,
        role: data.role,
        address: data.address ? data.address.toLowerCase() : null,
        address_verified_at: data.address ? data.addressVerifiedAt ?? null : null,
        is_active: data.isActive,
        last_login: data.lastLogin ?? null
      }
    })
    return user.id
  }

  async getUserByEmail(email: string): Promise<users | null> {
    return this.prisma.users.findFirst({ where: { email, is_active: true } })
  }

  async getUserById(id: number): Promise<users | null> {
    return this.prisma.users.findFirst({ where: { id, is_active: true } })
  }

  async updateUserLastLogin(id: number): Promise<void> {
    await this.prisma.users.update({
      where: { id },
      data: { last_login: new Date() }
    })
  }

  // Also stamps password_changed_at: every token issued before it stops working (middleware/auth.ts)
  async updateUserPassword(id: number, hashedPassword: string, changedAt: Date = new Date()): Promise<void> {
    await this.prisma.users.update({
      where: { id },
      data: {
        password: hashedPassword,
        password_changed_at: changedAt,
        updated_at: changedAt
      }
    })
  }

  // Refresh sessions (services/refreshSessions.ts holds the rules; these are the storage operations)
  async createRefreshSession(input: { jti: string; familyId: string; userId: number; expiresAt: Date }): Promise<void> {
    await this.prisma.refresh_sessions.create({
      data: { jti: input.jti, family_id: input.familyId, user_id: input.userId, expires_at: input.expiresAt }
    })
  }

  /**
   * Consumes a refresh token and records its successor in one transaction. Only an unrotated, unrevoked,
   * unexpired row is consumed (conditional update, so two requests with the same token cannot both win);
   * otherwise the row as stored is returned for the caller to classify.
   */
  async rotateRefreshSession(input: { jti: string; next: { jti: string; expiresAt: Date }; now: Date }) {
    return this.prisma.$transaction(async (tx) => {
      const consumed = await tx.refresh_sessions.updateMany({
        where: { jti: input.jti, rotated_at: null, revoked_at: null, expires_at: { gt: input.now } },
        data: { rotated_at: input.now }
      })
      const row = await tx.refresh_sessions.findUnique({ where: { jti: input.jti } })
      if (consumed.count === 1 && row) {
        await tx.refresh_sessions.create({
          data: { jti: input.next.jti, family_id: row.family_id, user_id: row.user_id, expires_at: input.next.expiresAt }
        })
        return { rotated: true as const, row }
      }
      return { rotated: false as const, row }
    })
  }

  async revokeRefreshFamily(familyId: string, reason: string, now: Date): Promise<number> {
    const r = await this.prisma.refresh_sessions.updateMany({
      where: { family_id: familyId, revoked_at: null },
      data: { revoked_at: now, revoked_reason: reason }
    })
    return r.count
  }

  async revokeUserRefreshSessions(userId: number, reason: string, now: Date): Promise<number> {
    const r = await this.prisma.refresh_sessions.updateMany({
      where: { user_id: userId, revoked_at: null },
      data: { revoked_at: now, revoked_reason: reason }
    })
    return r.count
  }

  async isRefreshFamilyRevoked(familyId: string): Promise<boolean> {
    const revoked = await this.prisma.refresh_sessions.count({ where: { family_id: familyId, revoked_at: { not: null } } })
    return revoked > 0
  }

  async createAddressChallenge(input: { userId: number; address: string; nonce: string; message: string; expiresAt: Date; now: Date }): Promise<void> {
    await this.prisma.$transaction([
      // Housekeeping: a new challenge replaces the user's unused ones, and expired ones go away.
      this.prisma.address_challenges.deleteMany({ where: { OR: [{ user_id: input.userId, used_at: null }, { expires_at: { lt: input.now } }] } }),
      this.prisma.address_challenges.create({
        data: { user_id: input.userId, address: input.address, nonce: input.nonce, message: input.message, expires_at: input.expiresAt }
      })
    ])
  }

  async findAddressChallenge(nonce: string) {
    return this.prisma.address_challenges.findUnique({ where: { nonce } })
  }

  /**
   * Stores a proven address in one transaction: refuses when the user's current address is
   * referenced by agreements, investments or payments (a manager must handle that change),
   * consumes the challenge only if it is still unused and unexpired, then saves the address.
   */
  async linkVerifiedAddress(input: { userId: number; nonce: string; address: string; now: Date }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const user = await tx.users.findUnique({ where: { id: input.userId } })
      if (!user) throw new WalletAddressError('INVALID_INPUT', 'User not found')
      const current = user.address?.toLowerCase()
      if (current && current !== input.address) {
        const rows = await tx.$queryRaw<{ n: bigint }[]>`
          SELECT (SELECT count(*) FROM agreements WHERE lower(producer_address) = ${current} OR lower(investor_address) = ${current})
               + (SELECT count(*) FROM investments WHERE lower(investor_address) = ${current})
               + (SELECT count(*) FROM payments WHERE lower(investor_address) = ${current}) AS n`
        if (Number(rows[0]?.n ?? 0) > 0) {
          throw new WalletAddressError('ADDRESS_LOCKED', 'The current address is used by agreements or payments; a manager must change it')
        }
      }
      const consumed = await tx.address_challenges.updateMany({
        where: { nonce: input.nonce, user_id: input.userId, address: input.address, used_at: null, expires_at: { gt: input.now } },
        data: { used_at: input.now }
      })
      if (consumed.count !== 1) throw new WalletAddressError('NONCE_INVALID', 'Challenge already used or expired; request a new one')
      try {
        await tx.users.update({ where: { id: input.userId }, data: { address: input.address, address_verified_at: input.now, updated_at: input.now } })
      } catch (error) {
        if (isUniqueViolation(error)) throw new WalletAddressError('ADDRESS_IN_USE', 'This address is already linked to another account', error)
        throw error
      }
    })
  }

  async deactivateUser(id: number): Promise<void> {
    await this.prisma.users.update({
      where: { id },
      data: {
        is_active: false,
        updated_at: new Date()
      }
    })
  }

  async getAllUsers(): Promise<UserSummary[]> {
    return this.prisma.users.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        address: true,
        is_active: true,
        last_login: true,
        created_at: true
      },
      orderBy: { created_at: 'desc' }
    }) as Promise<UserSummary[]>
  }

  async updateUserName(id: number, name: unknown): Promise<void> {
    if (typeof name !== 'string' || name.trim() === '') throw new Error('No fields to update')
    await this.prisma.users.update({ where: { id }, data: { name: name.trim(), updated_at: new Date() } })
  }

  async close(): Promise<void> {
    await this.prisma.$disconnect()
  }
}

export { getPrismaClient }
