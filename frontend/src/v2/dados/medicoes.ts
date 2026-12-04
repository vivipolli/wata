/* Measurements for the manager: import the canonical INEA CSV (checked first without storing, then
 * stored), enter measurements by hand, and read what is stored for a station. The INEA rules (station
 * codes, parameters, units, the accounting of every row) live only in the backend importer; the
 * browser sends the file and shows the report. The spreadsheet fingerprint (SHA-256 of the original
 * file) is computed here, so the file itself never has to be uploaded. */
import apiClient from '../../services/api';

const SHA256 = /^[0-9a-f]{64}$/;
// Raw 12-character INEA station codes, as the importer expects (e.g. 00RJ04MC0010)
const ESTACAO_BRUTA = /^[0-9A-Z]{12}$/;
/** Largest CSV the import route accepts (the backend and the proxy allow 40 MB). */
export const MAX_CSV_BYTES = 40 * 1024 * 1024;

export interface RelatorioImportacao {
  rowsRead: number; outOfScope: number; inScope: number; imported: number;
  malformedStations: Record<string, number>;
  skipped: { parameter_not_in_rule: number; no_value: number };
  rejected: { unparsable_value: number; invalidRows: number; invalid: Record<string, number> };
  ambiguousSuffixes: Record<string, string[]>;
}
export type ResultadoImportacao =
  | { dryRun: true; report: RelatorioImportacao; blockers: string[]; toImport: number }
  | { dryRun: false; report: RelatorioImportacao; inserted: number; duplicates: number };

export function lerEstacoes(texto: string): { ok: true; estacoes: string[] } | { ok: false; invalidas: string[] } {
  const itens = [...new Set(texto.split(/[\s,;]+/).map(s => s.trim().toUpperCase()).filter(Boolean))];
  const invalidas = itens.filter(s => !ESTACAO_BRUTA.test(s));
  if (itens.length === 0) return { ok: false, invalidas: [] };
  return invalidas.length ? { ok: false, invalidas } : { ok: true, estacoes: itens };
}

export const shaValido = (s: string) => SHA256.test(s.trim().toLowerCase());

export async function sha256DoArquivo(arquivo: Blob): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', await arquivo.arrayBuffer());
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

function relatorioValido(r: unknown): r is RelatorioImportacao {
  const x = r as Partial<RelatorioImportacao> | null;
  return !!x && [x.rowsRead, x.inScope, x.outOfScope, x.imported].every(Number.isInteger) && !!x.skipped && !!x.rejected;
}

export async function importarInea(csv: string, sha256: string, estacoes: string[], dryRun: boolean): Promise<ResultadoImportacao> {
  const q = new URLSearchParams({ sha256: sha256.trim().toLowerCase(), stations: estacoes.join(','), dryRun: dryRun ? '1' : '0' });
  const r = await apiClient.post(`/measurements/import-inea?${q}`, csv, { headers: { 'Content-Type': 'text/csv' }, timeout: 120_000 });
  const d = r.data?.data;
  if (!relatorioValido(d?.report)) throw new Error('Unexpected answer from import-inea');
  if (dryRun && d.dryRun === true && Array.isArray(d.blockers) && Number.isInteger(d.toImport)) return d;
  if (!dryRun && d.dryRun === false && Number.isInteger(d.inserted) && Number.isInteger(d.duplicates)) return d;
  throw new Error('Unexpected answer from import-inea');
}

export interface MedicaoNova {
  stationCode: string; sampledAt: string; parameter: string; value: number; unit: string;
  qualifier: '<' | '>' | '?' | null; source: string; sourceRef: string;
}

/** Stores a batch (1 to 1000); one invalid record rejects the whole batch, nothing partial is stored. */
export async function lancarMedicoes(m: MedicaoNova[]): Promise<{ inserted: number; duplicates: number }> {
  const r = await apiClient.post('/measurements', { measurements: m });
  const d = r.data?.data;
  if (!Number.isInteger(d?.inserted) || !Number.isInteger(d?.duplicates)) throw new Error('Unexpected answer from POST /measurements');
  return d;
}

export interface MedicaoApi { id: number; station_code: string; sampled_at: string; parameter: string; value: number; unit: string; qualifier: string | null; source: string; source_ref: string }

export async function consultarMedicoes(estacao: string, de: string, ate: string): Promise<MedicaoApi[]> {
  const q = new URLSearchParams({ station: estacao, from: de, to: ate });
  const d = (await apiClient.get(`/measurements?${q}`)).data?.data;
  if (!Array.isArray(d)) throw new Error('Unexpected answer from GET /measurements');
  return d;
}

/** Errors of one record of a rejected manual batch, by row index, as the backend lists them. */
export function invalidosDoLote(dados: Record<string, unknown>): { index: number; errors: string[] }[] {
  const lista = Array.isArray(dados.invalid) ? dados.invalid : [];
  return lista.filter((x): x is { index: number; errors: string[] } => Number.isInteger(x?.index) && Array.isArray(x?.errors));
}

/** Parameters of the pilot scoring rule with their CONAMA catalog unit, as defaults for manual entry. The backend
 * validates every record; medicoes.test.ts fails if this list drifts from backend/src/score (rule and catalog). */
export const PARAMETROS: { id: string; unidade: string }[] = [
  { id: 'OD_mg_L_O2', unidade: 'mg/L O2' },
  { id: 'DBO_5d_20C_mg_L_O2', unidade: 'mg/L O2' },
  { id: 'pH', unidade: 'pH' },
  { id: 'fosforo_total_mg_L_P', unidade: 'mg/L P' },
  { id: 'nitrato_mg_L_N', unidade: 'mg/L N' },
  { id: 'turbidez_UNT', unidade: 'UNT' },
  { id: 'solidos_dissolvidos_totais_mg_L', unidade: 'mg/L' },
];
