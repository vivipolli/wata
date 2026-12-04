import crypto from 'crypto'
import express, { Request, Response } from 'express'
import { HederaService } from '../services/hedera'
import { PrismaDatabase } from '../services/orm/prismaDatabase'
import { AuthMiddleware } from '../middleware/auth'
import { CertificateService, CertificateError, type CertificateErrorCode } from '../services/certificate'
import { pinnerFromEnv } from '../services/ipfs'
import { CertificateDeliveryService, DeliveryError, type DeliveryErrorCode } from '../services/certificateDelivery'
import { MirrorTokenError, MirrorTokenReader } from '../services/mirrorTokens'
import { resolveMirrorUrl } from '../services/mirrorReader'
import { parseIdParam } from '../utils/params'
import { logServerError, sendServerError } from '../utils/serverError'
import { ACCESS_DENIED_STATUS, canReadAgreement, viewerOf } from '../middleware/agreementAccess'
import type { ApiResponse } from '../types/index'

type CertificatePort = Pick<CertificateService, 'prepare' | 'confirm'>
type DeliveryPort = Pick<CertificateDeliveryService, 'state' | 'deliver' | 'signatures'>

const DELIVERY_STATUS: Record<DeliveryErrorCode, number> = {
  NOT_MINTED: 409, NOT_ASSOCIATED: 409, NOT_IN_TREASURY: 409, NO_PRODUCER_ACCOUNT: 409, TRANSFER_FAILED: 409,
  // The server cannot sign for a treasury that is not its own account: a configuration gap
  TREASURY_NOT_OPERATOR: 503
}

const ENTITY_ID = /^\d+\.\d+\.\d+$/
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const ERROR_STATUS: Record<CertificateErrorCode, number> = {
  NOT_FOUND: 404,
  NOT_RELEASED: 409,
  ALREADY_EXISTS: 409,
  INVALID_STATE: 409,
  LEDGER_MISMATCH: 409,
  INVALID_CID: 502,
  METADATA_TOO_LONG: 422
}

// Signed-in user as the auth middleware attaches it. addressVerified is true only when the address
// was proven by a wallet signature (signed challenge); an address merely typed in is not trusted.
interface Reader { role: string; address?: string | null; addressVerified?: boolean }
interface AgreementAccess { producer_address: string; investor_address?: string | null }

const readerOf = (req: Request): Reader | undefined => (req as Request & { user?: Reader }).user

const sameAddress = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && EVM_ADDRESS.test(a) && a.toLowerCase() === b.toLowerCase()

// Roles that read certificates through the address of the agreement party they are
const PARTY_ROLES = new Set(['PRODUCER', 'INVESTOR'])

/** A producer or investor whose address is not proven by a signature cannot read as a party. */
const lacksVerifiedAddress = (reader: Reader | undefined) =>
  !!reader && PARTY_ROLES.has(reader.role) && reader.addressVerified !== true

/**
 * Manager, the producer of the agreement or its funder (the only account allowed to deposit).
 * A party matches only through an address proven by a wallet signature.
 */
export function canReadCertificate(reader: Reader | undefined, agreement: AgreementAccess): boolean {
  if (!reader) return false
  if (reader.role === 'MANAGER') return true
  if (reader.addressVerified !== true) return false
  if (reader.role === 'PRODUCER') return sameAddress(reader.address, agreement.producer_address)
  if (reader.role === 'INVESTOR') return sameAddress(reader.address, agreement.investor_address)
  return false
}

/** A stored certificate row that cannot be served as is: altered metadata, missing or bad fields. */
export class CertificateIntegrityError extends Error {
  constructor(public readonly certificateId: unknown, reason: string) {
    super(`Certificate ${String(certificateId)} cannot be served: ${reason}`)
    this.name = 'CertificateIntegrityError'
  }
}

/**
 * Public shape of a certificate. The metadata is the HIP-412 JSON stored when the certificate was
 * prepared (the same bytes that were sent for pinning), served only when it still matches the
 * SHA-256 recorded at that moment. This detects a JSON edited without its hash; it does not prove
 * the content behind the IPFS pointer, which is not fetched here.
 */
export function certificateView(certificate: any, payment: any, agreement: any, batch: any) {
  const json: unknown = certificate.metadata_json
  if (typeof json !== 'string') throw new CertificateIntegrityError(certificate.id, 'no stored metadata')
  const digest = crypto.createHash('sha256').update(json).digest('hex')
  if (digest !== certificate.metadata_sha256) {
    throw new CertificateIntegrityError(certificate.id, 'metadata does not match its recorded SHA-256')
  }
  let metadata: unknown
  try {
    metadata = JSON.parse(json)
  } catch {
    throw new CertificateIntegrityError(certificate.id, 'stored metadata is not JSON')
  }
  const iso = (d: unknown, field: string) => {
    if (d == null) return null
    const date = new Date(d as string)
    if (Number.isNaN(date.getTime())) throw new CertificateIntegrityError(certificate.id, `invalid ${field}`)
    return date.toISOString()
  }
  return {
    id: certificate.id,
    paymentId: payment.id,
    agreementId: payment.agreement_id,
    status: certificate.status,
    metadata,
    metadataSha256: certificate.metadata_sha256,
    metadataUri: certificate.metadata_uri ?? null,
    tokenId: certificate.token_id ?? null,
    serialNumber: certificate.serial_number ?? null,
    scheduleId: certificate.schedule_id ?? null,
    mintTransactionHash: certificate.mint_transaction_hash ?? null,
    createdAt: iso(certificate.created_at, 'created_at'),
    mintedAt: iso(certificate.minted_at, 'minted_at'),
    scheduleExpiresAt: iso(certificate.schedule_expires_at, 'schedule_expires_at'),
    deliveredAt: iso(certificate.delivered_at, 'delivered_at'),
    // Context for the card, read from the stored agreement and scored batch, never from the NFT
    stationCode: agreement.station_code ?? null,
    scoreThreshold: agreement.score_threshold ?? null,
    periodStart: iso(batch?.period_start, 'period_start'),
    periodEnd: iso(batch?.period_end, 'period_end')
  }
}

/** Missing or invalid certificate settings: operator-facing text built only from constants. */
export class CertificateConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CertificateConfigError'
  }
}

// Positive decimal id that fits a safe integer; '12abc', '-1', '1.5' and huge values are refused
const parseId = (raw: string): number | null =>
  /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null

const LIST_DEFAULT = 50
const LIST_MAX = 100

// Builds the certificate service from the environment; a missing setting fails the request clearly
function serviceFromEnv(hederaService: HederaService, database: PrismaDatabase): CertificatePort {
  const tokenId = process.env.NFT_TOKEN_ID
  const imageUri = process.env.CERT_IMAGE_URI
  const imageType = process.env.CERT_IMAGE_TYPE
  if (!tokenId || !ENTITY_ID.test(tokenId)) throw new CertificateConfigError('NFT_TOKEN_ID must be set to the certificate token id (0.0.x)')
  if (!imageUri || !imageUri.startsWith('ipfs://')) throw new CertificateConfigError('CERT_IMAGE_URI must be an ipfs:// URI (HIP-412 requires an image)')
  if (!imageType || !imageType.startsWith('image/')) throw new CertificateConfigError('CERT_IMAGE_TYPE must be the image mime type, e.g. image/png')
  let pinner
  try {
    pinner = pinnerFromEnv()
  } catch (error) {
    // A missing pinning provider is a configuration gap like the token id: 503 NOT_CONFIGURED, not a 500
    // The provider's own message travels as the cause, which the server log prints and the client never sees
    throw Object.assign(new CertificateConfigError('IPFS pinning is not configured (IPFS_PROVIDER)'), { cause: error })
  }
  return new CertificateService(database, hederaService, pinner, { tokenId, imageUri, imageType })
}

// Delivery and the signature counter read the Mirror Node; deliver also signs with the operator (token treasury)
function deliveryFromEnv(hederaService: HederaService, database: PrismaDatabase): DeliveryPort {
  const tokenId = process.env.NFT_TOKEN_ID
  if (!tokenId || !ENTITY_ID.test(tokenId)) throw new CertificateConfigError('NFT_TOKEN_ID must be set to the certificate token id (0.0.x)')
  let mirrorUrl: string
  try {
    mirrorUrl = resolveMirrorUrl()
  } catch (error) {
    throw Object.assign(new CertificateConfigError('The Mirror Node is not configured'), { cause: error })
  }
  return new CertificateDeliveryService(database as any, new MirrorTokenReader(mirrorUrl), hederaService)
}

export default function certificateRoutes(hederaService: HederaService, database: PrismaDatabase, deps: { service?: CertificatePort; delivery?: DeliveryPort } = {}) {
  const router = express.Router()
  const authMiddleware = new AuthMiddleware(database)
  const requireManager = authMiddleware.requireRole('MANAGER')
  router.use(authMiddleware.authenticate)

  const getService = () => deps.service ?? serviceFromEnv(hederaService, database)
  const getDelivery = () => deps.delivery ?? deliveryFromEnv(hederaService, database)

  // Failures shared by the certificate routes: refusals written for the user keep their code and data;
  // configuration, ledger-read and unexpected failures are logged with the request id
  const failure = (res: Response, error: unknown, context: string) => {
    if (error instanceof CertificateError) {
      // guard-allow: error-leak CertificateError messages are written for the user (code + action, no internals)
      return res.status(ERROR_STATUS[error.code]).json({ success: false, error: error.message, data: { ...(error.data ?? {}), code: error.code } } as ApiResponse)
    }
    if (error instanceof DeliveryError) {
      // guard-allow: error-leak DeliveryError messages are written for the user (code + action, no internals)
      return res.status(DELIVERY_STATUS[error.code]).json({ success: false, error: error.message, data: { ...(error.data ?? {}), code: error.code } } as ApiResponse)
    }
    if (error instanceof CertificateConfigError) {
      return sendServerError(res, error, 'Certificate service is not configured', 'certificates.notConfigured', 503, { code: 'NOT_CONFIGURED' })
    }
    if (error instanceof MirrorTokenError) {
      return sendServerError(res, error, 'The ledger could not be read; nothing was sent', context, 502, { code: 'LEDGER_UNAVAILABLE' })
    }
    sendServerError(res, error, 'Certificate operation failed', context)
  }

  const handle = (action: (service: CertificatePort, id: number) => Promise<unknown>, successStatus: number) =>
    async (req: Request, res: Response) => {
      const id = parseIdParam(req.params.id)
      if (id === null) {
        return res.status(400).json({ success: false, error: 'Invalid ID' } as ApiResponse)
      }
      try {
        const data = await action(getService(), id)
        res.status(successStatus).json({ success: true, data } as ApiResponse)
      } catch (error) {
        failure(res, error, 'certificates.certificateOperationFailed')
      }
    }

  const notVerified = (res: Response) => res.status(403).json({
    success: false, error: 'Link your wallet address with a signature to read certificates', data: { code: 'ADDRESS_NOT_VERIFIED' }
  } as ApiResponse)

  // Pin the metadata of a released payment and schedule its mint for the supply key (2-of-3) to sign
  router.post('/payment/:id/prepare', requireManager, handle((service, paymentId) => service.prepare(paymentId), 201))

  // Record the mint once the ledger shows the schedule executed with this certificate's metadata
  router.post('/:id/confirm', requireManager, handle((service, certificateId) => service.confirm(certificateId), 200))

  /**
   * GET /:id/delivery: where the minted serial is and what is missing to deliver it (free reads). For a manager
   * or the producer of the agreement (address proven by signature); anyone else gets the same 404.
   */
  router.get('/:id/delivery', async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id)
    if (id === null) return res.status(400).json({ success: false, error: 'Invalid ID' } as ApiResponse)
    const reader = readerOf(req)
    if (lacksVerifiedAddress(reader)) return notVerified(res)
    try {
      const certificate = await database.getCertificate(id)
      const payment = certificate ? await database.getPayment(certificate.payment_id) : null
      const agreement = payment ? await database.getAgreement(payment.agreement_id) : null
      const allowed = !!agreement && !!reader && (reader.role === 'MANAGER' || (reader.role === 'PRODUCER' && canReadCertificate(reader, agreement)))
      if (!allowed) return res.status(404).json({ success: false, error: 'Certificate not found', data: { code: 'NOT_FOUND' } } as ApiResponse)
      res.json({ success: true, data: await getDelivery().state(id) } as ApiResponse)
    } catch (error) {
      failure(res, error, 'certificates.delivery')
    }
  })

  /**
   * POST /:id/deliver (MANAGER): transfers the serial from the treasury to the producer; the operator pays.
   * 200 delivered or already delivered; 202 when the outcome is unknown (a new call reconciles it first).
   */
  router.post('/:id/deliver', requireManager, async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id)
    if (id === null) return res.status(400).json({ success: false, error: 'Invalid ID' } as ApiResponse)
    try {
      const outcome = await getDelivery().deliver(id)
      res.status(outcome.outcome === 'unknown' ? 202 : 200).json({ success: true, data: outcome } as ApiResponse)
    } catch (error) {
      failure(res, error, 'certificates.deliver')
    }
  })

  // GET /:id/signatures (MANAGER): supply-key signatures collected on the scheduled mint, e.g. 1 of 2 (free read)
  router.get('/:id/signatures', requireManager, async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id)
    if (id === null) return res.status(400).json({ success: false, error: 'Invalid ID' } as ApiResponse)
    try {
      res.json({ success: true, data: await getDelivery().signatures(id) } as ApiResponse)
    } catch (error) {
      failure(res, error, 'certificates.signatures')
    }
  })

  // Certificate of a payment, for the producer of the payment, the funder of its agreement or a
  // manager. Anyone else gets the same 404 as a missing payment, so payment ids cannot be probed.
  router.get('/payment/:id', async (req: Request, res: Response) => {
    const paymentId = parseIdParam(req.params.id)
    if (paymentId === null) {
      return res.status(400).json({ success: false, error: 'Invalid ID' } as ApiResponse)
    }
    // Decided from the reader alone, before any lookup, so it says nothing about the payment
    if (lacksVerifiedAddress(readerOf(req))) return notVerified(res)
    try {
      const payment = await database.getPayment(paymentId)
      const agreement = payment ? await database.getAgreement(payment.agreement_id) : null
      if (!payment || !agreement || !canReadCertificate(readerOf(req), agreement)) {
        return res.status(404).json({ success: false, error: 'Payment not found', data: { code: 'NOT_FOUND' } } as ApiResponse)
      }
      const certificate = await database.getCertificateByPayment(paymentId)
      if (!certificate) {
        return res.status(404).json({ success: false, error: 'No certificate for this payment yet', data: { code: 'NOT_ISSUED' } } as ApiResponse)
      }
      const batch = payment.batch_id != null ? await database.getBatch(payment.batch_id) : null
      res.json({ success: true, data: certificateView(certificate, payment, agreement, batch) } as ApiResponse)
    } catch (error) {
      if (error instanceof CertificateIntegrityError) {
        return sendServerError(res, error, 'Certificate record failed its integrity check', 'certificates.integrity', 500, { code: 'INTEGRITY_FAILED' })
      }
      sendServerError(res, error, 'Failed to fetch certificate', 'certificates.byPayment')
    }
  })

  // Certificates the signed-in user may read, newest first, one page at a time (?limit, ?before=<id>):
  // a manager sees all, a producer those of their agreements, an investor those they fund. The
  // filter runs in the database query; a row that fails its integrity check is reported by id in
  // `unreadable` instead of failing the whole page.
  router.get('/mine', async (req: Request, res: Response) => {
    const reader = readerOf(req)
    const rawLimit = req.query.limit
    const rawBefore = req.query.before
    const limit = rawLimit === undefined ? LIST_DEFAULT : typeof rawLimit === 'string' ? parseId(rawLimit) : null
    const before = rawBefore === undefined ? undefined : typeof rawBefore === 'string' ? parseId(rawBefore) : null
    if (limit === null || limit < 1 || limit > LIST_MAX || before === null) {
      return res.status(400).json({ success: false, error: `limit must be 1 to ${LIST_MAX} and before a certificate id` } as ApiResponse)
    }
    if (lacksVerifiedAddress(reader)) return notVerified(res)
    const empty = { certificates: [], unreadable: [], nextBefore: null }
    if (!reader || (reader.role !== 'MANAGER' && !PARTY_ROLES.has(reader.role))) {
      return res.json({ success: true, data: empty } as ApiResponse)
    }
    try {
      let agreementIds: number[] | null = null
      if (reader.role !== 'MANAGER') {
        agreementIds = (await database.listAgreementParties()).filter(a => canReadCertificate(reader, a)).map(a => a.id)
        if (agreementIds.length === 0) return res.json({ success: true, data: empty } as ApiResponse)
      }
      const rows = await database.listCertificatesWithPayment({ agreementIds, beforeId: before, take: limit + 1 })
      const page = rows.slice(0, limit)
      const certificates: ReturnType<typeof certificateView>[] = []
      const unreadable: { id: number; paymentId: number; agreementId: number }[] = []
      for (const row of page) {
        // The query already filters; this keeps a wrong query from ever widening access
        if (!canReadCertificate(reader, row.payment.agreement)) continue
        try {
          certificates.push(certificateView(row, row.payment, row.payment.agreement, row.payment.batch))
        } catch (error) {
          if (!(error instanceof CertificateIntegrityError)) throw error
          logServerError(res, 'certificates.mine.skippedRow', error)
          unreadable.push({ id: row.id, paymentId: row.payment.id, agreementId: row.payment.agreement_id })
        }
      }
      const nextBefore = rows.length > limit ? page[page.length - 1].id : null
      res.json({ success: true, data: { certificates, unreadable, nextBefore } } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to list certificates', 'certificates.mine')
    }
  })

  return router
}
