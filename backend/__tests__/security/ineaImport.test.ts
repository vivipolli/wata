/**
 * INEA import accounting. Some INEA sheets write a station code with a trailing space or with the water
 * body appended; those rows used to be dropped without a trace. Every row must now end imported,
 * skipped for an expected reason, out of scope, malformed or rejected with a reason, and an import with
 * lost or mixed requested rows must stop.
 */
import { normalizeStationCode } from '../../src/score/stations'
import { importIneaRows, importBlockers, fromInea, type IneaRow } from '../../src/score/inea'

const SHA = 'b930b9e0'.padEnd(64, '0')
const row = (estacao: string, over: Partial<IneaRow> = {}): IneaRow => ({
  estacao, data: '2024-03-12', parametro_id: 'od', unidade: 'mg/L', qualificador: 'MEDIDO', valor_num: '7.5', aba: '2024', linha: '10', ...over
})

describe('normalizeStationCode', () => {
  it('keeps a clean code as it is', () => {
    expect(normalizeStationCode('00RJ04MC0010')).toEqual({ ok: true, code: '00RJ04MC0010', suffix: null, changed: false })
  })
  it('recovers the code from a trailing space, a no-break space and lower case', () => {
    expect(normalizeStationCode('00RJ04MC0010 ')).toMatchObject({ ok: true, code: '00RJ04MC0010', suffix: null, changed: true })
    expect(normalizeStationCode('00RJ04MC0010 ')).toMatchObject({ ok: true, code: '00RJ04MC0010', changed: true })
    expect(normalizeStationCode('00rj04mc0010')).toMatchObject({ ok: true, code: '00RJ04MC0010', changed: true })
  })
  it('recovers the code when the water body is appended, with or without spaces around the dash', () => {
    expect(normalizeStationCode('00RJ04MC0010 - Rio Macaé')).toEqual({ ok: true, code: '00RJ04MC0010', suffix: 'Rio Macaé', changed: true })
    expect(normalizeStationCode('00RJ22JC0200 -RIO JACARÉ')).toMatchObject({ ok: true, code: '00RJ22JC0200', suffix: 'RIO JACARÉ' })
  })
  it('rejects, never guesses, codes that are not 12 characters or carry anything else', () => {
    expect(normalizeStationCode('00RJ04OUO0020')).toEqual({ ok: false, reason: 'malformed' })
    expect(normalizeStationCode('00RJ11MB00080')).toEqual({ ok: false, reason: 'malformed' })
    expect(normalizeStationCode('00RJ04MC0010 Rio Macaé')).toEqual({ ok: false, reason: 'malformed' })
    expect(normalizeStationCode('00RJ04MC0010 -')).toEqual({ ok: false, reason: 'malformed' })
    expect(normalizeStationCode('   ')).toEqual({ ok: false, reason: 'empty' })
  })
})

describe('fromInea', () => {
  it('stores the bulletin code of a station written with a suffix', () => {
    expect(fromInea(row('00RJ04MC0010 - Rio Macaé'))).toMatchObject({ station: 'MC0010' })
    expect(fromInea(row('00RJ04MC0010 '))).toMatchObject({ station: 'MC0010' })
  })
})

describe('importIneaRows', () => {
  const STATIONS = ['00RJ04MC0010', '00RJ24MC0010']

  it('imports the rows a trailing space or a water body used to hide', () => {
    const rows = [
      row('00RJ04MC0010', { linha: '1' }),
      row('00RJ04MC0010 ', { linha: '2' }),
      row('00RJ04MC0010 ', { linha: '3' }),
      row('00RJ04MC0010 - Rio Macaé', { linha: '4' }),
      row('00rj04mc0010', { linha: '5' })
    ]
    const { inputs, report } = importIneaRows(rows, SHA, STATIONS)
    expect(inputs).toHaveLength(5)
    expect(inputs.every(i => i.stationCode === 'MC0010')).toBe(true)
    // The raw cell stays in the source ref, so the original identity is never lost
    expect(inputs[3].sourceRef).toBe(`xlsx:${SHA}:2024:4:00RJ04MC0010 - Rio Macaé`)
    expect(report.normalized).toEqual({ trailing_or_odd_space: 2, water_body_suffix: 1, lower_case: 1 })
    expect(importBlockers(report)).toEqual([])
  })

  it('accounts for every row read and names each reason', () => {
    const rows = [
      row('00RJ04MC0010'),
      row('00RJ04MC0010', { parametro_id: 'ecoli' }),
      row('00RJ04MC0010', { valor_num: '' }),
      row('00RJ04SP0010'),
      row('00RJ04OUO0020'),
      row('00RJ04OUO0020')
    ]
    const { report } = importIneaRows(rows, SHA, STATIONS)
    expect(report).toMatchObject({
      rowsRead: 6, inScope: 3, imported: 1, outOfScope: 1,
      skipped: { parameter_not_in_rule: 1, no_value: 1 },
      malformedStations: { '00RJ04OUO0020': 2 }
    })
    expect(report.imported + report.skipped.parameter_not_in_rule + report.skipped.no_value).toBe(report.inScope)
    expect(importBlockers(report)).toEqual([])
  })

  it('stops the import when a requested value is not a number', () => {
    const { inputs, report } = importIneaRows([row('00RJ04MC0010', { valor_num: '1,5' })], SHA, STATIONS)
    expect(inputs).toHaveLength(0)
    expect(report.rejected.unparsable_value).toBe(1)
    expect(importBlockers(report).join(' ')).toMatch(/not a number/)
  })

  it('stops the import when a requested row fails validation, counting rows and messages apart', () => {
    const { report } = importIneaRows([row('00RJ04MC0010', { data: '12/03/2024', unidade: 'ppm' })], SHA, STATIONS)
    expect(report.rejected.invalidRows).toBe(1)
    expect(Object.values(report.rejected.invalid).reduce((a, b) => a + b, 0)).toBe(2)
    expect(importBlockers(report).join(' ')).toMatch(/1 requested rows failed validation/)
  })

  it('stops the import when one code is written with two different water bodies', () => {
    const rows = [row('00RJ04MC0010 - Rio Macaé'), row('00RJ04MC0010 - Rio das Ostras')]
    const { report } = importIneaRows(rows, SHA, STATIONS)
    expect(report.ambiguousSuffixes).toEqual({ '00RJ04MC0010': ['rio das ostras', 'rio macaé'] })
    expect(importBlockers(report).join(' ')).toMatch(/different water bodies/)
  })

  it('treats spacing and case differences of the same water body as one name', () => {
    const rows = [row('00RJ04MC0010 - Rio Macaé'), row('00RJ04MC0010 -  RIO MACAÉ')]
    expect(importIneaRows(rows, SHA, STATIONS).report.ambiguousSuffixes).toEqual({})
  })
})
