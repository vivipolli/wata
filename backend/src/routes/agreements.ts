import express, { Request, Response } from 'express'
import crypto from 'crypto'
import { HederaService } from '../services/hedera'
import { PrismaDatabase } from '../services/orm/prismaDatabase'
import { AuthMiddleware } from '../middleware/auth'
import { isUniqueViolation } from '../utils/prismaErrors'
import { parseIdParam } from '../utils/params'
import { sendServerError } from '../utils/serverError'
import { ACCESS_DENIED_STATUS, canReadAddress, canReadAgreement, viewerOf } from '../middleware/agreementAccess'
import type { ApiResponse, CreateAgreementWithSignatureRequest } from '../types/index'
import type { EscrowAgreement, EscrowService, GovernanceMode } from '../services/escrow'
import { createMirrorEscrowReader, MirrorReadError } from '../services/mirrorReader'
import { id as keccakId } from 'ethers'
import { STATION_CODE } from '../score/measurements'

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
// Positive integer as a decimal string: uint256 values do not fit a JSON number
const POSITIVE_DECIMAL = /^[1-9][0-9]*$/
const TRANSACTION_ID = /^\d+\.\d+\.\d+@\d+\.\d+$/
// PESEscrowV3.MAX_PERIODS: createAgreement reverts above it; a test compares it with the compiled contract
export const MAX_PERIODS = 1000

interface EscrowTerms {
  periodAmount: string
  scoreThreshold: number
  governanceMode: GovernanceMode
  // Periods the agreement may open (escrow v3.2: 1 to MAX_PERIODS)
  periodCount: number
  // The only account the contract will accept deposits from (set by the admin in createAgreement)
  funderAddress: string
}

// Validates the optional escrow v3 terms of a new agreement. Returns an error message, terms, or null if absent.
function parseEscrowTerms(body: any): { error: string } | { terms: EscrowTerms } | null {
  const { periodAmount, scoreThreshold, governanceMode, funderAddress, periodCount } = body
  if (periodAmount === undefined && scoreThreshold === undefined && governanceMode === undefined && funderAddress === undefined && periodCount === undefined) return null
  if (typeof periodAmount !== 'string' || !POSITIVE_DECIMAL.test(periodAmount)) {
    return { error: 'periodAmount must be a positive integer written as a decimal string' }
  }
  if (!Number.isInteger(scoreThreshold) || scoreThreshold < 1 || scoreThreshold > 100) {
    return { error: 'scoreThreshold must be an integer between 1 and 100' }
  }
  // The contract needs a period count to create the agreement and the admin signs it as given: no default
  if (!Number.isInteger(periodCount) || periodCount < 1 || periodCount > MAX_PERIODS) {
    return { error: `periodCount must be an integer between 1 and ${MAX_PERIODS}` }
  }
  const mode = governanceMode ?? 'AUTO'
  if (mode !== 'AUTO' && mode !== 'HYBRID') {
    return { error: 'governanceMode must be AUTO or HYBRID' }
  }
  if (typeof body.producerAddress !== 'string' || !EVM_ADDRESS.test(body.producerAddress)) {
    return { error: 'producerAddress must be a 0x EVM address to be paid by the escrow contract' }
  }
  if (typeof funderAddress !== 'string' || !EVM_ADDRESS.test(funderAddress)) {
    return { error: 'funderAddress must be the 0x EVM address of the only account allowed to deposit' }
  }
  if (funderAddress.toLowerCase() === body.producerAddress.toLowerCase()) {
    return { error: 'funderAddress and producerAddress must be different accounts' }
  }
  return { terms: { periodAmount, scoreThreshold, governanceMode: mode, periodCount, funderAddress: funderAddress.toLowerCase() } }
}

// Fields of a new agreement and the database column types they must fit (base_value and hectares are Int).
// Returns the first invalid field, so the screen can point at it; null when all are valid.
function invalidBaseField(body: any): { field: string; error: string } | null {
  const positiveInt = (v: unknown) => Number.isSafeInteger(v) && (v as number) > 0
  const optional = (v: unknown, ok: (x: number) => boolean) => v === undefined || v === null || (typeof v === 'number' && Number.isFinite(v) && ok(v))
  if (typeof body.producerName !== 'string' || body.producerName.trim().length === 0 || body.producerName.length > 120) {
    return { field: 'producerName', error: 'producerName must be 1 to 120 characters' }
  }
  if (typeof body.producerAddress !== 'string' || body.producerAddress.length === 0 || body.producerAddress.length > 100) {
    return { field: 'producerAddress', error: 'producerAddress is required' }
  }
  if (!positiveInt(body.baseValue)) return { field: 'baseValue', error: 'baseValue must be a positive integer' }
  if (!positiveInt(body.hectares)) return { field: 'hectares', error: 'hectares must be a positive integer' }
  if (!optional(body.locationLat, x => x >= -90 && x <= 90)) return { field: 'locationLat', error: 'locationLat must be between -90 and 90' }
  if (!optional(body.locationLng, x => x >= -180 && x <= 180)) return { field: 'locationLng', error: 'locationLng must be between -180 and 180' }
  if (!optional(body.durationDays, x => Number.isSafeInteger(x) && x > 0 && x <= 36500)) return { field: 'durationDays', error: 'durationDays must be a positive integer' }
  return null
}

interface AgreementData {
  producerName: string
  producerAddress: string
  baseValue: number
  hectares: number
  locationLat?: number
  locationLng?: number
  durationDays?: number
  timestamp: number
}

interface CreateAgreementResponse {
  id: number
  blockchainId?: number | undefined
  transactionId?: string | undefined
  agreementHash: string
  producerName: string
  producerAddress: string
  baseValue: number
  hectares: number
  locationLat?: number | undefined
  locationLng?: number | undefined
  durationDays?: number | undefined
  createdAt: string
  // New fields for user signature flow
  transactionBytes?: string | undefined
  message?: string | undefined
  // Call the escrow admin (threshold) account must sign; then link it with link-onchain
  escrowCall?: {
    function: 'createAgreement'
    args: { producer: string; funder: string; periodAmount: string; scoreThreshold: number; mode: GovernanceMode; periodCount: number }
  }
}

// Body fields that must never be accepted when creating an agreement
const FORBIDDEN_CREATE_FIELDS = ['blockchainId', 'blockchain_id', 'signedTransaction'] as const

// On-chain balances are read through the Mirror Node, which is free and needs no key. Reads are
// cached briefly so page views stay well under the public Mirror Node rate limits.
const BALANCE_TTL_MS = 15_000
const BALANCE_CACHE_MAX = 500
// Revert selector of PESEscrowV3.AgreementNotFound(): the id is past agreementCount as seen by the Mirror Node
const AGREEMENT_NOT_FOUND = keccakId('AgreementNotFound()').slice(0, 10)

export default function agreementRoutes(
  hederaService: HederaService,
  database: PrismaDatabase,
  escrow?: Pick<EscrowService, 'getAgreement'>,
  balanceReader?: Pick<EscrowService, 'getAgreement'>
) {
  const router = express.Router()
  let mirrorReader = balanceReader
  // Linking always reads fresh on-chain state through the Mirror Node: no cache, never the paid query
  let linkReader: Pick<EscrowService, 'getAgreement'> | undefined = escrow
  const balanceCache = new Map<number, { at: number; value: EscrowAgreement }>()
  // Concurrent requests for the same agreement share one Mirror Node read
  const balanceInFlight = new Map<number, Promise<EscrowAgreement>>()

  async function readBalance(onchainId: number): Promise<EscrowAgreement> {
    const hit = balanceCache.get(onchainId)
    if (hit && Date.now() - hit.at < BALANCE_TTL_MS) return hit.value
    const pending = balanceInFlight.get(onchainId)
    if (pending) return pending
    mirrorReader ??= createMirrorEscrowReader()
    const read = mirrorReader.getAgreement(onchainId).then((value) => {
      if (balanceCache.size >= BALANCE_CACHE_MAX) balanceCache.delete(balanceCache.keys().next().value as number)
      balanceCache.set(onchainId, { at: Date.now(), value })
      return value
    }).finally(() => balanceInFlight.delete(onchainId))
    balanceInFlight.set(onchainId, read)
    return read
  }
  const authMiddleware = new AuthMiddleware(database)

  // Every agreements route requires an authenticated user.
  // Creating an agreement fixes baseValue/hectares (the payout basis), so it is restricted to MANAGER.
  router.use(authMiddleware.authenticate)

  router.post('/', 
    authMiddleware.requireRole('MANAGER'),
    async (req: Request, res: Response) => {
    try {
      // The on-chain ID must come from the contract's own transaction record, never from the
      // client: a caller-supplied ID could bind this agreement to another producer's agreement.
      // Client-signed creation is not implemented, so a signed transaction is rejected too.
      const body = req.body ?? {}
      const forbidden = FORBIDDEN_CREATE_FIELDS.filter(field => Object.prototype.hasOwnProperty.call(body, field))
      if (forbidden.length > 0) {
        return res.status(400).json({
          success: false,
          error: `Field(s) not accepted: ${forbidden.join(', ')}. The on-chain agreement ID is assigned by the contract.`,
          data: { code: 'FORBIDDEN_FIELD', fields: forbidden }
        } as ApiResponse)
      }

      const {
        producerName,
        producerAddress,
        baseValue,
        hectares,
        locationLat,
        locationLng,
        durationDays
      }: CreateAgreementWithSignatureRequest = body

      if (!producerName || !producerAddress || !baseValue || !hectares) {
        return res.status(400).json({
          success: false,
          error: 'Missing required fields: producerName, producerAddress, baseValue, hectares',
          data: { code: 'INVALID_INPUT' }
        } as ApiResponse)
      }
      const badField = invalidBaseField(body)
      if (badField) {
        return res.status(400).json({ success: false, error: badField.error, data: { code: 'INVALID_INPUT', field: badField.field } } as ApiResponse)
      }

      const parsedTerms = parseEscrowTerms(body)
      if (parsedTerms && 'error' in parsedTerms) {
        return res.status(400).json({ success: false, error: parsedTerms.error, data: { code: 'INVALID_INPUT' } } as ApiResponse)
      }
      const terms = parsedTerms && 'terms' in parsedTerms ? parsedTerms.terms : null

      // Monitoring station whose measurements score this agreement (optional at creation)
      const stationCode = body.stationCode
      if (stationCode !== undefined && (typeof stationCode !== 'string' || !STATION_CODE.test(stationCode))) {
        return res.status(400).json({ success: false, error: 'stationCode must be 6-20 upper-case letters or digits', data: { code: 'INVALID_INPUT', field: 'stationCode' } } as ApiResponse)
      }

      const agreementData: AgreementData = {
        producerName,
        producerAddress,
        baseValue,
        hectares,
        locationLat,
        locationLng,
        durationDays,
        timestamp: Date.now()
      }

      const agreementHash = crypto
        .createHash('sha256')
        .update(JSON.stringify(agreementData))
        .digest('hex')

      const agreementId = await database.createAgreement({
        agreementHash,
        producerName,
        producerAddress,
        baseValue,
        hectares,
        locationLat,
        locationLng,
        durationDays,
        periodAmount: terms?.periodAmount ?? null,
        scoreThreshold: terms?.scoreThreshold ?? null,
        governanceMode: terms?.governanceMode,
        periodCount: terms?.periodCount ?? null,
        stationCode: stationCode ?? null,
        funderAddress: terms?.funderAddress ?? null
      })

      // The server never creates the escrow agreement: createAgreement is restricted to the admin
      // (threshold) account. The manager links the on-chain agreement afterwards with link-onchain.
      const response: ApiResponse<CreateAgreementResponse> = {
        success: true,
        data: {
          id: agreementId,
          escrowCall: terms ? {
            function: 'createAgreement',
            args: {
              producer: producerAddress.toLowerCase(),
              funder: terms.funderAddress,
              periodAmount: terms.periodAmount,
              scoreThreshold: terms.scoreThreshold,
              mode: terms.governanceMode,
              periodCount: terms.periodCount
            }
          } : undefined,
          agreementHash,
          producerName,
          producerAddress,
          baseValue,
          hectares,
          locationLat,
          locationLng,
          durationDays,
          createdAt: new Date().toISOString()
        }
      }

      res.status(201).json(response)
    } catch (error) {
      sendServerError(res, error, 'Failed to create agreement', 'agreements.failedToCreateAgreement')
    }
  })

  // Link a local agreement to the escrow agreement created by the admin account. The on-chain
  // state is the proof: producer, amount, threshold and mode must match the local terms exactly.
  router.post('/:id/link-onchain',
    authMiddleware.requireRole('MANAGER'),
    async (req: Request, res: Response) => {
    // Each refusal carries a stable code so the screen can say what to do in the user's language
    const fail = (status: number, error: string, code: string, extra?: Record<string, unknown>) =>
      res.status(status).json({ success: false, error, data: { code, ...(extra ?? {}) } } as ApiResponse)
    try {
      const id = parseIdParam(req.params.id)
      const { onchainAgreementId, transactionId } = req.body ?? {}
      if (id === null) {
        return fail(400, 'Invalid agreement ID', 'INVALID_INPUT')
      }
      if (!Number.isSafeInteger(onchainAgreementId) || onchainAgreementId < 0) {
        return fail(400, 'onchainAgreementId must be a non-negative integer', 'INVALID_INPUT', { field: 'onchainAgreementId' })
      }
      if (transactionId !== undefined && (typeof transactionId !== 'string' || !TRANSACTION_ID.test(transactionId))) {
        return fail(400, 'transactionId must look like 0.0.1234@1700000000.000000001', 'INVALID_INPUT', { field: 'transactionId' })
      }

      const agreement = await database.getAgreement(id)
      if (!agreement) {
        return fail(404, 'Agreement not found', 'NOT_FOUND')
      }
      // On-chain IDs start at 0, so only null means "not linked"
      if (agreement.blockchain_id != null) {
        return fail(409, 'Agreement is already linked to an on-chain agreement', 'ALREADY_LINKED')
      }
      if (agreement.period_amount == null || agreement.score_threshold == null || !EVM_ADDRESS.test(agreement.producer_address)) {
        return fail(409, 'Agreement has no escrow terms or no EVM producer address to compare with the chain', 'NO_ESCROW_TERMS')
      }
      if (!agreement.investor_address || !EVM_ADDRESS.test(agreement.investor_address)) {
        return fail(409, 'Agreement has no funder address to compare with the chain', 'NO_FUNDER')
      }

      let onchain
      try {
        linkReader ??= createMirrorEscrowReader()
        onchain = await linkReader.getAgreement(onchainAgreementId)
      } catch (error) {
        // The Mirror Node trails consensus by a few seconds: a new agreement can still look missing
        if (error instanceof MirrorReadError && error.code === 'REVERTED' && error.revertData?.toLowerCase() === AGREEMENT_NOT_FOUND) {
          res.set('Retry-After', '5')
          return fail(409, `On-chain agreement ${onchainAgreementId} is not visible on the Mirror Node yet (or does not exist); try again in a few seconds`, 'NOT_VISIBLE_YET', { retryAfterSeconds: 5 })
        }
        return sendServerError(res, error, 'Could not read the on-chain agreement', 'agreements.linkRead', 502, { code: 'LEDGER_UNAVAILABLE' })
      }

      const mismatches = [
        onchain.producer.toLowerCase() !== agreement.producer_address.toLowerCase() && 'producer',
        onchain.funder.toLowerCase() !== agreement.investor_address.toLowerCase() && 'funder',
        onchain.periodAmount !== agreement.period_amount && 'periodAmount',
        onchain.scoreThreshold !== agreement.score_threshold && 'scoreThreshold',
        onchain.mode !== agreement.governance_mode && 'governanceMode',
        // Agreements stored before escrow v3.2 hold no local count to compare with
        agreement.period_count != null && onchain.periodCount !== agreement.period_count && 'periodCount',
        !onchain.active && 'active'
      ].filter(Boolean)
      if (mismatches.length > 0) {
        return fail(409, `On-chain agreement ${onchainAgreementId} does not match the local terms: ${mismatches.join(', ')}`, 'TERMS_MISMATCH', { mismatches })
      }

      try {
        if (!(await database.linkAgreementOnchain(id, onchainAgreementId, transactionId ?? null))) {
          return fail(409, 'Agreement is already linked to an on-chain agreement', 'ALREADY_LINKED')
        }
      } catch (error) {
        if (isUniqueViolation(error)) {
          return fail(409, `On-chain agreement ${onchainAgreementId} is already linked to another agreement`, 'ONCHAIN_ALREADY_LINKED')
        }
        throw error
      }

      res.json({ success: true, data: { id, blockchainId: onchainAgreementId, transactionId: transactionId ?? null } } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to link agreement', 'agreements.failedToLinkAgreement')
    }
  })

  router.get('/', 
    authMiddleware.blockProducersFromAllAgreements,
    async (req: Request, res: Response) => {
    try {
      const agreements = await database.getAllAgreements()
      const response: ApiResponse = {
        success: true,
        data: agreements
      }
      res.json(response)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch agreements', 'agreements.failedToFetchAgreements')
    }
  })

  router.get('/producer/:address', async (req: Request, res: Response) => {
    try {
      const producerAddress = req.params.address
      if (!canReadAddress(viewerOf(req), producerAddress)) {
        return res.status(ACCESS_DENIED_STATUS).json({ success: false, error: 'Access denied' } as ApiResponse)
      }
      const agreements = await database.getAgreementsByProducer(producerAddress)
      res.json({ success: true, data: { agreements, producerAddress, totalAgreements: agreements.length } } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch agreements for producer', 'agreements.byProducer')
    }
  })

  router.get('/:id/balance', async (req: Request, res: Response) => {
    const fail = (status: number, error: string) => res.status(status).json({ success: false, error } as ApiResponse)
    try {
      const id = parseIdParam(req.params.id)
      if (id === null) return fail(400, 'Invalid agreement ID')
      const agreement = await database.getAgreement(id)
      if (!agreement || !agreement.is_active) {
        return fail(404, 'Agreement not found')
      }
      if (!canReadAgreement(viewerOf(req), agreement)) {
        return fail(ACCESS_DENIED_STATUS, 'Access denied')
      }
      // On-chain IDs start at 0, so only null means "not linked"
      if (agreement.blockchain_id == null) {
        return fail(409, 'Agreement is not linked to an on-chain agreement')
      }

      let onchain: EscrowAgreement
      try {
        onchain = await readBalance(agreement.blockchain_id)
      } catch (error) {
        return sendServerError(res, error, 'Could not read the on-chain balance', 'agreements.balanceRead', 502)
      }

      // Same formula as the contract's free balance; BigInt keeps tinybar amounts exact
      const free = BigInt(onchain.deposited) - BigInt(onchain.released) - BigInt(onchain.refunded) - BigInt(onchain.committed)
      res.json({
        success: true,
        data: {
          agreementId: agreement.id,
          onchainId: agreement.blockchain_id,
          unit: 'tinybar',
          // The only account the contract accepts deposits from (lower-case 0x address)
          funder: onchain.funder,
          deposited: onchain.deposited,
          released: onchain.released,
          refunded: onchain.refunded,
          committed: onchain.committed,
          free: free.toString(),
          periodAmount: onchain.periodAmount,
          scoreThreshold: onchain.scoreThreshold,
          mode: onchain.mode,
          active: onchain.active,
          // Periods the agreement may open, and how many it has opened so far
          periodCount: onchain.periodCount,
          periodsOpened: onchain.periodsOpened,
          source: 'mirror-node',
          readAt: new Date().toISOString()
        }
      } as ApiResponse)
    } catch (error) {
      return sendServerError(res, error, 'Failed to fetch the balance', 'agreements.balance')
    }
  })

  // Loads an active agreement the caller may read; answers 400/404/403 itself and returns null then.
  async function readableAgreement(req: Request, res: Response) {
    const id = parseIdParam(req.params.id)
    if (id === null) {
      res.status(400).json({ success: false, error: 'Invalid agreement ID' } as ApiResponse)
      return null
    }
    const agreement = await database.getAgreement(id)
    if (!agreement) {
      res.status(404).json({ success: false, error: 'Agreement not found' } as ApiResponse)
      return null
    }
    if (!canReadAgreement(viewerOf(req), agreement)) {
      res.status(ACCESS_DENIED_STATUS).json({ success: false, error: 'Access denied' } as ApiResponse)
      return null
    }
    return agreement
  }

  router.get('/:id', async (req: Request, res: Response) => {
    try {
      const agreement = await readableAgreement(req, res)
      if (!agreement) return
      res.json({ success: true, data: agreement } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch agreement', 'agreements.get')
    }
  })

  router.get('/:id/payments', async (req: Request, res: Response) => {
    try {
      const agreement = await readableAgreement(req, res)
      if (!agreement) return
      const payments = await database.getPaymentsByAgreement(agreement.id)
      res.json({ success: true, data: payments } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch payments', 'agreements.payments')
    }
  })

  return router
}
