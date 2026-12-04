/**
 * Proof of wallet address ownership. The user asks for a challenge, signs its exact message in
 * the wallet (EIP-191 personal_sign) and sends the signature back; the address is stored only
 * when the signature recovers it. Challenges are single use, expire in 5 minutes and live in the
 * database, so a restart or a second server instance cannot replay or lose them.
 */
import { randomBytes } from 'crypto'
import { getAddress, verifyMessage } from 'ethers'

export const CHALLENGE_TTL_MS = 5 * 60 * 1000
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const SIGNATURE = /^0x[0-9a-fA-F]{130}$/
const NONCE = /^[0-9a-f]{64}$/

// Codes agreed with the v2 frontend; an unknown, used, foreign or mismatched nonce is one code on purpose.
export type WalletAddressErrorCode =
  | 'INVALID_ADDRESS' | 'INVALID_INPUT' | 'NONCE_INVALID' | 'NONCE_EXPIRED'
  | 'SIGNATURE_MISMATCH' | 'ADDRESS_IN_USE' | 'ADDRESS_LOCKED'

export class WalletAddressError extends Error {
  constructor(public readonly code: WalletAddressErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'WalletAddressError'
  }
}

// HTTP status for each refusal; none of them reveals another user's data.
export const WALLET_ADDRESS_STATUS: Record<WalletAddressErrorCode, number> = {
  INVALID_ADDRESS: 400, INVALID_INPUT: 400, NONCE_INVALID: 400, NONCE_EXPIRED: 410,
  SIGNATURE_MISMATCH: 400, ADDRESS_IN_USE: 409, ADDRESS_LOCKED: 403
}

export interface ChallengeRecord {
  user_id: number
  address: string
  nonce: string
  message: string
  expires_at: Date
  used_at: Date | null
}

/** Storage the service needs; PrismaDatabase implements it. */
export interface WalletAddressStore {
  createAddressChallenge(input: { userId: number; address: string; nonce: string; message: string; expiresAt: Date; now: Date }): Promise<void>
  findAddressChallenge(nonce: string): Promise<ChallengeRecord | null>
  // Atomically: refuse if the user's current address is locked, consume the challenge, store the address.
  linkVerifiedAddress(input: { userId: number; nonce: string; address: string; now: Date }): Promise<void>
}

/** Checksummed form for display and signing; throws on anything that is not a 20-byte hex address. */
export function checksumAddress(address: unknown): string {
  if (typeof address !== 'string' || !EVM_ADDRESS.test(address)) {
    throw new WalletAddressError('INVALID_ADDRESS', 'address must be a 0x-prefixed 20-byte hex EVM address')
  }
  return getAddress(address.toLowerCase())
}

export function challengeMessage(userId: number, checksummed: string, nonce: string, issued: Date): string {
  return `W.A.T.A. wallet link\nAccount: ${userId}\nAddress: ${checksummed}\nNonce: ${nonce}\nIssued: ${issued.toISOString()}`
}

export class WalletAddressService {
  constructor(private readonly store: WalletAddressStore, private readonly now: () => Date = () => new Date()) {}

  async issueChallenge(userId: number, address: unknown): Promise<{ nonce: string; message: string; expiresAt: string }> {
    const checksummed = checksumAddress(address)
    const issued = this.now()
    const nonce = randomBytes(32).toString('hex')
    const message = challengeMessage(userId, checksummed, nonce, issued)
    const expiresAt = new Date(issued.getTime() + CHALLENGE_TTL_MS)
    await this.store.createAddressChallenge({ userId, address: checksummed.toLowerCase(), nonce, message, expiresAt, now: issued })
    return { nonce, message, expiresAt: expiresAt.toISOString() }
  }

  async link(userId: number, input: { address: unknown; nonce: unknown; signature: unknown }): Promise<string> {
    const checksummed = checksumAddress(input.address)
    if (typeof input.nonce !== 'string' || !NONCE.test(input.nonce)) throw new WalletAddressError('INVALID_INPUT', 'nonce must be 64 lowercase hex characters')
    if (typeof input.signature !== 'string' || !SIGNATURE.test(input.signature)) throw new WalletAddressError('INVALID_INPUT', 'signature must be a 65-byte 0x hex signature')

    const challenge = await this.store.findAddressChallenge(input.nonce)
    // Another user's nonce is reported exactly like a missing one.
    if (!challenge || challenge.user_id !== userId) throw new WalletAddressError('NONCE_INVALID', 'Unknown challenge; request a new one')
    if (challenge.used_at) throw new WalletAddressError('NONCE_INVALID', 'Challenge already used; request a new one')
    const now = this.now()
    if (challenge.expires_at.getTime() <= now.getTime()) throw new WalletAddressError('NONCE_EXPIRED', 'Challenge expired; request a new one')
    if (challenge.address !== checksummed.toLowerCase()) throw new WalletAddressError('NONCE_INVALID', 'The address differs from the one in the challenge')

    let recovered: string
    try {
      recovered = verifyMessage(challenge.message, input.signature)
    } catch (error) {
      throw new WalletAddressError('SIGNATURE_MISMATCH', 'The signature could not be verified', error)
    }
    if (recovered.toLowerCase() !== checksummed.toLowerCase()) throw new WalletAddressError('SIGNATURE_MISMATCH', 'The signature was not made by this address')

    await this.store.linkVerifiedAddress({ userId, nonce: input.nonce, address: checksummed.toLowerCase(), now })
    return checksummed.toLowerCase()
  }
}
