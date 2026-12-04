/**
 * CoorRe mandate documents (format coorre-mandate/1). One builder for every caller: the mandate id
 * registered on-chain is the SHA-256 of the JCS (RFC 8785) form of this document, and the on-chain
 * terms are derived from the same document, so the id and the terms can never diverge.
 * The shape reproduces the live mandate 03bcb244... registered on testnet on 2026-10-26.
 */
import fs from 'fs'
import { jcs, sha256Hex, KIND_HUMAN } from './coorreDecision'

export type MandateVerdict = 'approve' | 'reject' | 'review'
export type MandateMode = 'AUTO' | 'HYBRID'

export interface MandateDelegate {
  // Hedera account id of the delegate (0.0.x)
  account: string
  // EVM address the delegate signs with
  address: string
  kind: 'human'
}

export interface MandateDocument {
  autonomyLimit: null
  chainId: number
  delegates: MandateDelegate[]
  escrow: string
  evidenceRule: string
  format: 'coorre-mandate/1'
  gate: string
  hostId: 'wata'
  issuer: string
  quorum: number
  scope: { agreements: 'all'; modes: MandateMode[]; verdicts: MandateVerdict[] }
  validFrom: number
  validUntil: number
}

export interface MandateInput {
  chainId: number
  escrow: string
  gate: string
  issuer: string
  delegates: Array<{ account: string; address: string }>
  validFrom: number
  validUntil: number
  quorum?: number
  modes?: MandateMode[]
  verdicts?: MandateVerdict[]
}

export const EVIDENCE_RULE = 'the decision names the audit document whose SHA-256 is the period auditHash'
const EVM = /^0x[0-9a-f]{40}$/
const ACCOUNT = /^\d+\.\d+\.\d+$/
const VERDICTS: MandateVerdict[] = ['approve', 'reject', 'review']

/** Builds the mandate document and its id; refuses anything the gate or the format would not accept. */
export function buildMandateDocument(i: MandateInput): { document: MandateDocument; mandateId: string } {
  const lower = (name: string, v: string) => {
    const s = String(v).toLowerCase()
    if (!EVM.test(s)) throw new Error(`${name} must be a 0x EVM address`)
    return s
  }
  if (!Number.isSafeInteger(i.chainId) || i.chainId <= 0) throw new Error('chainId must be a positive integer')
  if (!Number.isSafeInteger(i.validFrom) || !Number.isSafeInteger(i.validUntil) || i.validFrom <= 0 || i.validUntil <= i.validFrom) {
    throw new Error('validFrom and validUntil must be unix seconds with validUntil after validFrom')
  }
  if (i.delegates.length === 0) throw new Error('A mandate needs at least one delegate')
  const delegates = i.delegates.map((d, n) => {
    if (!ACCOUNT.test(d.account)) throw new Error(`delegate ${n} account must look like 0.0.1234`)
    return { account: d.account, address: lower(`delegate ${n} address`, d.address), kind: 'human' as const }
  })
  if (new Set(delegates.map(d => d.address)).size !== delegates.length) throw new Error('Delegates must be distinct')
  const quorum = i.quorum ?? 1
  if (!Number.isInteger(quorum) || quorum < 1 || quorum > delegates.length) throw new Error('quorum must be between 1 and the number of delegates')
  const verdicts = i.verdicts ?? VERDICTS
  if (verdicts.length === 0 || verdicts.some(v => !VERDICTS.includes(v))) throw new Error('verdicts must be approve, reject or review')
  const document: MandateDocument = {
    autonomyLimit: null,
    chainId: i.chainId,
    delegates,
    escrow: lower('escrow', i.escrow),
    evidenceRule: EVIDENCE_RULE,
    format: 'coorre-mandate/1',
    gate: lower('gate', i.gate),
    hostId: 'wata',
    issuer: lower('issuer', i.issuer),
    quorum,
    scope: { agreements: 'all', modes: i.modes ?? ['HYBRID'], verdicts },
    validFrom: i.validFrom,
    validUntil: i.validUntil
  }
  return { document, mandateId: '0x' + mandateIdOf(document) }
}

/** SHA-256 (hex, no 0x) of the JCS form of a mandate document. */
export function mandateIdOf(document: MandateDocument): string {
  return sha256Hex(jcs(document))
}

/**
 * Writes the document (JCS text, mode 644), reads it back and returns what was read only if it hashes to
 * the expected id. Registration must use what this returns, never the in-memory object.
 */
export function storeMandateDocument(file: string, document: MandateDocument, expectedId: string,
  io: { write: (file: string, text: string) => void; read: (file: string) => string } = {
    write: (f, t) => fs.writeFileSync(f, t, { mode: 0o644 }),
    read: f => fs.readFileSync(f, 'utf8')
  }): MandateDocument {
  io.write(file, jcs(document))
  const stored = io.read(file)
  const id = '0x' + sha256Hex(stored)
  if (id !== expectedId.toLowerCase()) throw new Error(`The stored mandate document ${file} hashes to ${id}, not ${expectedId}; nothing was registered`)
  const parsed = JSON.parse(stored) as MandateDocument
  if ('0x' + mandateIdOf(parsed) !== id) throw new Error(`The stored mandate document ${file} is not in canonical form; nothing was registered`)
  return parsed
}

/** Arguments of CoorReMandateGate.registerMandate, derived only from the document. */
export function registerMandateArgs(document: MandateDocument): {
  mandateId: string
  terms: [number, number, number, boolean, boolean, boolean, boolean, boolean, bigint]
  delegates: string[]
  kinds: number[]
  agreements: bigint[]
} {
  const v = document.scope.verdicts
  return {
    mandateId: '0x' + mandateIdOf(document),
    terms: [
      document.validFrom, document.validUntil, document.quorum,
      document.scope.agreements === 'all',
      v.includes('approve'), v.includes('reject'), v.includes('review'),
      document.autonomyLimit !== null, 0n
    ],
    delegates: document.delegates.map(d => d.address),
    kinds: document.delegates.map(() => KIND_HUMAN),
    agreements: []
  }
}
