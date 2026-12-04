/**
 * Wallet address ownership: an address is stored only with a wallet signature over a fresh,
 * single-use challenge issued to the same user for the same address. Real ethers wallets sign.
 */
import { Wallet } from 'ethers'
import {
  WalletAddressService, WalletAddressError, challengeMessage, checksumAddress, CHALLENGE_TTL_MS,
  type ChallengeRecord, type WalletAddressStore
} from '../../src/services/walletAddress'

class MemoryStore implements WalletAddressStore {
  challenges = new Map<string, ChallengeRecord>()
  linked: { userId: number; address: string }[] = []
  async createAddressChallenge(i: { userId: number; address: string; nonce: string; message: string; expiresAt: Date }) {
    this.challenges.set(i.nonce, { user_id: i.userId, address: i.address, nonce: i.nonce, message: i.message, expires_at: i.expiresAt, used_at: null })
  }
  async findAddressChallenge(nonce: string) { return this.challenges.get(nonce) ?? null }
  async linkVerifiedAddress(i: { userId: number; nonce: string; address: string; now: Date }) {
    const c = this.challenges.get(i.nonce)!
    if (c.used_at) throw new WalletAddressError('NONCE_INVALID', 'used')
    c.used_at = i.now
    this.linked.push({ userId: i.userId, address: i.address })
  }
}

const T0 = new Date('2026-10-31T12:00:00.000Z')
let clock: Date
let store: MemoryStore
let service: WalletAddressService
const wallet = Wallet.createRandom()
const other = Wallet.createRandom()

beforeEach(() => {
  clock = T0
  store = new MemoryStore()
  service = new WalletAddressService(store, () => clock)
})

async function code(p: Promise<unknown>): Promise<string> {
  try { await p } catch (e) { if (e instanceof WalletAddressError) return e.code; throw e }
  return 'OK'
}

describe('challenge', () => {
  it('uses the exact agreed message format and a 64-hex single nonce', async () => {
    const c = await service.issueChallenge(7, wallet.address.toLowerCase())
    expect(c.nonce).toMatch(/^[0-9a-f]{64}$/)
    expect(c.message).toBe(`W.A.T.A. wallet link\nAccount: 7\nAddress: ${wallet.address}\nNonce: ${c.nonce}\nIssued: 2026-10-31T12:00:00.000Z`)
    expect(c.message).toBe(challengeMessage(7, wallet.address, c.nonce, T0))
    expect(c.expiresAt).toBe(new Date(T0.getTime() + CHALLENGE_TTL_MS).toISOString())
    expect(store.challenges.get(c.nonce)!.address).toBe(wallet.address.toLowerCase())
  })

  it('refuses anything that is not a 20-byte hex address', async () => {
    for (const bad of [undefined, '', '0.0.1234', '0x123', 'abc', `${wallet.address}00`, 42]) {
      expect(await code(service.issueChallenge(7, bad))).toBe('INVALID_ADDRESS')
    }
  })
})

describe('link', () => {
  async function signed(userId = 7, signer = wallet, address = wallet.address) {
    const c = await service.issueChallenge(userId, address)
    return { nonce: c.nonce, address, signature: await signer.signMessage(c.message) }
  }

  it('stores the lowercase address when the wallet signed the challenge', async () => {
    const input = await signed()
    expect(await service.link(7, input)).toBe(wallet.address.toLowerCase())
    expect(store.linked).toEqual([{ userId: 7, address: wallet.address.toLowerCase() }])
  })

  it('refuses a signature from another wallet', async () => {
    expect(await code(service.link(7, await signed(7, other)))).toBe('SIGNATURE_MISMATCH')
    expect(store.linked).toEqual([])
  })

  it('refuses a signature over a different message', async () => {
    const input = await signed()
    input.signature = await wallet.signMessage('something else')
    expect(await code(service.link(7, input))).toBe('SIGNATURE_MISMATCH')
  })

  it('refuses a malformed signature, nonce or address', async () => {
    const input = await signed()
    expect(await code(service.link(7, { ...input, signature: '0x1234' }))).toBe('INVALID_INPUT')
    expect(await code(service.link(7, { ...input, nonce: 'A'.repeat(64) }))).toBe('INVALID_INPUT')
    expect(await code(service.link(7, { ...input, address: '0.0.99' }))).toBe('INVALID_ADDRESS')
  })

  it("reports another user's nonce exactly like an unknown one", async () => {
    const input = await signed(7)
    expect(await code(service.link(8, input))).toBe('NONCE_INVALID')
    expect(await code(service.link(7, { ...input, nonce: 'f'.repeat(64) }))).toBe('NONCE_INVALID')
  })

  it('refuses a challenge issued for another address', async () => {
    const c = await service.issueChallenge(7, wallet.address)
    const input = { nonce: c.nonce, address: other.address, signature: await other.signMessage(c.message) }
    expect(await code(service.link(7, input))).toBe('NONCE_INVALID')
  })

  it('refuses an expired challenge', async () => {
    const input = await signed()
    clock = new Date(T0.getTime() + CHALLENGE_TTL_MS)
    expect(await code(service.link(7, input))).toBe('NONCE_EXPIRED')
  })

  it('refuses to reuse a challenge', async () => {
    const input = await signed()
    await service.link(7, input)
    expect(await code(service.link(7, input))).toBe('NONCE_INVALID')
    expect(store.linked).toHaveLength(1)
  })
})

describe('checksumAddress', () => {
  it('accepts any letter case and returns the checksummed form', () => {
    expect(checksumAddress(wallet.address.toUpperCase().replace('0X', '0x'))).toBe(wallet.address)
  })
})
