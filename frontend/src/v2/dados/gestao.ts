/* Manager operations of the v2 screens: create and link agreements, score a period, release and retry
 * payments, reconcile, and read the global payment and oracle lists. Every write goes to a backend route
 * restricted to MANAGER; the paid ones (score submission, release) are sent by the server's own accounts,
 * never by the browser, and only after an explicit confirmation on screen. Answers are checked before use;
 * a malformed one is an error, never a guessed value. */
import apiClient from '../../services/api';
import { statusHttp, type PagamentoApi } from './detalhe';

const EVM = /^0x[0-9a-fA-F]{40}$/;
const UINT = /^\d+$/;
const TX_ID = /^\d+\.\d+\.\d+@\d+\.\d+$/;

/** What a failed call tells the screen: HTTP status, the stable code (data.code, code or data.reason) and extra data. */
export interface Falha { status?: number; codigo: string | null; dados: Record<string, unknown> }

export function lerFalha(e: unknown): Falha {
  const corpo = (e as { response?: { data?: Record<string, unknown> } })?.response?.data;
  const dados = corpo && typeof corpo.data === 'object' && corpo.data !== null ? corpo.data as Record<string, unknown> : {};
  const codigo = typeof dados.code === 'string' ? dados.code : typeof corpo?.code === 'string' ? corpo.code
    : typeof dados.reason === 'string' ? dados.reason : null;
  return { status: statusHttp(e), codigo, dados };
}

/** Network or server failures (no answer, 5xx without a known code) get the full error in the console. */
export function registrarSeInesperada(contexto: string, e: unknown, f: Falha) {
  if (f.status === undefined || (f.status >= 500 && f.codigo === null) || f.codigo === 'INTERNAL') console.error(`${contexto} failed:`, e);
}

// ---------------------------------------------------------------- agreements

export interface NovoAcordo {
  producerName: string; producerAddress: string; funderAddress: string; stationCode: string;
  hectares: number; baseValue: number; periodAmount: string; scoreThreshold: number; periodCount: number; governanceMode: 'AUTO' | 'HYBRID';
  durationDays?: number; locationLat?: number; locationLng?: number;
}
export interface ChamadaEscrow { function: 'createAgreement'; args: { producer: string; funder: string; periodAmount: string; scoreThreshold: number; mode: 'AUTO' | 'HYBRID'; periodCount: number } }
export interface AcordoCriado { id: number; agreementHash: string; escrowCall: ChamadaEscrow }

function lerChamadaEscrow(c: unknown): ChamadaEscrow | null {
  const x = c as Partial<ChamadaEscrow> | null; const a = x?.args;
  if (!x || x.function !== 'createAgreement' || !a || !EVM.test(String(a.producer)) || !EVM.test(String(a.funder))
    || !UINT.test(String(a.periodAmount)) || !Number.isInteger(a.scoreThreshold) || !Number.isInteger(a.periodCount) || (a.mode !== 'AUTO' && a.mode !== 'HYBRID')) return null;
  return x as ChamadaEscrow;
}

export async function criarAcordo(a: NovoAcordo): Promise<AcordoCriado> {
  const r = await apiClient.post('/agreements', a);
  const d = r.data?.data;
  const chamada = lerChamadaEscrow(d?.escrowCall);
  if (!Number.isSafeInteger(d?.id) || typeof d?.agreementHash !== 'string' || !chamada) throw new Error('Unexpected answer from POST /agreements');
  return { id: d.id, agreementHash: d.agreementHash, escrowCall: chamada };
}

export async function vincularAcordo(id: number, onchainAgreementId: number, transactionId?: string): Promise<{ blockchainId: number }> {
  const corpo: Record<string, unknown> = { onchainAgreementId };
  if (transactionId) corpo.transactionId = transactionId;
  const r = await apiClient.post(`/agreements/${id}/link-onchain`, corpo);
  const d = r.data?.data;
  if (d?.blockchainId !== onchainAgreementId) throw new Error('Unexpected answer from link-onchain');
  return { blockchainId: d.blockchainId };
}

export const valida = {
  evm: (v: string) => EVM.test(v.trim()),
  txId: (v: string) => TX_ID.test(v.trim()),
  estacao: (v: string) => /^[0-9A-Z]{6,20}$/.test(v.trim()),
  // Number of periods an agreement may open: PESEscrowV3 accepts 1 to MAX_PERIODS (1000)
  periodos: (v: string) => /^[1-9]\d{0,3}$/.test(v.trim()) && Number(v.trim()) <= 1000,
  inteiroPositivo: (v: string) => /^[1-9]\d{0,8}$/.test(v.trim()),
  inteiroNaoNegativo: (v: string) => /^(0|[1-9]\d{0,15})$/.test(v.trim()),
};

// ---------------------------------------------------------------- score of a period

export interface ParametroNota { id: string; weight: number; status: string; compliance: number | null; compliant: number; nonCompliant: number }
export interface RelatorioNota { status: 'scored' | 'insufficient_coverage'; score: number | null; onchainScore: number | null; coverage: number; ruleVersion: number; parameters: ParametroNota[] }
export type ResultadoNota =
  | { status: 'preview'; measurements: number; report: RelatorioNota }
  | { status: 'no_score'; report: RelatorioNota }
  | { status: 'submitted'; batchId: number; periodId: number; auditHash: string; onchainScore: number; onchainState: string; transactionId: string; transactionHash: string | null; report: RelatorioNota };

function lerRelatorio(r: unknown): RelatorioNota | null {
  const x = r as Partial<RelatorioNota> | null;
  if (!x || (x.status !== 'scored' && x.status !== 'insufficient_coverage') || typeof x.coverage !== 'number' || !Array.isArray(x.parameters)) return null;
  return x as RelatorioNota;
}

/** preview: free score from the stored measurements, on its own route (a backend without it answers 404, never a
 * paid submission); otherwise score and submit (the oracle account pays). */
export async function calcularNota(agreementId: number, from: string, to: string, preview: boolean, reopenPeriodId?: number): Promise<ResultadoNota> {
  // reopenPeriodId names the on-chain period the manager reopened: only the submission carries it (the preview is the same score)
  const r = await apiClient.post(preview ? '/oracle/score-period/preview' : '/oracle/score-period', { agreementId, from, to, ...(!preview && reopenPeriodId !== undefined ? { reopenPeriodId } : {}) });
  const d = r.data?.data; const report = lerRelatorio(d?.report);
  if (!report) throw new Error('Unexpected answer from score-period');
  if (preview && d.status === 'preview' && Number.isInteger(d.measurements)) return { status: 'preview', measurements: d.measurements, report };
  if (!preview && d.status === 'no_score') return { status: 'no_score', report };
  if (!preview && d.status === 'submitted' && Number.isInteger(d.periodId) && typeof d.transactionId === 'string') return { ...d, report } as ResultadoNota;
  throw new Error('Unexpected answer from score-period');
}

// ---------------------------------------------------------------- payments

export type ResultadoLiberacao =
  | { tipo: 'liberado' | 'retido'; paymentId: number; amount: string; transactionId: string; transactionHash: string | null; hcs: boolean }
  | { tipo: 'desconhecido'; paymentId: number; transactionId: string };

function lerLiberacao(status: number, d: Record<string, unknown> | undefined): ResultadoLiberacao {
  if (status === 202 && d && d.outcome === 'unknown' && Number.isInteger(d.paymentId) && typeof d.transactionId === 'string') {
    return { tipo: 'desconhecido', paymentId: d.paymentId as number, transactionId: d.transactionId };
  }
  if (d && (d.outcome === 'released' || d.outcome === 'deferred') && Number.isInteger(d.paymentId) && typeof d.amount === 'string' && typeof d.transactionId === 'string') {
    return { tipo: d.outcome === 'released' ? 'liberado' : 'retido', paymentId: d.paymentId as number, amount: d.amount, transactionId: d.transactionId,
      transactionHash: typeof d.transactionHash === 'string' ? d.transactionHash : null, hcs: typeof d.hcsTransactionId === 'string' };
  }
  throw new Error('Unexpected answer from the release route');
}

/** Releases the latest validated period of an agreement (the server's account sends the release). */
export async function liberarPagamento(agreementId: number): Promise<ResultadoLiberacao> {
  const r = await apiClient.post(`/payments/trigger-check/${agreementId}`, {});
  return lerLiberacao(r.status, r.data?.data);
}

/** Retries a pending or failed payment; the chain state decides whether it can be released. */
export async function reprocessarPagamento(paymentId: number): Promise<ResultadoLiberacao> {
  const r = await apiClient.post(`/payments/process/${paymentId}`, {});
  return lerLiberacao(r.status, r.data?.data);
}

export interface Conciliacao { paymentId: number; action: 'completed' | 'deferred' | 'failed' | 'waiting' | 'unchanged' | 'error'; reason?: string }
const ACOES_CONCILIACAO = ['completed', 'deferred', 'failed', 'waiting', 'unchanged', 'error'];

/** Reads lost release outcomes from the ledger by their stored transaction ids. Nothing is sent. */
export async function conciliarPagamentos(): Promise<Conciliacao[]> {
  const r = await apiClient.post('/payments/reconcile', {});
  const d = r.data?.data;
  if (!Array.isArray(d) || !d.every(x => Number.isInteger(x?.paymentId) && ACOES_CONCILIACAO.includes(x?.action))) throw new Error('Unexpected answer from reconcile');
  return d as Conciliacao[];
}

export interface Estatisticas { pendingPayments: number; totalPendingAmount: string }
export interface LogOraculo { id: number; batch_id: number | null; action: string; timestamp: string; transaction_hash: string | null }
export interface EstatisticasOraculo { pendingBatches: number; recentSubmissions: number; lastActivity: string | null }

export const leitorPagamentos = {
  async estatisticas(): Promise<Estatisticas> {
    const d = (await apiClient.get('/payments/stats')).data?.data;
    if (!Number.isInteger(d?.pendingPayments) || !UINT.test(String(d?.totalPendingAmount))) throw new Error('Unexpected answer from payments/stats');
    return d;
  },
  async historico(limite = 50): Promise<PagamentoApi[]> {
    const d = (await apiClient.get(`/payments/history?limit=${limite}`)).data?.data;
    if (!Array.isArray(d?.payments)) throw new Error('Unexpected answer from payments/history');
    return d.payments;
  },
  async oraculo(): Promise<EstatisticasOraculo> {
    const d = (await apiClient.get('/oracle/stats')).data?.data;
    if (!Number.isInteger(d?.pendingBatches) || !Number.isInteger(d?.recentSubmissions)) throw new Error('Unexpected answer from oracle/stats');
    return d;
  },
  async logs(limite = 20): Promise<LogOraculo[]> {
    const d = (await apiClient.get(`/oracle/logs?limit=${limite}`)).data?.data;
    if (!Array.isArray(d)) throw new Error('Unexpected answer from oracle/logs');
    return d;
  },
};

/** Payments the manager may retry: the backend accepts process only for pending or failed. */
export const podeReprocessar = (p: PagamentoApi) => p.status === 'pending' || p.status === 'failed';
/** Payments with a lost outcome wait for reconciliation (processing, with or without a transaction id). */
export const aguardaConciliacao = (p: PagamentoApi) => p.status === 'processing';
/** A payment released on-chain (paid, or kept by the contract for the producer) can be certified. */
export const podeCertificar = (p: PagamentoApi) => (p.status === 'completed' || p.status === 'deferred') && !!p.transaction_hash && p.period_id != null;
