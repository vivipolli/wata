/**
 * Generic 5xx answers carry a request id, and the full error is logged under that id with
 * secrets redacted. A client-supplied request id is ignored.
 */
import express from 'express'
import request from 'supertest'
import { redact, requestIdMiddleware, sendServerError } from '../../src/utils/serverError'

// guard-allow: secrets dummy 64-hex value used only to prove that redaction hides key-shaped strings
const KEY = 'ab'.repeat(32)
// guard-allow: secrets dummy unsigned JWT-shaped string used only to prove that redaction hides tokens
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOjF9.c2lnbmF0dXJl'

function appThatFails(error: unknown) {
  const app = express()
  app.use(requestIdMiddleware)
  app.get('/x', (_req, res) => sendServerError(res, error, 'Failed to do x', 'test.x'))
  return app
}

describe('sendServerError', () => {
  let logs: string[]
  let spy: jest.SpyInstance
  beforeEach(() => {
    logs = []
    spy = jest.spyOn(console, 'error').mockImplementation((line: unknown) => { logs.push(String(line)) })
  })
  afterEach(() => spy.mockRestore())

  it('answers a generic message with a request id and logs the full error under it', async () => {
    const cause = new Error('socket hang up')
    const res = await request(appThatFails(new Error('db exploded at row 7', { cause }))).get('/x').set('X-Request-Id', 'forged')
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ success: false, error: 'Failed to do x', requestId: expect.any(String) })
    expect(res.body.requestId).not.toBe('forged')
    expect(res.headers['x-request-id']).toBe(res.body.requestId)
    expect(JSON.stringify(res.body)).not.toContain('db exploded')
    expect(logs).toHaveLength(1)
    const line = JSON.parse(logs[0])
    expect(line).toMatchObject({ level: 'error', requestId: res.body.requestId, context: 'test.x' })
    expect(line.error.message).toBe('db exploded at row 7')
    expect(line.error.cause.message).toBe('socket hang up')
    expect(line.error.stack).toContain('db exploded')
  })

  it('redacts keys, tokens and passwords from the log', async () => {
    const res = await request(appThatFails(new Error(`sign with ${KEY} using Bearer ${JWT}; db postgres://u:pw123@h/db; {"password":"hunter2"}`))).get('/x')
    expect(res.status).toBe(500)
    const text = logs.join('\n')
    for (const secret of [KEY, JWT, 'pw123', 'hunter2']) expect(text).not.toContain(secret)
  })

  it('works on a router mounted without the middleware', async () => {
    const app = express()
    app.get('/x', (_req, res) => sendServerError(res, 'plain string', 'Failed', 'test.plain', 502))
    const res = await request(app).get('/x')
    expect(res.status).toBe(502)
    expect(res.body.requestId).toMatch(/^[0-9a-f-]{36}$/)
    expect(JSON.parse(logs[0]).error.value).toBe('plain string')
  })
})

describe('redact', () => {
  it('redacts DER-encoded Hedera private keys of both key types', () => {
    const { PrivateKey } = require('@hashgraph/sdk')
    for (const key of [PrivateKey.generateED25519(), PrivateKey.generateECDSA()]) {
      const der = key.toStringDer()
      const out = redact(`operator key ${der} loaded`)
      expect(out).not.toContain(der.slice(-64))
      expect(out).toContain('[redacted-der-key]')
    }
  })

  it('keeps 48-byte transaction hashes readable', () => {
    const hash = '0x' + 'cd'.repeat(48)
    expect(redact(`released in ${hash}`)).toBe(`released in ${hash}`)
  })

  it('keeps ordinary text and EVM addresses', () => {
    const addr = '0x742d35cc6639c0532feb217f5e4b9af48bf9ba2a'
    expect(redact(`agreement 17 for ${addr}`)).toBe(`agreement 17 for ${addr}`)
  })
})

describe('global errorHandler', () => {
  it('never answers the internal message or stack, even with NODE_ENV=development', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = 'development'
    try {
      const { errorHandler } = require('../../src/middleware/security')
      const app = express()
      app.use(requestIdMiddleware)
      app.get('/boom', () => { throw new Error('internal detail 42') })
      app.use(errorHandler)
      const res = await request(app).get('/boom')
      expect(res.status).toBe(500)
      expect(res.body).toEqual({ success: false, error: 'Internal server error', requestId: res.headers['x-request-id'] })
      expect(JSON.stringify(res.body)).not.toContain('internal detail')
    } finally {
      process.env.NODE_ENV = previous
      spy.mockRestore()
    }
  })

  it('answers body-parser refusals with their 4xx status and a stable code, and logs them', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { errorHandler } = require('../../src/middleware/security')
      const app = express()
      app.use(requestIdMiddleware)
      app.use(express.json({ limit: '1kb' }))
      app.post('/echo', (_req, res) => { res.json({ ok: true }) })
      app.use(errorHandler)
      const big = await request(app).post('/echo').set('Content-Type', 'application/json').send(JSON.stringify({ x: 'a'.repeat(5000) }))
      expect(big.status).toBe(413)
      expect(big.body).toEqual({ success: false, error: 'Request body is too large', requestId: big.headers['x-request-id'], data: { code: 'PAYLOAD_TOO_LARGE' } })
      const bad = await request(app).post('/echo').set('Content-Type', 'application/json').send('{not json')
      expect(bad.status).toBe(400)
      expect(bad.body.data).toEqual({ code: 'INVALID_BODY' })
      expect(spy.mock.calls.map(c => String(c[0])).some(l => l.includes(big.headers['x-request-id']))).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })
})
