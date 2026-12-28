/**
 * The coorre-decision/1 document and its evidence hash. The builder must reproduce, byte for byte,
 * the document the testnet pilot anchored before the builder existed, so the hashes already on the
 * ledger and new ones follow one format.
 */
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { Interface } from 'ethers'
import { GATE_ABI, GATE_IFACE, buildDecisionDocument, buildReopenDocument, encodeDecide, encodeReopen, gateErrorName, jcs } from '../../src/lib/coorreDecision'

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

describe('gate ABI', () => {
  it('matches the compiled CoorReMandateGate artifact fragment by fragment, reopen included', () => {
    const file = path.join(__dirname, '..', '..', '..', 'contracts', 'artifacts', 'contracts', 'CoorReMandateGate.sol', 'CoorReMandateGate.json')
    const artifact = new Interface(JSON.parse(fs.readFileSync(file, 'utf8')).abi)
    const embedded = new Interface(GATE_ABI)
    const seen: string[] = []
    // Parameter names may differ; the signature (selector or topic) and the mutability may not
    embedded.forEachFunction(f => { seen.push(f.name); const a = artifact.getFunction(f.name)!; expect(f.selector).toBe(a.selector); expect(f.stateMutability).toBe(a.stateMutability); expect(f.outputs.map(o => o.baseType)).toEqual(a.outputs.map(o => o.baseType)) })
    embedded.forEachEvent(e => { seen.push(e.name); expect(e.topicHash).toBe(artifact.getEvent(e.name)!.topicHash) })
    embedded.forEachError(e => { seen.push(e.name); expect(e.selector).toBe(artifact.getError(e.name)!.selector) })
    expect(seen).toEqual(expect.arrayContaining(['reopen', 'ReopenDecided', 'PeriodNotBelowThreshold', 'InvalidReason']))
  })
})

describe('buildReopenDocument', () => {
  const base = { chainId: 296, escrow: ESCROW, agreementId: 2, periodId: 7, auditHash: AUDIT, score: 40, scoreVersion: 1, mandateId: '0x' + MANDATE, delegate: DELEGATE, reason: 'Duas medições de março foram corrigidas pelo laboratório.' }

  it('hashes the UTF-8 bytes of the reason text exactly as written, as the CoorRe adapter does, and keeps the text out of the document', () => {
    const { document, reasonHash } = buildReopenDocument(base)
    // Known vector, computed outside this code: printf '%s' "<text>" | sha256sum
    expect(reasonHash).toBe('fd6adf29415bda94779734e9ac1729f8194f0fde2d9c3a428ea505b84876bf8e')
    expect(reasonHash).toBe(sha(base.reason))
    // Spaces around the text are part of the text: another text, another hash
    expect(buildReopenDocument({ ...base, reason: ` ${base.reason} ` }).reasonHash).toBe('623ad92b441afe8cd21bf9dec6875efafa12776380de91fb442720593926e196')
    expect(JSON.stringify(document)).not.toContain('laboratório')
    expect(document).toMatchObject({ format: 'coorre-decision/1', decisionPoint: 'reopen-below-threshold-period', verdict: 'reopen', reasonHash, periodId: '7', auditHash: AUDIT.slice(2).toLowerCase() })
  })

  it('changes the evidence hash when the reason or the score being reopened changes', () => {
    const h = buildReopenDocument(base).evidenceHash
    expect(buildReopenDocument({ ...base }).evidenceHash).toBe(h)
    expect(buildReopenDocument({ ...base, reason: base.reason + ' Outra.' }).evidenceHash).not.toBe(h)
    expect(buildReopenDocument({ ...base, auditHash: '0x' + 'cd'.repeat(32) }).evidenceHash).not.toBe(h)
  })

  it('refuses a reason that is too short, too long or not text', () => {
    for (const reason of ['', '   ', 'curto', '          curto   ', 'x'.repeat(2001), 5 as any]) expect(() => buildReopenDocument({ ...base, reason })).toThrow()
  })

  it('uses the gate reopen selector of escrow v3.2 (0x364d24af)', () => {
    expect(GATE_IFACE.getFunction('reopen')!.selector).toBe('0x364d24af')
    const { document, evidenceHash } = buildReopenDocument(base)
    expect(encodeReopen(document, evidenceHash).slice(0, 10)).toBe('0x364d24af')
  })

  it('encodes the gate reopen call with the audit hash that was scored, the reason hash and the evidence hash', () => {
    const { document, evidenceHash, reasonHash } = buildReopenDocument(base)
    const tx = GATE_IFACE.parseTransaction({ data: encodeReopen(document, evidenceHash) })!
    expect(tx.name).toBe('reopen')
    expect(tx.args.mandateId).toBe('0x' + MANDATE)
    expect(tx.args.agreementId).toBe(2n)
    expect(tx.args.periodId).toBe(7n)
    expect(tx.args.auditHash).toBe(AUDIT.toLowerCase())
    expect(tx.args.reasonHash).toBe('0x' + reasonHash)
    expect(tx.args.evidenceHash).toBe('0x' + evidenceHash)
  })
})
