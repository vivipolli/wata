/**
 * Certificate delivery and the signature counter (lacunas 4 and 5).
 * - The supply key read from the Mirror Node (protobuf, hex) is decoded the same way the SDK encodes it, and
 *   only signatures of that key count towards "n of m": the payer's own signature never does.
 * - The serial goes to the producer only after association (or a free automatic slot), from the treasury,
 *   with the transfer id recorded before sending; a lost outcome is reconciled before any resend.
 * - Routes: manager or the verified producer read the delivery state; only a manager delivers or counts.
 * Mirror Node bodies follow the official OpenAPI (GET /api/v1/docs/openapi.yml, 2026-11-03).
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import { KeyList, PrivateKey } from '@hashgraph/sdk'
import { countSigned, decodeKey, MirrorTokenReader, signingRule, tokenEvmAddress } from '../../src/services/mirrorTokens'
import { CertificateDeliveryService, DeliveryError, HIP719_ASSOCIATE_SELECTOR } from '../../src/services/certificateDelivery'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))
// The protobuf classes the SDK itself encodes keys with (ground truth for the decoder); not a dependency of the app
// eslint-disable-next-line @typescript-eslint/no-var-requires
// Resolved from the SDK's own folder: the package is named @hiero-ledger/proto since SDK 2.7x (@hashgraph/proto before)
const sdkDir = require('path').dirname(require.resolve('@hashgraph/sdk/package.json'))
const protoPackage = ['@hiero-ledger/proto', '@hashgraph/proto'].map(name => {
  try { return require.resolve(name, { paths: [sdkDir] }) } catch (error) { if ((error as { code?: string }).code === 'MODULE_NOT_FOUND') return null; throw error }
}).find(Boolean)
if (!protoPackage) throw new Error('The protobuf package of @hashgraph/sdk was not found')
const proto = require(protoPackage).proto

const TOKEN = '0.0.5000'
const TREASURY = '0.0.1002'
const PRODUCER_ACCOUNT = '0.0.7777'
const PRODUCER = '0x' + '11'.repeat(20)
const NOW_MS = 1_800_000_000_000
const signers = [PrivateKey.generateED25519(), PrivateKey.generateED25519(), PrivateKey.generateECDSA()].map(k => k.publicKey)
const threshold = new KeyList(signers, 2)
const supplyHex = Buffer.from(proto.Key.encode((threshold as any)._toProtobufKey()).finish()).toString('hex')
const b64 = (k: { toBytesRaw(): Uint8Array }) => Buffer.from(k.toBytesRaw()).toString('base64')

describe('supply key decoding and the signature counter', () => {
  it('decodes the 2-of-3 threshold key exactly as the SDK encodes it', () => {
    const rule = signingRule(decodeKey(Buffer.from(supplyHex, 'hex')))
    expect(rule.required).toBe(2)
    expect(rule.keys.map(k => k.toString('hex'))).toEqual(signers.map(k => Buffer.from(k.toBytesRaw()).toString('hex')))
  })

  it('counts only signatures of the threshold keys, each once; the payer signature does not count', () => {
    const rule = signingRule(decodeKey(Buffer.from(supplyHex, 'hex')))
    const payer = PrivateKey.generateED25519().publicKey
    expect(countSigned(rule, [{ public_key_prefix: b64(payer) }])).toBe(0)
    expect(countSigned(rule, [{ public_key_prefix: b64(payer) }, { public_key_prefix: b64(signers[2]) }])).toBe(1)
    expect(countSigned(rule, [{ public_key_prefix: b64(signers[0]) }, { public_key_prefix: b64(signers[0]) }])).toBe(1)
    // A short prefix of a key still identifies it
    expect(countSigned(rule, [{ public_key_prefix: Buffer.from(signers[1].toBytesRaw()).subarray(0, 6).toString('base64') }])).toBe(1)
  })

  it('refuses keys it cannot count instead of guessing', () => {
    const nested = new KeyList([new KeyList(signers, 1), signers[0]], 1)
    const hex = Buffer.from(proto.Key.encode((nested as any)._toProtobufKey()).finish())
    expect(() => signingRule(decodeKey(hex))).toThrow('Nested')
  })
})

// ------------------------------------------------------------------------------------------------ Mirror reader

const MIRROR = 'http://127.0.0.1:38081'
function mirror(routes: Record<string, { status: number; body?: unknown }>) {
  const requested: string[] = []
  const fetchFn = jest.fn(async (url: any) => {
    requested.push(String(url))
    const r = routes[String(url)] ?? { status: 404 }
    return { ok: r.status === 200, status: r.status, json: async () => r.body } as any
  })
  return { reader: new MirrorTokenReader(MIRROR, fetchFn as any), requested }
}

describe('MirrorTokenReader', () => {
  it('reads the treasury and the protobuf supply key of a token', async () => {
    const { reader } = mirror({ [`${MIRROR}/api/v1/tokens/${TOKEN}`]: { status: 200, body: { token_id: TOKEN, treasury_account_id: TREASURY, supply_key: { _type: 'ProtobufEncoded', key: supplyHex } } } })
    const token = await reader.getToken(TOKEN)
    expect(token.treasuryAccountId).toBe(TREASURY)
    expect(signingRule(token.supplyKey!).required).toBe(2)
  })

  it('counts used automatic associations across pages', async () => {
    const { reader } = mirror({
      [`${MIRROR}/api/v1/accounts/${PRODUCER_ACCOUNT}/tokens?limit=100`]: { status: 200, body: { tokens: [{ token_id: '0.0.1', automatic_association: true }, { token_id: '0.0.2', automatic_association: false }], links: { next: `/api/v1/accounts/${PRODUCER_ACCOUNT}/tokens?limit=100&token.id=gt:0.0.2` } } },
      [`${MIRROR}/api/v1/accounts/${PRODUCER_ACCOUNT}/tokens?limit=100&token.id=gt:0.0.2`]: { status: 200, body: { tokens: [{ token_id: '0.0.3', automatic_association: true }], links: { next: null } } }
    })
    await expect(reader.autoAssociationsUsed(PRODUCER_ACCOUNT)).resolves.toBe(2)
  })

  it('reads a transaction outcome and the schedule expiry; malformed ids never reach the network', async () => {
    const { reader, requested } = mirror({
      [`${MIRROR}/api/v1/transactions/0.0.1002-1700000000-000000042`]: { status: 200, body: { transactions: [{ result: 'SUCCESS', transaction_hash: Buffer.from('ab'.repeat(48), 'hex').toString('base64') }] } },
      [`${MIRROR}/api/v1/schedules/0.0.6000`]: { status: 200, body: { schedule_id: '0.0.6000', consensus_timestamp: '1700000000.000000001', expiration_time: null, executed_timestamp: null, deleted: false, signatures: [] } }
    })
    await expect(reader.transactionOutcome('0.0.1002@1700000000.42')).resolves.toEqual({ status: 'success', transactionHash: '0x' + 'ab'.repeat(48) })
    await expect(reader.transactionOutcome('0.0.1002@1700000001.1')).resolves.toEqual({ status: 'not_found' })
    await expect(reader.getSchedule('0.0.6000')).resolves.toMatchObject({ expiresAt: 1700000000 + 1800 })
    const before = requested.length
    await expect(reader.getNftOwner('0.0.5000/../x', 1)).rejects.toThrow('token id')
    await expect(reader.getAccount('0xnot')).rejects.toThrow('EVM address')
    expect(requested.length).toBe(before)
  })

  it('the token EVM address is the long-zero form where HIP-719 associate() is called', () => {
    expect(tokenEvmAddress('0.0.5000')).toBe('0x' + '0'.repeat(36) + '1388')
    expect(HIP719_ASSOCIATE_SELECTOR).toBe('0x0a754de6')
  })
})

// ------------------------------------------------------------------------------------------------ service

let db: any
let reader: any
let ledger: any
let service: CertificateDeliveryService

beforeEach(() => {
  db = {
    getCertificate: jest.fn(async () => ({ id: 3, payment_id: 7, status: 'minted', token_id: TOKEN, serial_number: 12, schedule_id: '0.0.6000', delivery_transaction_id: null })),
    getPayment: jest.fn(async () => ({ id: 7, agreement_id: 1 })),
    getAgreement: jest.fn(async () => ({ id: 1, producer_address: PRODUCER })),
    setCertificateDeliveryTransaction: jest.fn(async () => true),
    markCertificateDelivered: jest.fn(async () => true)
  }
  reader = {
    getToken: jest.fn(async () => ({ treasuryAccountId: TREASURY, supplyKey: decodeKey(Buffer.from(supplyHex, 'hex')) })),
    getAccount: jest.fn(async () => ({ accountId: PRODUCER_ACCOUNT, maxAutoAssociations: 0 })),
    isAssociated: jest.fn(async () => true),
    autoAssociationsUsed: jest.fn(async () => 0),
    getNftOwner: jest.fn(async () => TREASURY),
    getSchedule: jest.fn(async () => ({ deleted: false, executed_timestamp: null, signatures: [{ public_key_prefix: b64(signers[1]) }], expiresAt: NOW_MS / 1000 + 3600 })),
    transactionOutcome: jest.fn(async () => ({ status: 'not_found' }))
  }
  ledger = {
    operatorAccountId: () => TREASURY,
    transferNft: jest.fn(async (_t: string, _s: number, _f: string, _to: string, onPrepared: (id: string) => Promise<void>) => {
      await onPrepared('0.0.1002@1799999990.000000001')
      return { transactionId: '0.0.1002@1799999990.000000001', status: 'SUCCESS', transactionHash: '0x' + 'cd'.repeat(48) }
    })
  }
  service = new CertificateDeliveryService(db, reader, ledger, () => NOW_MS)
})

describe('delivery state', () => {
  it('reports association, owner and the exact associate() call for the producer wallet', async () => {
    reader.isAssociated.mockResolvedValueOnce(false)
    const s = await service.state(3)
    expect(s).toMatchObject({
      tokenId: TOKEN, serialNumber: 12, producerAddress: PRODUCER, producerAccountId: PRODUCER_ACCOUNT, associated: false, autoAssociation: false,
      owner: TREASURY, delivered: false, treasuryAccountId: TREASURY, associateCall: { to: tokenEvmAddress(TOKEN), data: '0x0a754de6' }
    })
  })

  it.each([[-1, 0, true], [5, 4, true], [5, 5, false], [0, 0, false]])('max auto associations %s with %s used -> %s', async (max, used, expected) => {
    reader.getAccount.mockResolvedValueOnce({ accountId: PRODUCER_ACCOUNT, maxAutoAssociations: max })
    reader.autoAssociationsUsed.mockResolvedValueOnce(used)
    expect((await service.state(3)).autoAssociation).toBe(expected)
  })

  it('refuses a certificate that is not minted', async () => {
    db.getCertificate.mockResolvedValueOnce({ id: 3, status: 'scheduled' })
    await expect(service.state(3)).rejects.toMatchObject({ code: 'NOT_MINTED' })
  })
})

describe('deliver', () => {
  it('records the transfer id before sending and marks the certificate delivered', async () => {
    const out = await service.deliver(3)
    expect(out).toEqual({ outcome: 'delivered', transactionId: '0.0.1002@1799999990.000000001', transactionHash: '0x' + 'cd'.repeat(48) })
    expect(ledger.transferNft).toHaveBeenCalledWith(TOKEN, 12, TREASURY, PRODUCER_ACCOUNT, expect.any(Function))
    expect(db.setCertificateDeliveryTransaction).toHaveBeenCalledWith(3, '0.0.1002@1799999990.000000001')
    expect(db.markCertificateDelivered).toHaveBeenCalledWith(3, '0.0.1002@1799999990.000000001')
  })

  it.each([
    ['NOT_ASSOCIATED', () => { reader.isAssociated.mockResolvedValue(false) }],
    ['NOT_IN_TREASURY', () => { reader.getNftOwner.mockResolvedValue('0.0.9999') }],
    ['NO_PRODUCER_ACCOUNT', () => { reader.getAccount.mockResolvedValue(null) }],
    ['TREASURY_NOT_OPERATOR', () => { ledger.operatorAccountId = () => '0.0.1' }]
  ])('refuses with %s and sends nothing', async (code, arrange) => {
    arrange()
    await expect(service.deliver(3)).rejects.toMatchObject({ code })
    expect(ledger.transferNft).not.toHaveBeenCalled()
  })

  it('a free automatic association slot is enough', async () => {
    reader.isAssociated.mockResolvedValue(false)
    reader.getAccount.mockResolvedValue({ accountId: PRODUCER_ACCOUNT, maxAutoAssociations: -1 })
    await expect(service.deliver(3)).resolves.toMatchObject({ outcome: 'delivered' })
  })

  it('answers already when the producer owns the serial, without sending', async () => {
    reader.getNftOwner.mockResolvedValue(PRODUCER_ACCOUNT)
    await expect(service.deliver(3)).resolves.toEqual({ outcome: 'already', transactionId: null })
    expect(ledger.transferNft).not.toHaveBeenCalled()
  })

  it('an outcome lost after sending is unknown, never a failure', async () => {
    ledger.transferNft.mockImplementationOnce(async (_t: string, _s: number, _f: string, _to: string, onPrepared: (id: string) => Promise<void>) => {
      await onPrepared('0.0.1002@1799999990.000000001')
      throw new Error('receipt timeout')
    })
    await expect(service.deliver(3)).resolves.toEqual({ outcome: 'unknown', transactionId: '0.0.1002@1799999990.000000001' })
  })

  describe('after a lost outcome', () => {
    beforeEach(() => {
      db.getCertificate.mockResolvedValue({ id: 3, payment_id: 7, status: 'minted', token_id: TOKEN, serial_number: 12, delivery_transaction_id: '0.0.1002@1799999990.000000001' })
    })

    it('a transfer found on the ledger is recorded, not sent again', async () => {
      reader.transactionOutcome.mockResolvedValueOnce({ status: 'success', transactionHash: null })
      await expect(service.deliver(3)).resolves.toEqual({ outcome: 'already', transactionId: '0.0.1002@1799999990.000000001' })
      expect(ledger.transferNft).not.toHaveBeenCalled()
    })

    it('stays unknown while the earlier transfer may still reach consensus', async () => {
      await expect(service.deliver(3)).resolves.toEqual({ outcome: 'unknown', transactionId: '0.0.1002@1799999990.000000001' })
      expect(ledger.transferNft).not.toHaveBeenCalled()
    })

    it('sends again only after the valid window passed without the transfer', async () => {
      service = new CertificateDeliveryService(db, reader, ledger, () => NOW_MS + 600_000)
      await expect(service.deliver(3)).resolves.toMatchObject({ outcome: 'delivered' })
      expect(ledger.transferNft).toHaveBeenCalledTimes(1)
    })
  })
})

describe('signatures', () => {
  it('counts n of m on the scheduled mint', async () => {
    await expect(service.signatures(3)).resolves.toEqual({
      scheduleId: '0.0.6000', collected: 1, required: 2, executed: false, deleted: false, expiresAt: NOW_MS / 1000 + 3600, expired: false
    })
  })

  it('refuses a certificate without a schedule', async () => {
    db.getCertificate.mockResolvedValueOnce({ id: 3, status: 'prepared', schedule_id: null, token_id: null })
    await expect(service.signatures(3)).rejects.toMatchObject({ code: 'INVALID_STATE' })
  })
})

// ------------------------------------------------------------------------------------------------ routes

describe('delivery routes', () => {
  const SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
  process.env.JWT_SECRET = SECRET
  const users: Record<number, any> = {
    3: { id: 3, email: 'm@t.l', name: 'M', role: 'MANAGER', is_active: true },
    4: { id: 4, email: 'p@t.l', name: 'P', role: 'PRODUCER', is_active: true, address: PRODUCER, address_verified_at: new Date() },
    5: { id: 5, email: 'o@t.l', name: 'O', role: 'PRODUCER', is_active: true, address: '0x' + '22'.repeat(20), address_verified_at: new Date() },
    6: { id: 6, email: 'i@t.l', name: 'I', role: 'INVESTOR', is_active: true, address: '0x' + '33'.repeat(20), address_verified_at: new Date() }
  }
  const tokenOf = (id: number) => jwt.sign({ userId: id, email: users[id].email, role: users[id].role }, SECRET, { algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users' })
  let delivery: any
  let app: express.Application

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const certificateRoutes = require('../../src/routes/certificates').default
    delivery = {
      state: jest.fn(async () => ({ delivered: false })),
      deliver: jest.fn(async () => ({ outcome: 'unknown', transactionId: '0.0.1002@1.1' })),
      signatures: jest.fn(async () => ({ collected: 1, required: 2 }))
    }
    const routeDb = {
      ...db,
      getUserById: async (id: number) => users[id] ?? null,
      getAgreement: async () => ({ id: 1, producer_address: PRODUCER, investor_address: users[6].address })
    }
    app = express()
    app.use(express.json())
    app.use('/api/certificates', certificateRoutes({} as any, routeDb, { service: {}, delivery }))
  })
  afterEach(() => jest.restoreAllMocks())

  const get = (path: string, id: number) => request(app).get(path).set('Authorization', `Bearer ${tokenOf(id)}`)

  it('the manager and the verified producer read the delivery state; others get the same 404', async () => {
    expect((await get('/api/certificates/3/delivery', 3)).status).toBe(200)
    expect((await get('/api/certificates/3/delivery', 4)).status).toBe(200)
    expect((await get('/api/certificates/3/delivery', 5)).status).toBe(404)
    expect((await get('/api/certificates/3/delivery', 6)).status).toBe(404)
    expect(delivery.state).toHaveBeenCalledTimes(2)
  })

  it('only a manager delivers or counts signatures; an unknown outcome answers 202', async () => {
    const res = await request(app).post('/api/certificates/3/deliver').set('Authorization', `Bearer ${tokenOf(3)}`).send({})
    expect(res.status).toBe(202)
    expect(res.body.data).toEqual({ outcome: 'unknown', transactionId: '0.0.1002@1.1' })
    expect((await request(app).post('/api/certificates/3/deliver').set('Authorization', `Bearer ${tokenOf(4)}`).send({})).status).toBe(403)
    expect((await get('/api/certificates/3/signatures', 3)).body.data).toEqual({ collected: 1, required: 2 })
    expect((await get('/api/certificates/3/signatures', 4)).status).toBe(403)
  })

  it('maps delivery refusals to stable codes with their data', async () => {
    delivery.deliver.mockRejectedValueOnce(new DeliveryError('NOT_ASSOCIATED', 'x', { associateCall: { to: '0x1', data: '0x0a754de6' } }))
    const res = await request(app).post('/api/certificates/3/deliver').set('Authorization', `Bearer ${tokenOf(3)}`).send({})
    expect(res.status).toBe(409)
    expect(res.body.data).toEqual({ code: 'NOT_ASSOCIATED', associateCall: { to: '0x1', data: '0x0a754de6' } })
  })

  it('a ledger read failure is 502 LEDGER_UNAVAILABLE with a request id, detail only in the log', async () => {
    const { MirrorTokenError } = require('../../src/services/mirrorTokens')
    delivery.signatures.mockRejectedValueOnce(new MirrorTokenError('Mirror Node answered 500 for /api/v1/schedules/0.0.6000'))
    const res = await get('/api/certificates/3/signatures', 3)
    expect(res.status).toBe(502)
    expect(res.body).toMatchObject({ data: { code: 'LEDGER_UNAVAILABLE' }, requestId: expect.any(String) })
    expect(JSON.stringify(res.body)).not.toContain('schedules')
  })
})
