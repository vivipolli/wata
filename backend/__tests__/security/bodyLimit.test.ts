/**
 * The request body limit fits the largest real payload and nothing far beyond it (audit 2026-11-20: it was
 * 10 MB, ten times the staging proxy's own cap, for bodies that never exceed about 0.9 MB).
 */
import express from 'express'
import request from 'supertest'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))
import { bodyParsers, errorHandler } from '../../src/middleware/security'

const app = express()
app.use(bodyParsers)
app.post('/echo', (req, res) => { res.json({ count: (req.body?.measurements ?? []).length }) })
app.use(errorHandler)

// The largest batch the measurements route accepts: 1000 records, every text field at its validated maximum
const record = {
  stationCode: 'X'.repeat(20), sampledAt: '2025-03-10T08:30:15.123-03:00', parameter: 'P'.repeat(40), value: -1234567.123456789,
  unit: 'U'.repeat(30), qualifier: '<', source: 'S'.repeat(40), sourceRef: 'ç'.repeat(200)
}

describe('request body limit', () => {
  it('accepts the largest real batch of measurements', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const res = await request(app).post('/echo').set('Content-Type', 'application/json')
      .send(JSON.stringify({ measurements: Array(1000).fill(record) }))
    expect(res.status).toBe(200)
    expect(res.body.count).toBe(1000)
  })

  it('refuses a body over 1 MB with 413', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const res = await request(app).post('/echo').set('Content-Type', 'application/json')
      .send(JSON.stringify({ measurements: [], padding: 'x'.repeat(1.5 * 1024 * 1024) }))
    expect(res.status).toBe(413)
    expect(res.body.data).toEqual({ code: 'PAYLOAD_TOO_LARGE' })
  })
})
