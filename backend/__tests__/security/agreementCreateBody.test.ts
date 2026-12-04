/**
 * Agreement creation (DI-3): the on-chain agreement ID must come only from the contract's
 * transaction record. A client-supplied ID (any value, including 0 and null) is rejected
 * before anything is written, so a caller cannot bind a local agreement to another
 * producer's on-chain agreement.
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))
jest.mock('../../src/services/hedera', () => ({ HederaService: class {} }))

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

import fs from 'fs'
import path from 'path'
import agreementRoutes, { MAX_PERIODS } from '../../src/routes/agreements'

const MANAGER = { id: 3, email: 'manager@test.local', name: 'Manager', role: 'MANAGER', is_active: true }

const token = jwt.sign({ userId: MANAGER.id, email: MANAGER.email, role: MANAGER.role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})

const VALID_BODY = {
  producerName: 'Producer',
  producerAddress: '0x742d35Cc6639C0532fEb217F5e4B9af48Bf9bA2A',
  baseValue: 1000,
  hectares: 50
}

let db: any
let hedera: any
let app: express.Application

beforeEach(() => {
  db = {
    getUserById: jest.fn(async (id: number) => (id === MANAGER.id ? MANAGER : null)),
    createAgreement: jest.fn(async () => 17),
    updateAgreementBlockchainId: jest.fn(async () => undefined),
    // The only address write left: linking a wallet proven by signature (auth routes)
    linkVerifiedAddress: jest.fn(async () => undefined)
  }
  hedera = {
    createAgreementWithSystem: jest.fn(async () => ({ agreementId: 0, transactionId: '0.0.1001@1.2' }))
  }
  app = express()
  app.use(express.json())
  app.use('/api/agreements', agreementRoutes(hedera, db))
})

const post = (body: object) =>
  request(app).post('/api/agreements').set('Authorization', `Bearer ${token}`).send(body)

describe('POST /api/agreements rejects client-supplied on-chain identifiers', () => {
  it.each([
    ['blockchainId: 5', { blockchainId: 5 }],
    ['blockchainId: 0', { blockchainId: 0 }],
    ['blockchainId: null', { blockchainId: null }],
    ['blockchainId: "1"', { blockchainId: '1' }],
    ['blockchain_id: 5', { blockchain_id: 5 }],
    ['signedTransaction', { signedTransaction: { transactionBytes: 'aa', signature: 'bb' } }]
  ])('%s → 400 and nothing is written', async (_label, extra) => {
    const res = await post({ ...VALID_BODY, ...extra })

    expect(res.status).toBe(400)
    expect(res.body.success).toBe(false)
    expect(db.createAgreement).not.toHaveBeenCalled()
    expect(db.updateAgreementBlockchainId).not.toHaveBeenCalled()
    expect(hedera.createAgreementWithSystem).not.toHaveBeenCalled()
  })
})

describe('POST /api/agreements with escrow v3', () => {
  const FUNDER = '0x969a25e77253faf63951791d3d83b454ee759f40'
  const TERMS = { periodAmount: '1000000000000000000000', scoreThreshold: 70, governanceMode: 'HYBRID', funderAddress: FUNDER, periodCount: 12 }

  it('creates the local agreement without any ledger call or on-chain ID', async () => {
    const res = await post(VALID_BODY)

    expect(res.status).toBe(201)
    expect(res.body.data).toMatchObject({ id: 17 })
    expect(res.body.data.blockchainId).toBeUndefined()
    expect(hedera.createAgreementWithSystem).not.toHaveBeenCalled()
    expect(db.updateAgreementBlockchainId).not.toHaveBeenCalled()
  })

  it('stores the escrow terms and returns the createAgreement call for the admin account to sign', async () => {
    const res = await post({ ...VALID_BODY, ...TERMS })

    expect(res.status).toBe(201)
    expect(db.createAgreement).toHaveBeenCalledWith(expect.objectContaining({
      periodAmount: TERMS.periodAmount, scoreThreshold: 70, governanceMode: 'HYBRID', funderAddress: FUNDER, periodCount: 12
    }))
    expect(res.body.data.escrowCall).toEqual({
      function: 'createAgreement',
      args: { producer: VALID_BODY.producerAddress.toLowerCase(), funder: FUNDER, periodAmount: TERMS.periodAmount, scoreThreshold: 70, mode: 'HYBRID', periodCount: 12 }
    })
  })

  it.each([
    ['without a funder', { funderAddress: undefined }],
    ['with a non-EVM funder', { funderAddress: '0.0.1234' }],
    ['with the producer as funder', { funderAddress: '0x742d35Cc6639C0532fEb217F5e4B9af48Bf9bA2A' }]
  ])('rejects escrow terms %s', async (_label, override) => {
    const res = await post({ ...VALID_BODY, ...TERMS, ...override })
    expect(res.status).toBe(400)
    expect(db.createAgreement).not.toHaveBeenCalled()
  })

  it.each([1, 1000])('accepts the period count %i at the limits of the contract', async (periodCount) => {
    const res = await post({ ...VALID_BODY, ...TERMS, periodCount })
    expect(res.status).toBe(201)
    expect(res.body.data.escrowCall.args.periodCount).toBe(periodCount)
  })

  it('never changes any user wallet address when an agreement is created', async () => {
    await post({ ...VALID_BODY, ...TERMS })
    await post(VALID_BODY)
    expect(db.linkVerifiedAddress).not.toHaveBeenCalled()
    // No other address-writing method exists on the database layer to be called instead
    expect(Object.keys(db).filter(k => /address/i.test(k) && k !== 'linkVerifiedAddress')).toEqual([])
  })

  it('stores the monitoring station that scores the agreement', async () => {
    const res = await post({ ...VALID_BODY, stationCode: '00RJ24MC0010' })
    expect(res.status).toBe(201)
    expect(db.createAgreement).toHaveBeenCalledWith(expect.objectContaining({ stationCode: '00RJ24MC0010' }))
  })

  it('rejects a malformed station code', async () => {
    expect((await post({ ...VALID_BODY, stationCode: 'mc 10' })).status).toBe(400)
    expect(db.createAgreement).not.toHaveBeenCalled()
  })

  it.each([
    ['zero period amount', { periodAmount: '0' }],
    ['numeric period amount (precision loss)', { periodAmount: 1000 }],
    ['period amount with decimals', { periodAmount: '1.5' }],
    ['threshold 0', { scoreThreshold: 0 }],
    ['no period count (the escrow v3.2 needs one)', { periodCount: undefined }],
    ['period count 0', { periodCount: 0 }],
    ['period count above the contract limit of 1000', { periodCount: 1001 }],
    ['fractional period count', { periodCount: 1.5 }],
    ['negative period count', { periodCount: -3 }],
    ['period count as text', { periodCount: '12' }],
    ['threshold above 100', { scoreThreshold: 101 }],
    ['unknown governance mode', { governanceMode: 'MANUAL' }],
    ['non-EVM producer address', { producerAddress: '0.0.123456' }]
  ])('rejects %s → 400 and nothing is written', async (_label, override) => {
    const res = await post({ ...VALID_BODY, ...TERMS, ...override })

    expect(res.status).toBe(400)
    expect(db.createAgreement).not.toHaveBeenCalled()
  })
})

describe('POST /api/agreements validates the base fields before the database sees them', () => {
  it.each([
    ['decimal hectares (the column is an integer)', { hectares: 12.5 }, 'hectares'],
    ['negative base value', { baseValue: -1 }, 'baseValue'],
    ['base value as text', { baseValue: '1000' }, 'baseValue'],
    ['blank producer name', { producerName: '   ' }, 'producerName'],
    ['latitude out of range', { locationLat: 91 }, 'locationLat'],
    ['longitude out of range', { locationLng: -181 }, 'locationLng'],
    ['fractional duration', { durationDays: 1.5 }, 'durationDays']
  ])('rejects %s → 400 INVALID_INPUT naming the field, nothing written', async (_label, override, field) => {
    const res = await post({ ...VALID_BODY, ...override })
    expect(res.status).toBe(400)
    expect(res.body.data).toEqual({ code: 'INVALID_INPUT', field })
    expect(db.createAgreement).not.toHaveBeenCalled()
  })

  it('accepts optional location and duration within range', async () => {
    const res = await post({ ...VALID_BODY, locationLat: -22.37, locationLng: -41.78, durationDays: 365 })
    expect(res.status).toBe(201)
  })

  it('marks a refused on-chain identifier with its own code', async () => {
    const res = await post({ ...VALID_BODY, blockchainId: 5 })
    expect(res.body.data).toEqual({ code: 'FORBIDDEN_FIELD', fields: ['blockchainId'] })
  })
})


describe('period count limit', () => {
  it('is the contract constant MAX_PERIODS, read from the Solidity source', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'contracts', 'contracts', 'PESEscrowV3.sol'), 'utf8')
    const match = /uint32 public constant MAX_PERIODS = (\d+);/.exec(source)
    expect(match).not.toBeNull()
    expect(MAX_PERIODS).toBe(Number(match![1]))
  })
})
