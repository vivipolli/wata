import type { Measurement } from './engine'
import type { MeasurementInput } from './measurements'
import { validateMeasurementInput } from './measurements'
import { bulletinStation, normalizeStationCode } from './stations'

/** A normalized row of the public INEA spreadsheet (dMRV engine output). */
export interface IneaRow {
  estacao: string
  data: string
  parametro_id: string
  unidade: string
  qualificador: string
  valor_num: string
  // Sheet and row in the INEA spreadsheet (dMRV engine output)
  aba?: string
  linha?: string
}

/**
 * INEA parameter id -> CONAMA catalog id, with the unit rewrite each one needs. OD and BOD are by
 * definition oxygen (mg/L = mg/L O2); nitrate and total phosphorus keep plain mg/L, which the engine
 * treats as an unknown base. "nitratos" (2025 sheet) is "nitrato" under a new name: confirmed by the
 * domain specialist on 2026-10-25 (never in the same sample or year as "nitrato", same unit, same IQA
 * role, station medians 2025/2024 of 1.14 across 159 stations, far from the NO3/N factor 4.43).
 */
const PARAMETERS: Record<string, { id: string; unit?: (unit: string) => string }> = {
  od: { id: 'OD_mg_L_O2', unit: u => (u === 'mg/L' ? 'mg/L O2' : u) },
  dbo: { id: 'DBO_5d_20C_mg_L_O2', unit: u => (u === 'mg/L' ? 'mg/L O2' : u) },
  ph: { id: 'pH', unit: u => (u === '' ? 'pH' : u) },
  fosforototal: { id: 'fosforo_total_mg_L_P' },
  nitrato: { id: 'nitrato_mg_L_N' },
  nitratos: { id: 'nitrato_mg_L_N' },
  turbidez: { id: 'turbidez_UNT' },
  solidosdissolvidostotais: { id: 'solidos_dissolvidos_totais_mg_L' }
}

// MEDIDO: measured; ABAIXO_LD: below the detection limit; ACIMA_LIMITE: above the method range;
// FORA_LD: 2025 status 2, outside the detection limit with no direction
const QUALIFIERS: Record<string, Measurement['qualifier']> = {
  MEDIDO: null, ABAIXO_LD: '<', ACIMA_LIMITE: '>', FORA_LD: '?'
}

// Unicode spaces some INEA sheets carry instead of a plain space
const ODD_SPACE = /[   -​  　﻿]/

/**
 * The station of a row: its normalized 12-character code (bulletin code where it is a known rename),
 * or the raw cell when it cannot be normalized, so validation rejects it instead of it vanishing.
 */
function stationOf(raw: string): string {
  const n = normalizeStationCode(raw)
  return n.ok ? bulletinStation(n.code) : raw
}

export function fromInea(row: IneaRow): Measurement | null {
  const map = PARAMETERS[row.parametro_id]
  if (!map) return null
  const value = row.valor_num === '' ? null : Number(row.valor_num)
  return {
    parameter: map.id,
    value,
    unit: map.unit ? map.unit(row.unidade) : row.unidade,
    // An unknown qualifier code is treated as censored with no direction (never as measured)
    qualifier: row.qualificador in QUALIFIERS ? QUALIFIERS[row.qualificador] : '?',
    // Bulletin code where the raw code is a known rename (G-33)
    station: stationOf(row.estacao),
    sampledAt: row.data
  }
}

/**
 * INEA rows to records for storage. The source ref locates the record in the spreadsheet (file hash,
 * sheet, row) and keeps the raw station code, so re-importing the same file never duplicates it and
 * the original identity is never lost. Unmapped parameters and rows without a value are skipped;
 * importIneaRows accounts for every row and is what imports must use.
 */
export function ineaRowsToMeasurementInputs(rows: IneaRow[], spreadsheetSha: string): MeasurementInput[] {
  const out: MeasurementInput[] = []
  for (const row of rows) {
    const m = fromInea(row)
    if (!m || m.value === null || !Number.isFinite(m.value)) continue
    out.push(toInput(m, row, spreadsheetSha))
  }
  return out
}

function toInput(m: Measurement, row: IneaRow, spreadsheetSha: string): MeasurementInput {
  return {
    stationCode: m.station,
    sampledAt: m.sampledAt,
    parameter: m.parameter,
    value: m.value as number,
    unit: m.unit,
    qualifier: m.qualifier,
    source: 'INEA',
    sourceRef: `xlsx:${spreadsheetSha}:${row.aba}:${row.linha}:${row.estacao}`
  }
}

/** Accounting of an INEA import: every row read ends in exactly one of these places. */
export interface IneaImportReport {
  rowsRead: number
  // Rows whose station cell could not be normalized, by raw cell (never matched to any station)
  malformedStations: Record<string, number>
  // Rows of stations that were not requested
  outOfScope: number
  inScope: number
  imported: number
  // Expected skips: the parameter is not in the scoring catalogue, or the cell has no value
  skipped: { parameter_not_in_rule: number; no_value: number }
  // Data problems in requested rows; invalid counts each validation message, invalidRows the rows
  rejected: { unparsable_value: number; invalidRows: number; invalid: Record<string, number> }
  // Requested rows whose station cell had to be normalized, by kind
  normalized: { trailing_or_odd_space: number; water_body_suffix: number; lower_case: number }
  // A requested code written with two different water bodies: the station identity is ambiguous
  ambiguousSuffixes: Record<string, string[]>
}

/**
 * Maps the INEA rows of the requested stations (raw 12-character codes) to measurements and accounts
 * for every row: each one is imported, skipped for an expected reason, out of scope, malformed or
 * rejected with its reason. Nothing is dropped silently.
 */
export function importIneaRows(rows: IneaRow[], spreadsheetSha: string, stations: string[]): { inputs: MeasurementInput[]; report: IneaImportReport } {
  const wanted = new Set(stations.map(s => s.toUpperCase()))
  const report: IneaImportReport = {
    rowsRead: rows.length, malformedStations: {}, outOfScope: 0, inScope: 0, imported: 0,
    skipped: { parameter_not_in_rule: 0, no_value: 0 },
    rejected: { unparsable_value: 0, invalidRows: 0, invalid: {} },
    normalized: { trailing_or_odd_space: 0, water_body_suffix: 0, lower_case: 0 },
    ambiguousSuffixes: {}
  }
  const suffixes = new Map<string, Set<string>>()
  const inputs: MeasurementInput[] = []
  for (const row of rows) {
    const n = normalizeStationCode(row.estacao)
    if (!n.ok) {
      report.malformedStations[row.estacao] = (report.malformedStations[row.estacao] ?? 0) + 1
      continue
    }
    if (!wanted.has(n.code)) { report.outOfScope++; continue }
    report.inScope++
    if (n.suffix) {
      report.normalized.water_body_suffix++
      const set = suffixes.get(n.code) ?? new Set<string>()
      set.add(n.suffix.normalize('NFC').toLowerCase().replace(/\s+/g, ' '))
      suffixes.set(n.code, set)
    } else if (row.estacao !== row.estacao.trim() || ODD_SPACE.test(row.estacao)) {
      report.normalized.trailing_or_odd_space++
    } else if (n.changed) {
      report.normalized.lower_case++
    }
    const m = fromInea(row)
    if (!m) { report.skipped.parameter_not_in_rule++; continue }
    if (m.value === null) { report.skipped.no_value++; continue }
    if (!Number.isFinite(m.value)) { report.rejected.unparsable_value++; continue }
    const input = toInput(m, row, spreadsheetSha)
    const errors = validateMeasurementInput(input)
    if (errors.length > 0) {
      report.rejected.invalidRows++
      for (const e of errors) report.rejected.invalid[e] = (report.rejected.invalid[e] ?? 0) + 1
      continue
    }
    inputs.push(input)
  }
  report.imported = inputs.length
  for (const [code, set] of suffixes) if (set.size > 1) report.ambiguousSuffixes[code] = [...set].sort()
  return { inputs, report }
}

/** Problems that must stop an import: data of a requested station that would otherwise be lost or mixed. */
export function importBlockers(report: IneaImportReport): string[] {
  const out: string[] = []
  if (report.rejected.unparsable_value > 0) out.push(`${report.rejected.unparsable_value} requested rows with a value that is not a number`)
  if (report.rejected.invalidRows > 0) out.push(`${report.rejected.invalidRows} requested rows failed validation: ${JSON.stringify(report.rejected.invalid)}`)
  for (const [code, names] of Object.entries(report.ambiguousSuffixes)) out.push(`station ${code} is written with different water bodies: ${names.join(' | ')}`)
  const accounted = report.imported + report.skipped.parameter_not_in_rule + report.skipped.no_value + report.rejected.unparsable_value + report.rejected.invalidRows
  if (accounted !== report.inScope) out.push(`${report.inScope - accounted} requested rows are unaccounted for`)
  const malformed = Object.values(report.malformedStations).reduce((a, b) => a + b, 0)
  if (report.inScope + report.outOfScope + malformed !== report.rowsRead) out.push('rows read do not add up')
  return out
}
