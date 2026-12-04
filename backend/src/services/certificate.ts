import crypto from 'crypto'
import { CidMismatchError } from './ipfsErrors'

/**
 * HTS limit for the metadata of one NFT serial. The on-chain metadata is only the ipfs:// pointer
 * to the HIP-412 JSON, so it must fit. Checked against a local network (METADATA_TOO_LONG above it).
 */
export const MAX_NFT_METADATA_BYTES = 100

// CIDv0 (base58btc, sha2-256) or CIDv1 in base32 (starts with "b")
const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58,})$/

export type CertificateErrorCode =
  | 'NOT_FOUND' | 'NOT_RELEASED' | 'ALREADY_EXISTS' | 'INVALID_CID' | 'METADATA_TOO_LONG' | 'INVALID_STATE' | 'LEDGER_MISMATCH'

export class CertificateError extends Error {
  // data: extra fields for the client (ids and times only, never internals)
  constructor(public readonly code: CertificateErrorCode, message: string, public readonly data?: Record<string, unknown>) {
    super(message)
    this.name = 'CertificateError'
  }
}

/**
 * Lifetime of a scheduled mint: the 2-of-3 signers have 7 days. Without an explicit expiration the ledger
 * applies ledger.schedule.txExpiryTimeSecs, 1800 s by default (hiero-consensus-node LedgerConfig.java),
 * too short for three people. The maximum is 62 days = 5,356,800 s (docs.hedera.com, "Create a schedule
 * transaction"; scheduling.maxExpirationFutureSeconds in SchedulingConfig.java).
 */
export const SCHEDULE_LIFETIME_SECONDS = 7 * 24 * 60 * 60
export const SCHEDULE_MAX_LIFETIME_SECONDS = 5_356_800
// A stored expiration closer than this is not reused for a new schedule: it would leave no time to sign
const SCHEDULE_REUSE_MARGIN_SECONDS = 24 * 60 * 60

/** Pins content to IPFS and returns its CID. Providers are configuration (D6). */
export interface IpfsPinner {
  pinJson(content: string, name: string): Promise<string>
}

export type ScheduledMint =
  | { status: 'pending'; expiresAt: number }
  | { status: 'expired' }
  | { status: 'deleted' }
  | { status: 'executed'; result: string; tokenId: string; serials: number[]; transactionHash: string | null }

/** Ledger operations for certificates. The server pays for the schedule; the supply key signs it. */
export interface CertificateLedger {
  // expiresAt: unix seconds, the schedule's explicit expiration_time
  scheduleMint(tokenId: string, metadata: string, memo: string, expiresAt: number): Promise<{ scheduleId: string; scheduledTransactionId: string }>
  findScheduledMint(scheduleId: string): Promise<ScheduledMint>
  // Metadata of a minted serial as UTF-8, or null when the serial does not exist
  getNftMetadata(tokenId: string, serialNumber: number): Promise<string | null>
}

export interface CertificateConfig {
  tokenId: string
  // HIP-412 requires an image and its mime type
  imageUri: string
  imageType: string
}

interface CertificateDatabase {
  getPayment(id: number): Promise<any>
  getAgreement(id: number): Promise<any>
  getCertificate(id: number): Promise<any>
  getCertificateByPayment(paymentId: number): Promise<any>
  createCertificate(data: { paymentId: number; metadataJson: string; metadataSha256: string }): Promise<number>
  markCertificateScheduled(id: number, data: { cid: string; uri: string; tokenId: string; scheduleId: string; scheduledTransactionId: string }): Promise<boolean>
  markCertificateMinted(id: number, scheduleId: string, data: { serialNumber: number; mintTransactionHash: string | null }): Promise<boolean>
  markCertificateFailed(id: number, scheduleId: string): Promise<boolean>
  setCertificateScheduleExpiry(id: number, expiresAt: Date): Promise<boolean>
}

/** JSON with keys sorted at every level, so the same certificate always has the same bytes and CID. */
export function canonicalJson(value: unknown): string {
  const sort = (v: any): any => {
    if (Array.isArray(v)) return v.map(sort)
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      return Object.keys(v).sort().reduce((acc: any, key) => { acc[key] = sort(v[key]); return acc }, {})
    }
    return v
  }
  return JSON.stringify(sort(value))
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

/** CIDv1 of the raw bytes (codec raw 0x55, multihash sha2-256), base32 lower case. */
export function rawCid(content: Uint8Array): string {
  const bytes = Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), crypto.createHash('sha256').update(content).digest()])
  let bits = 0
  let value = 0
  let out = 'b'
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31]
  return out
}

const RELEASED = new Set(['completed', 'deferred'])

export class CertificateService {
  constructor(
    private readonly database: CertificateDatabase,
    private readonly ledger: CertificateLedger,
    private readonly pinner: IpfsPinner,
    private readonly config: CertificateConfig,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * Builds and pins the HIP-412 metadata of a released payment and schedules the mint of its pointer.
   * Nothing is minted here: the scheduled TokenMint executes only with the supply key signatures.
   */
  async prepare(paymentId: number) {
    const payment = await this.database.getPayment(paymentId)
    if (!payment) throw new CertificateError('NOT_FOUND', 'Payment not found')
    if (!RELEASED.has(payment.status) || !payment.transaction_hash || payment.period_id == null) {
      throw new CertificateError('NOT_RELEASED', 'Only a payment released on-chain, with its ledger hash, can be certified')
    }

    const existing = await this.database.getCertificateByPayment(paymentId)
    if (existing?.status === 'scheduled') {
      // A schedule that can still execute blocks a new one; an expired or deleted one never will, so the
      // certificate is marked failed and scheduled again with the same metadata (same CID)
      const mint = await this.ledger.findScheduledMint(existing.schedule_id)
      if (mint.status === 'pending') {
        throw new CertificateError('ALREADY_EXISTS', `Certificate ${existing.id} is waiting for signatures until its schedule expires`,
          { scheduleId: existing.schedule_id, expiresAt: mint.expiresAt })
      }
      if (mint.status === 'executed') {
        throw new CertificateError('ALREADY_EXISTS', `The schedule of certificate ${existing.id} already executed; confirm it`,
          { scheduleId: existing.schedule_id, executed: true })
      }
      await this.database.markCertificateFailed(existing.id, existing.schedule_id)
      existing.status = 'failed'
      existing.schedule_expires_at = null
    } else if (existing && existing.status !== 'prepared' && existing.status !== 'failed') {
      throw new CertificateError('ALREADY_EXISTS', `Certificate ${existing.id} is already ${existing.status}`)
    }

    let certificateId: number
    let json: string
    if (existing) {
      // Resume with the stored bytes so the CID never changes for a payment
      certificateId = existing.id
      json = existing.metadata_json
    } else {
      json = canonicalJson(await this.buildMetadata(payment))
      certificateId = await this.database.createCertificate({
        paymentId,
        metadataJson: json,
        metadataSha256: crypto.createHash('sha256').update(json).digest('hex')
      })
    }

    let cid: string
    try {
      cid = await this.pinner.pinJson(json, `wata-certificate-${certificateId}.json`)
    } catch (error) {
      // The full detail (returned and local CIDs) is in the server log under the correlation id
      if (error instanceof CidMismatchError) {
        throw new CertificateError('INVALID_CID', 'The IPFS provider returned a CID that does not match the certificate metadata; nothing was scheduled. Quote the correlation id to support.',
          { correlationId: error.correlationId })
      }
      throw error
    }
    if (typeof cid !== 'string' || !CID.test(cid)) {
      throw new CertificateError('INVALID_CID', 'The IPFS provider did not return a valid CID')
    }
    const uri = `ipfs://${cid}`
    if (Buffer.byteLength(uri, 'utf8') > MAX_NFT_METADATA_BYTES) {
      throw new CertificateError('METADATA_TOO_LONG', `The metadata pointer exceeds ${MAX_NFT_METADATA_BYTES} bytes`)
    }

    // The expiration is fixed and stored before sending: a retry after a crash sends an identical schedule,
    // and the ledger returns the one already created instead of a second mint (IDENTICAL_SCHEDULE_ALREADY_CREATED)
    const nowSeconds = Math.floor(this.now() / 1000)
    const stored = existing?.status === 'prepared' && existing.schedule_expires_at ? Math.floor(new Date(existing.schedule_expires_at).getTime() / 1000) : null
    const expiresAt = stored !== null && stored - nowSeconds > SCHEDULE_REUSE_MARGIN_SECONDS ? stored : nowSeconds + SCHEDULE_LIFETIME_SECONDS
    if (expiresAt !== stored && !(await this.database.setCertificateScheduleExpiry(certificateId, new Date(expiresAt * 1000)))) {
      throw new CertificateError('INVALID_STATE', `Certificate ${certificateId} changed state while it was being prepared`)
    }

    const schedule = await this.ledger.scheduleMint(this.config.tokenId, uri, `WATA certificate ${certificateId}`, expiresAt)
    await this.database.markCertificateScheduled(certificateId, {
      cid, uri, tokenId: this.config.tokenId, scheduleId: schedule.scheduleId, scheduledTransactionId: schedule.scheduledTransactionId
    })
    return { certificateId, metadataUri: uri, scheduleId: schedule.scheduleId, scheduledTransactionId: schedule.scheduledTransactionId, expiresAt }
  }

  /** Reads the schedule on the ledger and records the mint only if it checks out. */
  async confirm(certificateId: number) {
    const certificate = await this.database.getCertificate(certificateId)
    if (!certificate) throw new CertificateError('NOT_FOUND', 'Certificate not found')
    if (certificate.status !== 'scheduled') {
      throw new CertificateError('INVALID_STATE', `Certificate is ${certificate.status}, not scheduled`)
    }

    const mint = await this.ledger.findScheduledMint(certificate.schedule_id)
    if (mint.status === 'pending') {
      return { status: 'awaiting_signatures' as const, expiresAt: mint.expiresAt }
    }
    if (mint.status !== 'executed' || mint.result !== 'SUCCESS') {
      await this.database.markCertificateFailed(certificateId, certificate.schedule_id)
      return { status: 'failed' as const, reason: mint.status === 'executed' ? mint.result : mint.status }
    }

    if (mint.tokenId !== certificate.token_id || mint.serials.length !== 1) {
      throw new CertificateError('LEDGER_MISMATCH', 'The executed schedule did not mint exactly one serial of the certificate token')
    }
    const serialNumber = mint.serials[0]
    const onchainMetadata = await this.ledger.getNftMetadata(certificate.token_id, serialNumber)
    if (onchainMetadata !== certificate.metadata_uri) {
      throw new CertificateError('LEDGER_MISMATCH', `Serial ${serialNumber} does not carry this certificate's metadata`)
    }

    await this.database.markCertificateMinted(certificateId, certificate.schedule_id, {
      serialNumber, mintTransactionHash: mint.transactionHash
    })
    return { status: 'minted' as const, tokenId: certificate.token_id, serialNumber, metadataUri: certificate.metadata_uri }
  }

  private async buildMetadata(payment: any) {
    const agreement = await this.database.getAgreement(payment.agreement_id)
    if (!agreement || agreement.blockchain_id == null) {
      throw new CertificateError('NOT_RELEASED', 'The agreement is not linked on-chain')
    }
    // HIP-412: name, image and type are required; format names the schema of the other fields
    return {
      name: `W.A.T.A. PSA certificate - agreement ${payment.agreement_id}, period ${payment.period_id}`,
      creator: 'W.A.T.A.',
      description: 'Payment for water environmental services released by the PESEscrowV3 escrow after a validated dMRV score.',
      image: this.config.imageUri,
      type: this.config.imageType,
      format: 'HIP412@2.0.0',
      properties: {
        agreementId: payment.agreement_id,
        onchainAgreementId: agreement.blockchain_id,
        periodId: payment.period_id,
        producerAddress: agreement.producer_address,
        amountTinybar: payment.amount,
        score: payment.score,
        auditHash: payment.audit_hash,
        releaseTransactionId: payment.transaction_id,
        releaseTransactionHash: payment.transaction_hash,
        hcsTransactionId: payment.hcs_transaction_id ?? null,
        releasedAt: payment.processed_at ? new Date(payment.processed_at).toISOString() : null
      },
      attributes: [
        { trait_type: 'period', value: payment.period_id },
        { trait_type: 'outcome', value: payment.status }
      ]
    }
  }
}
