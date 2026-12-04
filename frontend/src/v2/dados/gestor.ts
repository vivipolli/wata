/* Manager decisions through the CoorRe mandate gate. The backend prepares the decision document and the
 * exact gate call; before anything reaches the wallet, the browser checks that the call encodes exactly the
 * document shown and the choice the manager made, and that the evidence hash is the SHA-256 of that
 * document. The wallet signs; the backend records the decision only after reading it from the ledger. */
import { decodeFunctionData, parseAbi } from 'viem';
import apiClient from '../../services/api';
import { statusHttp } from './detalhe';
import type { EstadoPeriodo } from '../ds';

export const ABI_DECIDE = parseAbi(['function decide(bytes32 mandateId, uint256 agreementId, uint256 periodId, bytes32 auditHash, uint8 verdict, bytes32 evidenceHash) returns (bool)']);
export const CODIGO_VEREDITO = { approve: 1, reject: 2 } as const;
export type Veredito = keyof typeof CODIGO_VEREDITO;

const HEX32 = /^(0x)?[0-9a-fA-F]{64}$/;
const ENDERECO = /^0x[0-9a-fA-F]{40}$/;
const HASH_TX = /^0x[0-9a-fA-F]{64}$/;
const sem0x = (h: string) => h.replace(/^0x/i, '').toLowerCase();

export interface PeriodoPendente {
  agreementId: number; onchainId: number; periodId: number; producerName: string; stationCode: string | null;
  score: number | null; scoreThreshold: number | null; auditHash: string | null; approvalDeadline: string;
}

// Decision document of format coorre-decision/1, as the backend builds it
export interface DocumentoDecisao {
  format: 'coorre-decision/1'; hostId: string; decisionPoint: string; case_ref: string; case_id: string; chainId: number;
  escrow: string; agreementId: string; periodId: string; auditHash: string; score: string; scoreVersion: string;
  verdict: Veredito; mandateId: string; delegate: string; path: string;
}
export interface ChamadaDecisao { to: `0x${string}`; data: `0x${string}`; evidenceHash: string; document: DocumentoDecisao; approvalDeadline: number }

// Minimal RFC 8785 canonical form (strings, integers, null, arrays, objects): same as the backend builder
export function jcs(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return '[' + v.map(jcs).join(',') + ']';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + jcs(o[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

export async function sha256Hex(texto: string): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

export type FalhaVerificacao = 'formato' | 'escolha' | 'chamada' | 'evidencia' | 'delegado';

/** Checks a prepared decision against what the manager chose. Returns null when everything matches. */
export async function verificarChamada(c: unknown, escolha: { item: PeriodoPendente; veredito: Veredito; delegado: string }): Promise<FalhaVerificacao | null> {
  const x = c as Partial<ChamadaDecisao> | null;
  const d = x?.document;
  if (!x || !d || typeof x.to !== 'string' || !ENDERECO.test(x.to) || typeof x.data !== 'string' || !/^0x[0-9a-fA-F]+$/.test(x.data)
    || typeof x.evidenceHash !== 'string' || !HEX32.test(x.evidenceHash) || d.format !== 'coorre-decision/1'
    || !HEX32.test(String(d.mandateId)) || !HEX32.test(String(d.auditHash))) return 'formato';
  if (d.verdict !== escolha.veredito || d.agreementId !== String(escolha.item.onchainId) || d.periodId !== String(escolha.item.periodId)) return 'escolha';
  if (String(d.delegate).toLowerCase() !== escolha.delegado.toLowerCase()) return 'delegado';
  let args: readonly unknown[];
  try {
    const dec = decodeFunctionData({ abi: ABI_DECIDE, data: x.data });
    if (dec.functionName !== 'decide') return 'chamada';
    args = dec.args;
  } catch { return 'chamada'; }
  const [mandateId, agreementId, periodId, auditHash, verdict, evidenceHash] = args as [string, bigint, bigint, string, number, string];
  if (sem0x(mandateId) !== sem0x(d.mandateId) || agreementId !== BigInt(d.agreementId) || periodId !== BigInt(d.periodId)
    || sem0x(auditHash) !== sem0x(d.auditHash) || verdict !== CODIGO_VEREDITO[escolha.veredito] || sem0x(evidenceHash) !== sem0x(x.evidenceHash)) return 'chamada';
  // The evidence anchored on-chain must be the fingerprint of exactly the document shown
  if ((await sha256Hex(jcs(d))) !== sem0x(x.evidenceHash)) return 'evidencia';
  return null;
}

// Every documented error code of /api/decisions, read from the response body
export const CODIGOS_DECISAO = ['WALLET_NOT_VERIFIED', 'NOT_A_DELEGATE', 'OUT_OF_SCOPE', 'VERDICT_NOT_ALLOWED', 'MANDATE_NOT_ACTIVE',
  'PERIOD_NOT_PENDING', 'DEADLINE_PASSED', 'WOULD_REVERT', 'NOT_VISIBLE_YET', 'TRANSACTION_FAILED', 'NOT_A_DECISION',
  'DECISION_MISMATCH', 'DECISION_NOT_FOUND', 'AGREEMENT_NOT_FOUND', 'NOT_LINKED', 'LEDGER_UNAVAILABLE', 'INTERNAL'] as const;
export type CodigoDecisao = typeof CODIGOS_DECISAO[number] | 'DESCONHECIDO';

export function codigoDaFalha(e: unknown): { codigo: CodigoDecisao; motivo?: string; reenviarEmMs?: number } {
  const corpo = (e as { response?: { data?: Record<string, unknown> } })?.response?.data;
  const c = corpo && typeof corpo.code === 'string' ? corpo.code : undefined;
  const codigo = (CODIGOS_DECISAO as readonly string[]).includes(c ?? '') ? c as CodigoDecisao : (statusHttp(e) === 502 ? 'LEDGER_UNAVAILABLE' : 'DESCONHECIDO');
  const motivo = typeof corpo?.reason === 'string' ? corpo.reason : undefined;
  const segundos = typeof corpo?.retryAfterSeconds === 'number' && corpo.retryAfterSeconds > 0 && corpo.retryAfterSeconds <= 60 ? corpo.retryAfterSeconds : undefined;
  return { codigo, motivo, reenviarEmMs: segundos !== undefined ? segundos * 1000 : undefined };
}

export const clienteDecisao = {
  async preparar(agreementId: number, periodId: number, veredito: Veredito): Promise<unknown> {
    const r = await apiClient.post(`/decisions/call/${agreementId}/${periodId}`, { verdict: veredito });
    return r.data?.data;
  },
  async confirmar(evidenceHash: string, transactionHash: string): Promise<{ status: string; executedOnEscrow: boolean }> {
    const r = await apiClient.post('/decisions/confirm', { evidenceHash, transactionHash });
    return r.data?.data;
  },
};

interface AcordoLista { id: number; producer_name: string; station_code?: string | null; score_threshold?: number | null; blockchain_id?: number | null; is_active?: boolean }
interface PeriodoApi { periodId: number; state: EstadoPeriodo; score: number | null; auditHash: string | null; approvalDeadline: string | null; expired?: boolean }

/** A period that needs the manager without a decision: its approval window passed (expire is due) or it is
 * rejected or under review (re-score or closeNoPay). Read from the chain on every load, never assumed. */
export interface PeriodoAEncerrar {
  agreementId: number; onchainId: number; periodId: number; producerName: string; stationCode: string | null;
  state: 'PendingApproval' | 'Rejected' | 'InReview'; approvalDeadline: string | null;
}
type Leitura = { acordos: () => Promise<AcordoLista[]>; periodos: (id: number) => Promise<PeriodoApi[]> };

/** One pass over the linked active agreements: periods awaiting a decision within their deadline, and periods
 * waiting to be closed (deadline passed without a decision, rejected or under review). */
export async function listarPeriodosGestor(agora: number, ler: Leitura): Promise<{ pendentes: PeriodoPendente[]; aEncerrar: PeriodoAEncerrar[] }> {
  const acordos = (await ler.acordos()).filter(a => a.blockchain_id != null && a.is_active !== false);
  const pendentes: PeriodoPendente[] = []; const aEncerrar: PeriodoAEncerrar[] = [];
  // At most 4 agreements read at a time, as the periods route itself limits its ledger reads
  for (let i = 0; i < acordos.length; i += 4) {
    const lote = acordos.slice(i, i + 4);
    const lidos = await Promise.all(lote.map(async a => ({ a, ps: await ler.periodos(a.id) })));
    for (const { a, ps } of lidos) {
      const base = { agreementId: a.id, onchainId: a.blockchain_id as number, producerName: a.producer_name, stationCode: a.station_code ?? null };
      for (const p of ps) {
        if (p.state === 'Rejected' || p.state === 'InReview') { aEncerrar.push({ ...base, periodId: p.periodId, state: p.state, approvalDeadline: p.approvalDeadline }); continue; }
        if (p.state !== 'PendingApproval' || !p.approvalDeadline) continue;
        const prazo = Date.parse(p.approvalDeadline);
        if (!Number.isFinite(prazo)) continue;
        // The server says whether the window passed (its clock, the chain's deadline); the local clock decides only without it
        const vencido = typeof p.expired === 'boolean' ? p.expired : prazo <= agora;
        if (vencido) { aEncerrar.push({ ...base, periodId: p.periodId, state: 'PendingApproval', approvalDeadline: p.approvalDeadline }); continue; }
        if (prazo <= agora) continue;
        pendentes.push({ ...base, periodId: p.periodId, score: p.score, scoreThreshold: a.score_threshold ?? null, auditHash: p.auditHash, approvalDeadline: p.approvalDeadline });
      }
    }
  }
  pendentes.sort((x, y) => Date.parse(x.approvalDeadline) - Date.parse(y.approvalDeadline));
  return { pendentes, aEncerrar };
}

/** Periods awaiting a decision, still within their deadline, across the linked active agreements. */
export async function listarPendentes(agora: number, ler: Leitura): Promise<PeriodoPendente[]> {
  return (await listarPeriodosGestor(agora, ler)).pendentes;
}

export const leitorPendentes = {
  async acordos(): Promise<AcordoLista[]> {
    const r = await apiClient.get('/agreements');
    const d = r.data?.data;
    return Array.isArray(d) ? d : Array.isArray(d?.agreements) ? d.agreements : [];
  },
  async periodos(id: number): Promise<PeriodoApi[]> {
    const r = await apiClient.get(`/periods/agreement/${id}`);
    return Array.isArray(r.data?.data?.periods) ? r.data.data.periods : [];
  },
};

export const TENTATIVAS_CONFIRMACAO = 6;
export const valido = { hashTx: (h: unknown): h is `0x${string}` => typeof h === 'string' && HASH_TX.test(h) };
