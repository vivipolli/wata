/**
 * Routes of the wallet link flow: POST /api/auth/address-challenge and PUT /api/auth/update-address,
 * plus the profile route, which no longer writes the address. An address that was never proven is
 * not exposed as the user's address.
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import { Wallet } from 'ethers'

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'

type User = { id: number; email: string; name: string; role: string; is_active: boolean; address: string | null; address_verified_at: Date | null }

let users: Map<number, User>
let challenges: Map<string, any>
let renamed: { id: number; name: unknown }[]
let linkFailure: Error | null
// Error class from the same isolated module registry as the router under test
let IsolatedWalletAddressError: any

function makeDb() {
  return class {
    async initialize() {}
    async getUserById(id: number) { return users.get(id) ?? null }
    async createAddressChallenge(i: any) {
      challenges.set(i.nonce, { user_id: i.userId, address: i.address, nonce: i.nonce, message: i.message, expires_at: i.expiresAt, used_at: null })
    }
    async findAddressChallenge(nonce: string) { return challenges.get(nonce) ?? null }
    async linkVerifiedAddress(i: any) {
      if (linkFailure) throw linkFailure
      const c = challenges.get(i.nonce)
      c.used_at = i.now
      const u = users.get(i.userId)!
      u.address = i.address
      u.address_verified_at = i.now
    }
    async updateUserName(id: number, name: unknown) { renamed.push({ id, name }) }
  }
}

function buildApp() {
  let app!: express.Application
  jest.isolateModules(() => {
    process.env.JWT_SECRET = JWT_SECRET
    jest.doMock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: makeDb() }))
    const authRoutes = require('../../src/routes/auth').default
    IsolatedWalletAddressError = require('../../src/services/walletAddress').WalletAddressError
    app = express()
    app.use(express.json())
    app.use('/api/auth', authRoutes)
  })
  return app
}

const token = (u: User) => jwt.sign({ userId: u.id, email: u.email, role: u.role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})

const wallet = Wallet.createRandom()
let producer: User
let app: express.Application

beforeEach(() => {
  producer = { id: 7, email: 'p@test.local', name: 'Produtor', role: 'PRODUCER', is_active: true, address: '0x00000000000000000000000000000000000000aa', address_verified_at: null }
  users = new Map([[7, producer]])
  challenges = new Map()
  renamed = []
  linkFailure = null
  app = buildApp()
})

describe('POST /api/auth/address-challenge', () => {
  it('requires authentication', async () => {
    const res = await request(app).post('/api/auth/address-challenge').send({ address: wallet.address })
    expect(res.status).toBe(401)
  })

  it('returns the challenge to sign', async () => {
    const res = await request(app).post('/api/auth/address-challenge').set('Authorization', `Bearer ${token(producer)}`).send({ address: wallet.address })
    expect(res.status).toBe(201)
    expect(res.body.data.message).toContain(`Account: 7\nAddress: ${wallet.address}\nNonce: ${res.body.data.nonce}`)
    expect(Date.parse(res.body.data.expiresAt)).toBeGreaterThan(Date.now())
  })

  it('refuses a malformed address with its code', async () => {
    const res = await request(app).post('/api/auth/address-challenge').set('Authorization', `Bearer ${token(producer)}`).send({ address: '0.0.123' })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('INVALID_ADDRESS')
  })

  it('limits challenges to 10 per window', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 11; i++) {
      statuses.push((await request(app).post('/api/auth/address-challenge').set('Authorization', `Bearer ${token(producer)}`).send({ address: wallet.address })).status)
    }
    expect(statuses.slice(0, 10).every(s => s === 201)).toBe(true)
    expect(statuses[10]).toBe(429)
  })
})

describe('PUT /api/auth/update-address', () => {
  async function challenge() {
    const res = await request(app).post('/api/auth/address-challenge').set('Authorization', `Bearer ${token(producer)}`).send({ address: wallet.address })
    return res.body.data as { nonce: string; message: string }
  }

  it('links the address with a valid signature', async () => {
    const c = await challenge()
    const res = await request(app).put('/api/auth/update-address').set('Authorization', `Bearer ${token(producer)}`)
      .send({ address: wallet.address, nonce: c.nonce, signature: await wallet.signMessage(c.message) })
    expect(res.status).toBe(200)
    expect(res.body.data.address).toBe(wallet.address.toLowerCase())
    expect(producer.address).toBe(wallet.address.toLowerCase())
    expect(producer.address_verified_at).toBeInstanceOf(Date)
  })

  it('refuses the old body without a signature', async () => {
    const res = await request(app).put('/api/auth/update-address').set('Authorization', `Bearer ${token(producer)}`).send({ address: wallet.address })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('INVALID_INPUT')
    expect(producer.address).toBe('0x00000000000000000000000000000000000000aa')
  })

  it('refuses a signature from another wallet', async () => {
    const c = await challenge()
    const res = await request(app).put('/api/auth/update-address').set('Authorization', `Bearer ${token(producer)}`)
      .send({ address: wallet.address, nonce: c.nonce, signature: await Wallet.createRandom().signMessage(c.message) })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('SIGNATURE_MISMATCH')
    expect(producer.address_verified_at).toBeNull()
  })
})

describe('PUT /api/auth/update-address: contract with the v2 frontend', () => {
  const auth = () => ({ Authorization: `Bearer ${token(producer)}` })
  async function signedBody() {
    const c = (await request(app).post('/api/auth/address-challenge').set(auth()).send({ address: wallet.address })).body.data
    return { address: wallet.address, nonce: c.nonce as string, signature: await wallet.signMessage(c.message) }
  }
  function expectError(res: request.Response, status: number, code: string) {
    expect(res.status).toBe(status)
    expect(res.body).toEqual({ success: false, code, error: expect.any(String), requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
  }

  it('answers 410 NONCE_EXPIRED for an expired nonce', async () => {
    const body = await signedBody()
    challenges.get(body.nonce).expires_at = new Date(Date.now() - 1000)
    expectError(await request(app).put('/api/auth/update-address').set(auth()).send(body), 410, 'NONCE_EXPIRED')
  })

  it('answers 400 NONCE_INVALID for a reused, unknown or foreign nonce', async () => {
    const body = await signedBody()
    expect((await request(app).put('/api/auth/update-address').set(auth()).send(body)).status).toBe(200)
    expectError(await request(app).put('/api/auth/update-address').set(auth()).send(body), 400, 'NONCE_INVALID')
    expectError(await request(app).put('/api/auth/update-address').set(auth()).send({ ...body, nonce: 'e'.repeat(64) }), 400, 'NONCE_INVALID')
  })

  it('answers 400 SIGNATURE_MISMATCH when the signature does not recover to the address', async () => {
    const body = await signedBody()
    body.signature = await Wallet.createRandom().signMessage('W.A.T.A. wallet link')
    expectError(await request(app).put('/api/auth/update-address').set(auth()).send(body), 400, 'SIGNATURE_MISMATCH')
  })

  it('answers 409 ADDRESS_IN_USE and 403 ADDRESS_LOCKED from the store', async () => {
    const WalletAddressError = IsolatedWalletAddressError
    linkFailure = new WalletAddressError('ADDRESS_IN_USE', 'taken')
    expectError(await request(app).put('/api/auth/update-address').set(auth()).send(await signedBody()), 409, 'ADDRESS_IN_USE')
    linkFailure = new WalletAddressError('ADDRESS_LOCKED', 'locked')
    expectError(await request(app).put('/api/auth/update-address').set(auth()).send(await signedBody()), 403, 'ADDRESS_LOCKED')
  })

  it('answers 429 after repeated failed link attempts', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 6; i++) {
      statuses.push((await request(app).put('/api/auth/update-address').set(auth()).send({ address: wallet.address, nonce: 'e'.repeat(64), signature: '0x' + '1'.repeat(130) })).status)
    }
    expect(statuses.slice(0, 5).every(s => s === 400)).toBe(true)
    expect(statuses[5]).toBe(429)
  })

  it('accepts the checksummed address and stores it lowercase', async () => {
    const body = await signedBody()
    expect(body.address).not.toBe(body.address.toLowerCase())
    const res = await request(app).put('/api/auth/update-address').set(auth()).send(body)
    expect(res.status).toBe(200)
    expect(producer.address).toBe(wallet.address.toLowerCase())
  })
})

describe('PUT /api/auth/profile', () => {
  it('does not change the address', async () => {
    const res = await request(app).put('/api/auth/profile').set('Authorization', `Bearer ${token(producer)}`).send({ address: '0.0.555' })
    expect(res.status).toBe(400)
    expect(renamed).toEqual([])
  })

  it('accepts names with accents', async () => {
    const res = await request(app).put('/api/auth/profile').set('Authorization', `Bearer ${token(producer)}`).send({ name: "João D'Ávila-Conceição" })
    expect(res.status).toBe(200)
    expect(renamed).toEqual([{ id: 7, name: "João D'Ávila-Conceição" }])
  })
})

describe('GET /api/auth/verify', () => {
  it('does not expose an address that was never proven', async () => {
    const res = await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${token(producer)}`)
    expect(res.status).toBe(200)
    expect(res.body.data.user.address).toBeUndefined()
    expect(res.body.data.user.addressVerified).toBe(false)
  })

  it('exposes a proven address', async () => {
    producer.address_verified_at = new Date()
    const res = await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${token(producer)}`)
    expect(res.body.data.user.address).toBe('0x00000000000000000000000000000000000000aa')
    expect(res.body.data.user.addressVerified).toBe(true)
  })
})

describe('POST /api/auth/register', () => {
  it('refuses a wallet address at registration (it is linked later with a signature)', async () => {
    const res = await request(app).post('/api/auth/register')
      .send({ email: 'n@test.local', name: 'Nova Conta', password: 'Str0ng-pass!', role: 'PRODUCER', address: '0x00000000000000000000000000000000000000bb' })
    expect(res.status).toBe(400)
  })
})
