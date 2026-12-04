/**
 * POST /api/measurements/import-inea: the INEA import through the API, on the same path as the script
 * (score/ineaImport.ts). Only a manager imports; a dry run never writes; a real run with anything that
 * would lose or mix requested rows writes nothing; a re-import stores no duplicates; refusals carry a
 * stable code the screen can tell apart.
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'

jest.mock('../../src/services/orm/prismaDatabase', () => ({ PrismaDatabase: class {} }))

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-0123456789'
process.env.JWT_SECRET = JWT_SECRET

import measurementRoutes from '../../src/routes/measurements'
import { requestIdMiddleware } from '../../src/utils/serverError'
import fs from 'fs'
import path from 'path'

const USERS: Record<number, any> = {
  1: { id: 1, email: 'producer@test.local', name: 'Producer', role: 'PRODUCER', is_active: true },
  2: { id: 2, email: 'investor@test.local', name: 'Investor', role: 'INVESTOR', is_active: true },
  3: { id: 3, email: 'manager@test.local', name: 'Manager', role: 'MANAGER', is_active: true }
}
const sign = (id: number) => jwt.sign({ userId: id, email: USERS[id].email, role: USERS[id].role }, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '1h', issuer: 'wata-chain', audience: 'wata-users'
})

const SHA = 'b930b9e0'.padEnd(64, '0')
const HEADER = 'estacao,data,aba,linha,parametro_id,parametro,unidade,qualificador,valor_bruto,valor_num,flags,coluna_original'
const line = (estacao: string, linha: string, valor = '7.5', parametro = 'od') =>
  `${estacao},2024-03-12,2024,${linha},${parametro},OD,mg/L,MEDIDO,${valor},${valor},,OD (mg/L)`
const CSV = [HEADER, line('00RJ04MC0010', '1'), line('00RJ04MC0010', '2'), line('00RJ04MC0010', '3', '', 'dqo'), line('00RJ04XX0001', '4')].join('\n') + '\n'

describe('POST /api/measurements/import-inea', () => {
  let db: any
  let app: express.Application
  // Rows actually stored, keyed by source ref: the unique index of the real table
  let stored: Set<string>

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    stored = new Set()
    db = {
      getUserById: jest.fn(async (id: number) => USERS[id] ?? null),
      insertMeasurements: jest.fn(async (rows: Array<{ sourceRef: string }>) => {
        let inserted = 0
        let duplicates = 0
        for (const r of rows) {
          if (stored.has(r.sourceRef)) duplicates++
          else { stored.add(r.sourceRef); inserted++ }
        }
        return { inserted, duplicates }
      }),
      getMeasurements: jest.fn(async () => [])
    }
    app = express()
    app.use(requestIdMiddleware)
    // Same global JSON limit as the server: the CSV route has its own, larger, text limit
    app.use(express.json({ limit: '10mb' }))
    app.use('/api/measurements', measurementRoutes(db))
  })

  afterEach(() => jest.restoreAllMocks())

  const post = (user: number, query: string, body: string, type = 'text/csv') =>
    request(app).post(`/api/measurements/import-inea?${query}`).set('Authorization', `Bearer ${sign(user)}`).set('Content-Type', type).send(body)
  const q = (dryRun: '0' | '1', stations = '00RJ04MC0010', sha = SHA) => `sha256=${sha}&stations=${stations}&dryRun=${dryRun}`

  it('is refused to producers and investors', async () => {
    for (const user of [1, 2]) {
      const res = await post(user, q('0'), CSV)
      expect(res.status).toBe(403)
    }
    expect(db.insertMeasurements).not.toHaveBeenCalled()
  })

  it('reports a dry run without writing anything', async () => {
    const res = await post(3, q('1'), CSV)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ dryRun: true, blockers: [], toImport: 2 })
    expect(res.body.data.report).toMatchObject({ rowsRead: 4, inScope: 3, outOfScope: 1, imported: 2, skipped: { parameter_not_in_rule: 1, no_value: 0 } })
    expect(db.insertMeasurements).not.toHaveBeenCalled()
  })

  it('stores a real run and stores nothing twice on a re-import', async () => {
    const first = await post(3, q('0'), CSV)
    expect(first.status).toBe(201)
    expect(first.body.data).toMatchObject({ dryRun: false, inserted: 2, duplicates: 0 })
    const again = await post(3, q('0'), CSV)
    expect(again.status).toBe(201)
    expect(again.body.data).toMatchObject({ inserted: 0, duplicates: 2 })
    expect(stored.size).toBe(2)
  })

  it('stores nothing when a requested row would be lost, and says why with a stable code', async () => {
    const bad = [HEADER, line('00RJ04MC0010', '1'), line('00RJ04MC0010', '2', 'abc')].join('\n')
    const dry = await post(3, q('1'), bad)
    expect(dry.status).toBe(200)
    expect(dry.body.data.blockers.length).toBeGreaterThan(0)
    const res = await post(3, q('0'), bad)
    expect(res.status).toBe(422)
    expect(res.body.data.code).toBe('IMPORT_BLOCKED')
    expect(res.body.data.blockers[0]).toMatch(/not a number/)
    expect(db.insertMeasurements).not.toHaveBeenCalled()
  })

  it.each([
    ['a bad hash', q('1', '00RJ04MC0010', 'abc')],
    ['an upper-case hash', q('1', '00RJ04MC0010', SHA.toUpperCase())],
    ['no station', q('1', '')],
    ['a bulletin code instead of the raw code', q('1', 'MC0010')],
    ['a missing dryRun', `sha256=${SHA}&stations=00RJ04MC0010`]
  ])('rejects %s with INVALID_INPUT', async (_label, query) => {
    const res = await post(3, query, CSV)
    expect(res.status).toBe(400)
    expect(res.body.data.code).toBe('INVALID_INPUT')
    expect(db.insertMeasurements).not.toHaveBeenCalled()
  })

  it.each([
    ['an empty file', ''],
    ['a file with only the header', HEADER + '\n'],
    ['a file that is not the canonical CSV', 'a,b\n1,2\n']
  ])('rejects %s with INVALID_INPUT', async (_label, body) => {
    const res = await post(3, q('1'), body)
    expect(res.status).toBe(400)
    expect(res.body.data.code).toBe('INVALID_INPUT')
  })

  it('accepts a byte order mark before the header', async () => {
    const res = await post(3, q('1'), '﻿' + CSV)
    expect(res.status).toBe(200)
    expect(res.body.data.toImport).toBe(2)
  })

  it('refuses any content type other than text/csv', async () => {
    const res = await post(3, q('1'), JSON.stringify({ csv: CSV }), 'application/json')
    expect(res.status).toBe(415)
    expect(res.body.data.code).toBe('UNSUPPORTED_MEDIA_TYPE')
  })

  it('accepts a CSV above the global JSON limit and answers 413 above its own, logged with the request id', async () => {
    const filler = line('00RJ04XX0001', '9') + '\n'
    const big = HEADER + '\n' + filler.repeat(Math.ceil((11 * 1024 * 1024) / filler.length))
    const ok = await post(3, q('1'), big)
    expect(ok.status).toBe(200)
    const huge = HEADER + '\n' + filler.repeat(Math.ceil((41 * 1024 * 1024) / filler.length))
    const res = await post(3, q('1'), huge)
    expect(res.status).toBe(413)
    expect(res.body.data.code).toBe('PAYLOAD_TOO_LARGE')
    const logged = (console.error as jest.Mock).mock.calls.map(c => String(c[0]))
    expect(logged.some(l => l.includes(res.body.data.requestId) && l.includes('importInea'))).toBe(true)
  })

  it('is the only import path: the script runs the shared import, not its own copy', () => {
    const script = fs.readFileSync(path.join(__dirname, '../../src/scripts/importIneaMeasurements.ts'), 'utf8')
    expect(script).toMatch(/importIneaCsv/)
    expect(script).not.toMatch(/importIneaRows|importBlockers|insertMeasurements/)
  })
})
