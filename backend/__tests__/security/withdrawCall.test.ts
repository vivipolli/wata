/**
 * POST /api/payments/withdraw-call prepares withdrawPending() for the producer's own wallet. Only a
 * producer with a wallet proven by signature gets a call; the amount is the ledger's (Mirror Node),
 * nothing is prepared when there is nothing to withdraw, and the server never sends the call.
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import fs from 'fs'
import path from 'path'
import { Interface } from 'ethers'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))
jest.mock('../../src/services/hedera', () => ({ HederaService: class {} }))

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

import paymentRoutes from '../../src/routes/payments'
import { ESCROW_ABI, EscrowService } from '../../src/services/escrow'

const PRODUCER_ADDRESS = '0x' + 'Ab'.repeat(20)
const ESCROW = '0x0000000000000000000000000000000000abd893'
const users: Record<number, any> = {
  1: { id: 1, email: 'p@test.local', name: 'P', role: 'PRODUCER', is_active: true, address: PRODUCER_ADDRESS, address_verified_at: new Date() },
  2: { id: 2, email: 'u@test.local', name: 'U', role: 'PRODUCER', is_active: true, address: PRODUCER_ADDRESS, address_verified_at: null },
  3: { id: 3, email: 'm@test.local', name: 'M', role: 'MANAGER', is_active: true },
  4: { id: 4, email: 'i@test.local', name: 'I', role: 'INVESTOR', is_active: true, address: PRODUCER_ADDRESS, address_verified_at: new Date() }
}
const tokenOf = (id: number) => jwt.sign({ userId: id, email: users[id].email, role: users[id].role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})

let pending: jest.Mock
let app: express.Application
beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  pending = jest.fn(async () => '250000000')
  const escrow = new EscrowService({} as any, ESCROW)
  app = express()
  app.use(express.json())
  app.use('/api/payments', paymentRoutes({} as any, { getUserById: async (id: number) => users[id] ?? null } as any, { escrow: escrow as any, pendingWithdrawal: pending }))
})
afterEach(() => jest.restoreAllMocks())

const post = (id: number) => request(app).post('/api/payments/withdraw-call').set('Authorization', `Bearer ${tokenOf(id)}`).send({})

describe('POST /api/payments/withdraw-call', () => {
  it('prepares withdrawPending() for the verified producer wallet with the ledger amount', async () => {
    const res = await post(1)
    expect(res.status).toBe(200)
    expect(pending).toHaveBeenCalledWith(PRODUCER_ADDRESS.toLowerCase())
    expect(res.body.data).toEqual({
      contract: ESCROW, function: 'withdrawPending', signer: PRODUCER_ADDRESS.toLowerCase(), amountTinybar: '250000000',
      callData: new Interface(ESCROW_ABI).encodeFunctionData('withdrawPending', [])
    })
  })

  it('encodes the function the compiled contract has', () => {
    const file = path.join(__dirname, '..', '..', '..', 'contracts', 'artifacts', 'contracts', 'PESEscrowV3.sol', 'PESEscrowV3.json')
    const artifact = new Interface(JSON.parse(fs.readFileSync(file, 'utf8')).abi)
    expect(new Interface(ESCROW_ABI).getFunction('withdrawPending')!.selector).toBe(artifact.getFunction('withdrawPending')!.selector)
  })

  it('refuses a producer whose address is not proven by a signature, before reading the ledger', async () => {
    const res = await post(2)
    expect(res.status).toBe(409)
    expect(res.body.data).toEqual({ reason: 'no_wallet' })
    expect(pending).not.toHaveBeenCalled()
  })

  it.each([3, 4])('refuses other roles (user %i) with 403', async (id) => {
    const res = await post(id)
    expect(res.status).toBe(403)
    expect(pending).not.toHaveBeenCalled()
  })

  it('prepares nothing when there is nothing to withdraw', async () => {
    pending.mockResolvedValueOnce('0')
    const res = await post(1)
    expect(res.status).toBe(409)
    expect(res.body.data).toEqual({ reason: 'nothing_to_withdraw' })
  })

  it('answers a ledger failure with 502 and the request id, never the internal detail', async () => {
    pending.mockRejectedValueOnce(new Error('mirror 0.0.4242 timeout'))
    const res = await post(1)
    expect(res.status).toBe(502)
    expect(res.body.data).toMatchObject({ reason: 'ledger_unavailable' })
    expect(JSON.stringify(res.body)).not.toMatch(/0\.0\.4242|timeout/)
  })

  it('treats a malformed ledger amount as a failure, never as a call', async () => {
    pending.mockResolvedValueOnce('-5')
    const res = await post(1)
    expect(res.status).toBe(502)
    expect(res.body.data).toMatchObject({ reason: 'ledger_unavailable' })
  })
})
