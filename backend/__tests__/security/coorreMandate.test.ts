/**
 * CoorRe mandate documents: the builder must reproduce, byte for byte, the live mandate registered on
 * testnet on 2026-10-26 (id 03bcb244..., the SHA-256 of its JCS document), and the on-chain terms must
 * come from the same document. The fixture holds only public addresses and account ids.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { buildMandateDocument, mandateIdOf, registerMandateArgs, storeMandateDocument, MandateDocument } from '../../src/lib/coorreMandate'
import { jcs } from '../../src/lib/coorreDecision'

const LIVE_ID = '03bcb244b43911733f19e124dba1543610d4d2ea498e8dd1c913e77449940009'
// Canonical document of the live mandate (recovered and checked against the on-chain id)
const LIVE: MandateDocument = {
  autonomyLimit: null,
  chainId: 296,
  delegates: [{ account: '0.0.11173445', address: '0x3a64e56bc635ef3dcd716ae2580d632fd1f57efa', kind: 'human' }],
  escrow: '0x0000000000000000000000000000000000aa8f45',
  evidenceRule: 'the decision names the audit document whose SHA-256 is the period auditHash',
  format: 'coorre-mandate/1',
  gate: '0x0000000000000000000000000000000000aa9e18',
  hostId: 'wata',
  issuer: '0x0000000000000000000000000000000000aa7e44',
  quorum: 1,
  scope: { agreements: 'all', modes: ['HYBRID'], verdicts: ['approve', 'reject', 'review'] },
  validFrom: 1793042706,
  validUntil: 1800818706
}
const LIVE_INPUT = {
  chainId: 296, escrow: LIVE.escrow, gate: LIVE.gate, issuer: LIVE.issuer,
  delegates: [{ account: '0.0.11173445', address: '0x3A64E56BC635EF3DCD716AE2580D632FD1F57EFA' }],
  validFrom: LIVE.validFrom, validUntil: LIVE.validUntil
}

describe('buildMandateDocument', () => {
  it('reproduces the live mandate document and its on-chain id byte for byte', () => {
    expect(mandateIdOf(LIVE)).toBe(LIVE_ID)
    const { document, mandateId } = buildMandateDocument(LIVE_INPUT)
    expect(jcs(document)).toBe(jcs(LIVE))
    expect(mandateId).toBe('0x' + LIVE_ID)
  })

  it('changes the id when any field changes', () => {
    const base = buildMandateDocument(LIVE_INPUT).mandateId
    expect(buildMandateDocument({ ...LIVE_INPUT, validUntil: LIVE.validUntil + 1 }).mandateId).not.toBe(base)
    expect(buildMandateDocument({ ...LIVE_INPUT, chainId: 298 }).mandateId).not.toBe(base)
    expect(buildMandateDocument({ ...LIVE_INPUT, verdicts: ['approve', 'reject'] }).mandateId).not.toBe(base)
  })

  it('refuses malformed input', () => {
    expect(() => buildMandateDocument({ ...LIVE_INPUT, delegates: [] })).toThrow('at least one delegate')
    expect(() => buildMandateDocument({ ...LIVE_INPUT, escrow: '0.0.11177797' })).toThrow('escrow')
    expect(() => buildMandateDocument({ ...LIVE_INPUT, validUntil: LIVE.validFrom })).toThrow('validUntil')
    expect(() => buildMandateDocument({ ...LIVE_INPUT, delegates: [{ account: 'x', address: LIVE.delegates[0].address }] })).toThrow('account')
    expect(() => buildMandateDocument({ ...LIVE_INPUT, quorum: 2 })).toThrow('quorum')
    expect(() => buildMandateDocument({ ...LIVE_INPUT, delegates: [LIVE_INPUT.delegates[0], LIVE_INPUT.delegates[0]] })).toThrow('distinct')
  })
})

describe('registerMandateArgs', () => {
  it('derives the on-chain terms only from the document', () => {
    const args = registerMandateArgs(LIVE)
    expect(args.mandateId).toBe('0x' + LIVE_ID)
    expect(args.terms).toEqual([1793042706, 1800818706, 1, true, true, true, true, false, 0n])
    expect(args.delegates).toEqual(['0x3a64e56bc635ef3dcd716ae2580d632fd1f57efa'])
    expect(args.kinds).toEqual([1])
    expect(args.agreements).toEqual([])
  })

  it('follows the document when it narrows the verdicts, so terms and id can never diverge', () => {
    const { document } = buildMandateDocument({ ...LIVE_INPUT, verdicts: ['approve'] })
    const args = registerMandateArgs(document)
    expect(args.terms.slice(4, 7)).toEqual([true, false, false])
    expect(args.mandateId).toBe('0x' + mandateIdOf(document))
  })
})

describe('storeMandateDocument', () => {
  it('writes the canonical JCS text with mode 644 and returns what it read back', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mandate-'))
    const file = path.join(dir, 'm.json')
    const back = storeMandateDocument(file, LIVE, '0x' + LIVE_ID)
    expect(back).toEqual(LIVE)
    expect(fs.readFileSync(file, 'utf8')).toBe(jcs(LIVE))
    expect(fs.statSync(file).mode & 0o777).toBe(0o644)
    fs.rmSync(dir, { recursive: true })
  })

  it('refuses to hand terms over when the file read back is not the document of that id', () => {
    const files: Record<string, string> = {}
    const tampering = { write: (f: string, t: string) => { files[f] = t.replace('"quorum":1', '"quorum":2') }, read: (f: string) => files[f] }
    expect(() => storeMandateDocument('m.json', LIVE, '0x' + LIVE_ID, tampering)).toThrow('nothing was registered')
    const reformatting = { write: (f: string, t: string) => { files[f] = JSON.stringify(JSON.parse(t), null, 2) }, read: (f: string) => files[f] }
    expect(() => storeMandateDocument('m.json', LIVE, '0x' + LIVE_ID, reformatting)).toThrow('nothing was registered')
  })
})
