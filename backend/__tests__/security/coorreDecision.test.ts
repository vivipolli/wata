/**
 * The coorre-decision/1 document and its evidence hash. The builder must reproduce, byte for byte,
 * the document the testnet pilot anchored before the builder existed, so the hashes already on the
 * ledger and new ones follow one format.
 */
import crypto from 'crypto'
import { GATE_IFACE, buildDecisionDocument, encodeDecide, gateErrorName, jcs } from '../../src/lib/coorreDecision'

const sha = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex')
// The pilot's original inline serializer and document, kept here as the reference.
const pilotJcs = (v: any): string => Array.isArray(v) ? '[' + v.map(pilotJcs).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + pilotJcs(v[k])).join(',') + '}' : JSON.stringify(v)

const ESCROW = '0x0000000000000000000000000000000000aa8f45'
const DELEGATE = '0x3a64e56bc635ef3dcd716ae2580d632fd1f57efa'
const MANDATE = '03bcb244b43911733f19e124dba1543610d4d2ea498e8dd1c913e77449940009'
const AUDIT = '0x' + 'AB'.repeat(32)

describe('buildDecisionDocument', () => {
  it('reproduces the pilot document and evidence hash exactly', () => {
    const caseRef = `urn:coorre:case:wata:296:${ESCROW}:2:7`
    const pilotDoc = { format: 'coorre-decision/1', hostId: 'wata', decisionPoint: 'approve-or-reject-period', case_ref: caseRef, case_id: sha(caseRef), chainId: 296, escrow: ESCROW, agreementId: '2', periodId: '7', auditHash: AUDIT.replace(/^0x/, '').toLowerCase(), score: '82', scoreVersion: '1', verdict: 'approve', mandateId: MANDATE, delegate: DELEGATE, path: 'A' }
    const { document, evidenceHash } = buildDecisionDocument({ chainId: 296, escrow: ESCROW, agreementId: 2, periodId: 7, auditHash: AUDIT, score: 82, scoreVersion: 1, verdict: 'approve', mandateId: '0x' + MANDATE, delegate: DELEGATE })
    expect(document).toEqual(pilotDoc)
    expect(jcs(document)).toBe(pilotJcs(pilotDoc))
    expect(evidenceHash).toBe(sha(pilotJcs(pilotDoc)))
  })

  it('is deterministic and changes the hash when any decision field changes', () => {
    const base = { chainId: 296, escrow: ESCROW, agreementId: 2, periodId: 7, auditHash: AUDIT, score: 82, scoreVersion: 1, verdict: 'approve' as const, mandateId: MANDATE, delegate: DELEGATE }
    const h = buildDecisionDocument(base).evidenceHash
    expect(buildDecisionDocument({ ...base }).evidenceHash).toBe(h)
    for (const patch of [{ verdict: 'reject' as const }, { periodId: 8 }, { agreementId: 3 }, { score: 81 }, { delegate: '0x969a25e77253faf63951791d3d83b454ee759f40' }]) {
      expect(buildDecisionDocument({ ...base, ...patch }).evidenceHash).not.toBe(h)
    }
  })

  it('refuses malformed input instead of anchoring a malformed document', () => {
    const base = { chainId: 296, escrow: ESCROW, agreementId: 2, periodId: 7, auditHash: AUDIT, score: 82, scoreVersion: 1, verdict: 'approve' as const, mandateId: MANDATE, delegate: DELEGATE }
    for (const patch of [{ escrow: 'nope' }, { delegate: '0x12' }, { agreementId: -1 }, { periodId: 1.5 }, { auditHash: 'zz' }, { mandateId: '00' }, { score: 101 }, { verdict: 'maybe' as any }, { chainId: 0 }]) {
      expect(() => buildDecisionDocument({ ...base, ...patch })).toThrow()
    }
  })

  it('encodes the gate call with the document fields and the verdict code', () => {
    const { document, evidenceHash } = buildDecisionDocument({ chainId: 296, escrow: ESCROW, agreementId: 2, periodId: 7, auditHash: AUDIT, score: 82, scoreVersion: 1, verdict: 'reject', mandateId: MANDATE, delegate: DELEGATE })
    const tx = GATE_IFACE.parseTransaction({ data: encodeDecide(document, evidenceHash) })!
    expect(tx.name).toBe('decide')
    expect(tx.args.mandateId).toBe('0x' + MANDATE)
    expect(tx.args.agreementId).toBe(2n)
    expect(tx.args.periodId).toBe(7n)
    expect(tx.args.auditHash).toBe(AUDIT.toLowerCase())
    expect(Number(tx.args.verdict)).toBe(2)
    expect(tx.args.evidenceHash).toBe('0x' + evidenceHash)
  })

  it('names gate errors from revert data and nothing else', () => {
    expect(gateErrorName(GATE_IFACE.encodeErrorResult('AlreadyDecided', []))).toBe('AlreadyDecided')
    expect(gateErrorName('0xdeadbeef')).toBeNull()
    expect(gateErrorName(undefined)).toBeNull()
  })
})
