import crypto from 'crypto'
import { Interface } from 'ethers'

/**
 * CoorRe decision documents ('coorre-decision/1') and the gate calls that anchor them.
 * The evidence hash anchored on-chain is SHA-256 over the JCS (sorted keys, no whitespace)
 * serialization of the document; every value is a string so the serialization is unambiguous.
 */

export const GATE_ABI = [
  'function decide(bytes32 mandateId, uint256 agreementId, uint256 periodId, bytes32 auditHash, uint8 verdict, bytes32 evidenceHash) returns (bool)',
  'function getMandate(bytes32 mandateId) view returns (tuple(tuple(uint64 validFrom, uint64 validUntil, uint8 quorum, bool allAgreements, bool allowApprove, bool allowReject, bool allowReview, bool hasAutonomyLimit, uint256 autonomyLimit) terms, address issuer, bool registered, bool revoked, uint64 revokedAt))',
  'function delegateKind(bytes32 mandateId, address delegate) view returns (uint8)',
  'function agreementInScope(bytes32 mandateId, uint256 agreementId) view returns (bool)',
  'function escrow() view returns (address)',
  'event DecisionAnchored(bytes32 indexed mandateId, uint256 indexed agreementId, uint256 indexed periodId, bytes32 auditHash, uint8 verdict, address delegate, uint8 kind, bytes32 evidenceHash, uint64 blockTimestamp, bool executedOnEscrow)',
  'error ZeroAddress()', 'error NotIssuer()', 'error IssuerNotAdmin()', 'error InvalidTerms()', 'error MandateExists()',
  'error UnknownMandate()', 'error MandateNotActive()', 'error UnauthorizedActor()', 'error OutOfScope()',
  'error PeriodNotPending()', 'error PeriodNotInReview()', 'error AuditHashMismatch()', 'error DeadlinePassed()',
  'error SubmitterCannotDecide()', 'error MandateExceeded()', 'error AlreadyDecided()', 'error InvalidVerdict()'
]
export const GATE_IFACE = new Interface(GATE_ABI)

export const VERDICT_CODE = { approve: 1, reject: 2 } as const
export type Verdict = keyof typeof VERDICT_CODE
export const KIND_HUMAN = 1

const HEX32 = /^(0x)?[0-9a-fA-F]{64}$/
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/

export const sha256Hex = (s: string): string => crypto.createHash('sha256').update(s, 'utf8').digest('hex')

/** JCS for the JSON values used here (strings, numbers, booleans, null, arrays, plain objects). */
export function jcs(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(jcs).join(',') + ']'
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + jcs(o[k])).join(',') + '}'
  }
  if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('JCS: non-finite number')
  return JSON.stringify(v)
}

export interface DecisionInput {
  chainId: number
  escrow: string
  agreementId: number
  periodId: number
  // 64 hex characters, with or without 0x
  auditHash: string
  score: number
  scoreVersion: number
  verdict: Verdict
  mandateId: string
  delegate: string
}

export interface DecisionDocument {
  format: 'coorre-decision/1'
  hostId: 'wata'
  decisionPoint: 'approve-or-reject-period'
  case_ref: string
  case_id: string
  chainId: number
  escrow: string
  agreementId: string
  periodId: string
  auditHash: string
  score: string
  scoreVersion: string
  verdict: Verdict
  mandateId: string
  delegate: string
  path: 'A'
}

function requireInput(i: DecisionInput) {
  if (!Number.isSafeInteger(i.chainId) || i.chainId <= 0) throw new Error('chainId must be a positive integer')
  if (!EVM_ADDRESS.test(i.escrow) || !EVM_ADDRESS.test(i.delegate)) throw new Error('escrow and delegate must be EVM addresses')
  if (!Number.isSafeInteger(i.agreementId) || i.agreementId < 0) throw new Error('agreementId must be a non-negative integer')
  if (!Number.isSafeInteger(i.periodId) || i.periodId < 0) throw new Error('periodId must be a non-negative integer')
  if (!HEX32.test(i.auditHash) || !HEX32.test(i.mandateId)) throw new Error('auditHash and mandateId must be 32-byte hex')
  if (!Number.isInteger(i.score) || i.score < 0 || i.score > 100) throw new Error('score must be an integer from 0 to 100')
  if (!Number.isInteger(i.scoreVersion) || i.scoreVersion < 0) throw new Error('scoreVersion must be a non-negative integer')
  if (!(i.verdict in VERDICT_CODE)) throw new Error('verdict must be approve or reject')
}

const strip0x = (h: string) => h.replace(/^0x/i, '').toLowerCase()

/** Builds the decision document and its evidence hash. Same input, same bytes, same hash. */
export function buildDecisionDocument(i: DecisionInput): { document: DecisionDocument; evidenceHash: string } {
  requireInput(i)
  const escrow = i.escrow.toLowerCase()
  const caseRef = `urn:coorre:case:wata:${i.chainId}:${escrow}:${i.agreementId}:${i.periodId}`
  const document: DecisionDocument = {
    format: 'coorre-decision/1',
    hostId: 'wata',
    decisionPoint: 'approve-or-reject-period',
    case_ref: caseRef,
    case_id: sha256Hex(caseRef),
    chainId: i.chainId,
    escrow,
    agreementId: String(i.agreementId),
    periodId: String(i.periodId),
    auditHash: strip0x(i.auditHash),
    score: String(i.score),
    scoreVersion: String(i.scoreVersion),
    verdict: i.verdict,
    mandateId: strip0x(i.mandateId),
    delegate: i.delegate.toLowerCase(),
    path: 'A'
  }
  return { document, evidenceHash: sha256Hex(jcs(document)) }
}

/** Call data of gate.decide for a built document. */
export function encodeDecide(d: DecisionDocument, evidenceHash: string): string {
  return GATE_IFACE.encodeFunctionData('decide', [
    '0x' + d.mandateId, BigInt(d.agreementId), BigInt(d.periodId), '0x' + d.auditHash, VERDICT_CODE[d.verdict], '0x' + strip0x(evidenceHash)
  ])
}

/** Name of a gate custom error from revert data, or null when it is not one of the gate's errors. */
export function gateErrorName(revertData: string | undefined): string | null {
  if (!revertData || revertData.length < 10) return null
  try {
    return GATE_IFACE.parseError(revertData)?.name ?? null
  } catch { // guard-allow: swallow-catch parseError throws for selectors that are not gate errors; null is the documented answer and the caller reports the raw selector
    return null
  }
}
