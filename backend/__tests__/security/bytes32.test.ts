/**
 * Hash integrity (DI-1): the bytes32 sent to the contract must be the raw 32-byte SHA-256
 * digest, so any third party can recompute it from the source data. The escrow submission
 * encodes it with this function (escrowService.test.ts checks the encoded call).
 */
import crypto from 'crypto'
import { sha256HexToBytes32 } from '../../src/utils/bytes32'

const SOURCE = JSON.stringify({ agreementId: 7, readings: [1.2, 3.4], ts: 1700000000000 })
const DIGEST = crypto.createHash('sha256').update(SOURCE).digest()
const HEX = DIGEST.toString('hex')


describe('sha256HexToBytes32', () => {
  it('returns exactly the 32 digest bytes of the hex SHA-256', () => {
    const out = sha256HexToBytes32(HEX)
    expect(out).toHaveLength(32)
    expect(Buffer.from(out).equals(DIGEST)).toBe(true)
  })

  it('accepts a 0x prefix and upper-case hex', () => {
    expect(Buffer.from(sha256HexToBytes32('0x' + HEX.toUpperCase())).equals(DIGEST)).toBe(true)
  })

  it.each([
    ['empty', ''],
    ['63 chars', HEX.slice(1)],
    ['65 chars', HEX + 'a'],
    ['non-hex char', HEX.slice(0, 63) + 'g'],
    ['only 0x', '0x'],
    ['ASCII text', 'not-a-hash'],
    ['hash with whitespace', ` ${HEX}`]
  ])('rejects %s', (_label, value) => {
    expect(() => sha256HexToBytes32(value)).toThrow('64 hex characters')
  })

  it('rejects non-string input', () => {
    expect(() => sha256HexToBytes32(undefined as any)).toThrow()
    expect(() => sha256HexToBytes32(123 as any)).toThrow()
  })
})
