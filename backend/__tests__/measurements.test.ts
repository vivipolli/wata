import { describe, it, expect, beforeEach, afterEach } from '@jest/globals'
import { PrismaDatabase, getPrismaClient } from '../src/services/orm/prismaDatabase'
import { importIneaCsv } from '../src/score/ineaImport'

// Imports are idempotent: the same source record and parameter is stored once.
describe('Measurement records', () => {
  let database: PrismaDatabase

  beforeEach(async () => {
    process.env.DATABASE_URL = 'file:./data/test-db.sqlite'
    database = new PrismaDatabase()
    await database.initialize()
    await getPrismaClient().measurements.deleteMany()
  })

  afterEach(async () => {
    await database.close()
  })

  const record = (overrides: object = {}) => ({
    stationCode: '00RJ24MC0010', sampledAt: '2025-01-21', parameter: 'turbidez_UNT', value: 12.5, unit: 'NTU',
    qualifier: null, source: 'INEA', sourceRef: 'xlsx:b930b9e0:2025:120', ...overrides
  })

  it('stores each source record once and counts duplicates', async () => {
    await expect(database.insertMeasurements([record(), record({ parameter: 'pH', unit: 'pH', value: 7.1 })])).resolves.toEqual({ inserted: 2, duplicates: 0 })
    await expect(database.insertMeasurements([record(), record({ sourceRef: 'xlsx:b930b9e0:2025:121' })])).resolves.toEqual({ inserted: 1, duplicates: 1 })
  })

  it('returns a station period in sampling order, with qualifiers', async () => {
    await database.insertMeasurements([
      record({ sampledAt: '2025-03-10', sourceRef: 'r2', qualifier: '<', value: 2, parameter: 'DBO_5d_20C_mg_L_O2', unit: 'mg/L O2' }),
      record({ sampledAt: '2025-01-21', sourceRef: 'r1' }),
      record({ sampledAt: '2024-12-01', sourceRef: 'r0' }),
      record({ sampledAt: '2026-02-01', sourceRef: 'r4' }),
      record({ stationCode: '00RJ04MC0002', sourceRef: 'r3' })
    ])
    const rows = await database.getMeasurements('00RJ24MC0010', new Date('2025-01-01'), new Date('2025-12-31'))
    expect(rows.map(r => [r.source_ref, r.qualifier])).toEqual([['r1', null], ['r2', '<']])
  })

  it('imports the canonical INEA CSV through the shared path into the real table, once', async () => {
    const sha = 'b930b9e0'.padEnd(64, '0')
    const csv = [
      'estacao,data,aba,linha,parametro_id,unidade,qualificador,valor_num',
      '00RJ04MC0010,2024-03-12,2024,10,od,mg/L,MEDIDO,7.5',
      '00RJ04MC0010 - Rio Macaé,2024-03-12,2024,11,turbidez,NTU,ABAIXO_LD,1',
      '00RJ04XX0001,2024-03-12,2024,12,od,mg/L,MEDIDO,6'
    ].join('\n')
    const dry = await importIneaCsv(database, csv, sha, ['00RJ04MC0010'], { dryRun: true })
    expect(dry).toMatchObject({ kind: 'dryRun', toImport: 2, blockers: [] })
    expect(await getPrismaClient().measurements.count()).toBe(0)
    await expect(importIneaCsv(database, csv, sha, ['00RJ04MC0010'], { dryRun: false })).resolves.toMatchObject({ kind: 'stored', inserted: 2, duplicates: 0 })
    await expect(importIneaCsv(database, csv, sha, ['00RJ04MC0010'], { dryRun: false })).resolves.toMatchObject({ kind: 'stored', inserted: 0, duplicates: 2 })
    const rows = await database.getMeasurements('MC0010', new Date('2024-01-01'), new Date('2024-12-31'))
    expect(rows.map(r => [r.parameter, r.qualifier])).toEqual(expect.arrayContaining([['OD_mg_L_O2', null], ['turbidez_UNT', '<']]))
  })
})
