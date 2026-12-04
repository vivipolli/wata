/**
 * The one INEA import path, shared by the command-line script and POST /api/measurements/import-inea.
 * Reads the canonical CSV produced by the dMRV data engine, accounts for every row (importIneaRows),
 * stops before writing anything when a requested row would be lost or mixed (importBlockers) and
 * stores the rest in chunks. Re-running the same file stores nothing twice: the source ref is the
 * spreadsheet hash, sheet, row and raw station, unique in the database.
 */
import { parseCsvWithHeader } from './csv'
import { importIneaRows, importBlockers, type IneaImportReport, type IneaRow } from './inea'
import type { MeasurementInput } from './measurements'

export const INEA_SHA256 = /^[0-9a-f]{64}$/
// Raw 12-character code of the INEA spreadsheet (e.g. 00RJ04MC0010), not the bulletin code
export const INEA_RAW_STATION = /^[0-9A-Z]{12}$/
export const INEA_COLUMNS = ['estacao', 'data', 'parametro_id', 'unidade', 'qualificador', 'valor_num', 'aba', 'linha'] as const
const CHUNK = 500

/** Input the caller must fix; the message is written for the user and names no internals. */
export class IneaImportInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IneaImportInputError'
  }
}

export interface IneaImportStore {
  insertMeasurements(rows: MeasurementInput[]): Promise<{ inserted: number; duplicates: number }>
}

export type IneaImportResult =
  | { kind: 'dryRun'; report: IneaImportReport; blockers: string[]; toImport: number }
  | { kind: 'blocked'; report: IneaImportReport; blockers: string[] }
  | { kind: 'stored'; report: IneaImportReport; inserted: number; duplicates: number }

export async function importIneaCsv(
  store: IneaImportStore,
  csvText: string,
  spreadsheetSha256: string,
  stations: string[],
  options: { dryRun: boolean }
): Promise<IneaImportResult> {
  if (!INEA_SHA256.test(spreadsheetSha256)) throw new IneaImportInputError('sha256 must be the 64-character lower-case SHA-256 of the source spreadsheet')
  if (stations.length === 0 || !stations.every(s => INEA_RAW_STATION.test(s))) {
    throw new IneaImportInputError('stations must list raw 12-character INEA station codes (0-9, A-Z), separated by commas')
  }
  // A byte order mark would otherwise become part of the first column name
  const text = csvText.replace(/^﻿/, '')
  if (text.trim() === '') throw new IneaImportInputError('The CSV file is empty')
  const { header, rows } = parseCsvWithHeader(text)
  const missing = INEA_COLUMNS.filter(c => !header.includes(c))
  if (missing.length > 0) throw new IneaImportInputError(`The CSV is not the canonical INEA file: missing column(s) ${missing.join(', ')}`)
  if (rows.length === 0) throw new IneaImportInputError('The CSV has a header but no data rows')

  const { inputs, report } = importIneaRows(rows as unknown as IneaRow[], spreadsheetSha256, stations)
  const blockers = importBlockers(report)
  if (options.dryRun) return { kind: 'dryRun', report, blockers, toImport: inputs.length }
  if (blockers.length > 0) return { kind: 'blocked', report, blockers }

  let inserted = 0
  let duplicates = 0
  for (let i = 0; i < inputs.length; i += CHUNK) {
    const result = await store.insertMeasurements(inputs.slice(i, i + CHUNK))
    inserted += result.inserted
    duplicates += result.duplicates
  }
  return { kind: 'stored', report, inserted, duplicates }
}
