/* Data of the producer dashboard. Read only: nothing here writes or signs.
 * - on-chain period states and the pending withdrawal: GET /periods/agreement/:id (Mirror Node)
 *   (each period carries the stored batch the contract holds, so no separate batch list is needed)
 * - payments: the same route as the agreement detail
 * - measurements of the agreement station: GET /measurements?station=
 * - certificates of released payments: GET /certificates/payment/:id (404 means none yet)
 * Every answer is checked before use; a malformed one is an error, never a guessed value. */
import { useCallback, useEffect, useRef, useState } from 'react';
import apiClient from '../../services/api';
import { ehEstadoPeriodo, cancelada, cliente, statusHttp, type PagamentoApi } from './detalhe';
import type { EstadoPeriodo, Idioma } from '../ds';
import type { CertificadoApi } from './certificados';

const UINT = /^\d+$/;
const HEX64 = /^[0-9a-fA-F]{64}$/;
const EVM = /^0x[0-9a-fA-F]{40}$/;

export interface PeriodoOnchainApi {
  periodId: number;
  // Stored batch behind the period: the one whose audit hash the contract holds, else the newest
  batch: { id: number; periodStart: string | null } | null;
  state: EstadoPeriodo;
  score: number | null;
  scoreVersion: number | null;
  auditHash: string | null;
  approvalDeadline: string | null;
}

export interface PeriodosApi {
  agreementId: number;
  onchainId: number;
  unit: 'tinybar';
  source: 'mirror-node';
  readAt: string;
  truncated: boolean;
  periods: PeriodoOnchainApi[];
  // Read for the producer the contract pays; matchesRegistered says whether it is the stored address
  pendingWithdrawal: { address: string; amount: string; matchesRegistered: boolean };
}

export interface MedicaoApi {
  id: number;
  station_code: string;
  parameter: string;
  value: number | null;
  unit: string;
  qualifier: string | null;
  sampled_at: string;
  source: string;
}

// One contract for the certificate routes (backend certificateView, camelCase): the same type the certificate screens read
export type { CertificadoApi };

const ehData = (s: unknown) => typeof s === 'string' && !Number.isNaN(Date.parse(s));

function periodoValido(p: unknown): p is PeriodoOnchainApi {
  const x = p as PeriodoOnchainApi;
  const b = x?.batch;
  return !!x && Number.isSafeInteger(x.periodId) && x.periodId >= 0 && ehEstadoPeriodo(x.state)
    && (b === null || (!!b && Number.isSafeInteger(b.id) && (b.periodStart === null || ehData(b.periodStart))))
    && (x.score === null || (Number.isInteger(x.score) && x.score >= 0 && x.score <= 100))
    && (x.scoreVersion === null || Number.isInteger(x.scoreVersion))
    && (x.auditHash === null || (typeof x.auditHash === 'string' && HEX64.test(x.auditHash)))
    && (x.approvalDeadline === null || ehData(x.approvalDeadline));
}

// Checks the contract of GET /periods/agreement/:id; anything else is rejected.
export function validarPeriodos(d: unknown): PeriodosApi {
  const x = d as PeriodosApi;
  const pend = x?.pendingWithdrawal;
  const ok = !!x && Number.isSafeInteger(x.agreementId) && Number.isSafeInteger(x.onchainId) && x.unit === 'tinybar'
    && x.source === 'mirror-node' && ehData(x.readAt) && typeof x.truncated === 'boolean'
    && Array.isArray(x.periods) && x.periods.every(periodoValido)
    && !!pend && typeof pend.address === 'string' && EVM.test(pend.address) && typeof pend.amount === 'string' && UINT.test(pend.amount)
    && typeof pend.matchesRegistered === 'boolean';
  if (!ok) throw new Error('periods: unexpected answer');
  return x;
}

function medicaoValida(m: unknown): m is MedicaoApi {
  const x = m as MedicaoApi;
  return !!x && typeof x.parameter === 'string' && typeof x.unit === 'string' && ehData(x.sampled_at)
    && (x.value === null || typeof x.value === 'number') && (x.qualifier === null || typeof x.qualifier === 'string');
}

export const clienteProdutor = {
  async periodos(id: number, signal?: AbortSignal): Promise<PeriodosApi> {
    const r = await apiClient.get(`/periods/agreement/${id}`, { signal });
    if (!r.data?.success) throw new Error('periods');
    return validarPeriodos(r.data.data);
  },
  async medicoes(estacao: string, signal?: AbortSignal): Promise<MedicaoApi[]> {
    const r = await apiClient.get('/measurements', { params: { station: estacao }, signal });
    const d = r.data?.data;
    if (!r.data?.success || !Array.isArray(d) || !d.every(medicaoValida)) throw new Error('measurements: unexpected answer');
    return d as MedicaoApi[];
  },
  // null: the payment has no certificate yet (the route answers a JSON 404)
  async certificado(pagamentoId: number, signal?: AbortSignal): Promise<CertificadoApi | null> {
    try {
      const r = await apiClient.get(`/certificates/payment/${pagamentoId}`, { signal });
      const c = r.data?.data as CertificadoApi | undefined;
      if (!r.data?.success || !c || typeof c.status !== 'string' || c.paymentId !== pagamentoId) throw new Error('certificate: unexpected answer');
      return c;
    } catch (e) {
      const corpo = (e as { response?: { data?: { success?: unknown } } }).response?.data;
      if (statusHttp(e) === 404 && corpo?.success === false) return null;
      throw e;
    }
  },
};

// Each load gets its own AbortController: a late answer for an older agreement never lands.
function useCarga() {
  const atual = useRef<AbortController | null>(null);
  useEffect(() => () => atual.current?.abort(), []);
  return useCallback(() => { atual.current?.abort(); const c = new AbortController(); atual.current = c; return c.signal; }, []);
}

export type SituacaoPeriodos =
  | { tipo: 'carregando' } | { tipo: 'pronto'; dados: PeriodosApi } | { tipo: 'naoVinculado' }
  | { tipo: 'semPermissao' } | { tipo: 'naoEncontrado' } | { tipo: 'indisponivel' } | { tipo: 'erro' };

export function situacaoDoErroPeriodos(e: unknown): SituacaoPeriodos {
  switch (statusHttp(e)) {
    case 409: return { tipo: 'naoVinculado' };
    case 403: return { tipo: 'semPermissao' };
    case 404: {
      // A JSON 404 is a missing agreement; a backend without the route answers its default page
      const corpo = (e as { response?: { data?: unknown } }).response?.data;
      const json = corpo !== null && typeof corpo === 'object' && (corpo as { success?: unknown }).success === false;
      return json ? { tipo: 'naoEncontrado' } : { tipo: 'indisponivel' };
    }
    default: return { tipo: 'erro' };
  }
}

export function usePeriodosOnchain(id: number | null, vinculado: boolean) {
  const [situacao, setSituacao] = useState<SituacaoPeriodos>({ tipo: 'carregando' });
  const nova = useCarga();
  const carregar = useCallback(async () => {
    const signal = nova();
    if (id == null) return;
    if (!vinculado) { setSituacao({ tipo: 'naoVinculado' }); return; }
    setSituacao({ tipo: 'carregando' });
    try {
      const dados = await clienteProdutor.periodos(id, signal);
      if (!signal.aborted) setSituacao({ tipo: 'pronto', dados });
    } catch (e) {
      if (signal.aborted || cancelada(e)) return;
      console.error(`Reading the on-chain periods of agreement ${id} failed:`, e);
      setSituacao(situacaoDoErroPeriodos(e));
    }
  }, [id, vinculado, nova]);
  useEffect(() => { void carregar(); }, [carregar]);
  return { situacao, recarregar: carregar };
}

export type SituacaoPagamentos = { tipo: 'carregando' } | { tipo: 'pronto'; pagamentos: PagamentoApi[] } | { tipo: 'erro' };

// Payments recorded for the agreement. A failed read is an error state, never an empty list:
// "no payment" would be a false statement about money already paid.
export function usePagamentos(id: number | null) {
  const [situacao, setSituacao] = useState<SituacaoPagamentos>({ tipo: 'carregando' });
  const nova = useCarga();
  const carregar = useCallback(async () => {
    const signal = nova();
    if (id == null) return;
    setSituacao({ tipo: 'carregando' });
    try {
      const pagamentos = await cliente.pagamentos(id, signal);
      if (!signal.aborted) setSituacao({ tipo: 'pronto', pagamentos });
    } catch (e) {
      if (signal.aborted || cancelada(e)) return;
      console.error(`Loading the payments of agreement ${id} failed:`, e);
      setSituacao({ tipo: 'erro' });
    }
  }, [id, nova]);
  useEffect(() => { void carregar(); }, [carregar]);
  return { situacao, recarregar: carregar };
}

export type SituacaoMedicoes = { tipo: 'semEstacao' } | { tipo: 'carregando' } | { tipo: 'pronto'; medicoes: MedicaoApi[] } | { tipo: 'erro' };

export function useMedicoes(estacao: string | null | undefined) {
  const [situacao, setSituacao] = useState<SituacaoMedicoes>({ tipo: 'carregando' });
  const nova = useCarga();
  const carregar = useCallback(async () => {
    const signal = nova();
    if (!estacao) { setSituacao({ tipo: 'semEstacao' }); return; }
    setSituacao({ tipo: 'carregando' });
    try {
      const medicoes = await clienteProdutor.medicoes(estacao, signal);
      if (!signal.aborted) setSituacao({ tipo: 'pronto', medicoes });
    } catch (e) {
      if (signal.aborted || cancelada(e)) return;
      console.error(`Loading the measurements of station ${estacao} failed:`, e);
      setSituacao({ tipo: 'erro' });
    }
  }, [estacao, nova]);
  useEffect(() => { void carregar(); }, [carregar]);
  return { situacao, recarregar: carregar };
}

// Certificates are read only for released payments; each one is asked once, a few at a time.
export const MAX_CERTIFICADOS = 24;
export type ItemCertificado = { pagamento: PagamentoApi; certificado: CertificadoApi | null };
export type SituacaoCertificados = { tipo: 'carregando' } | { tipo: 'pronto'; itens: ItemCertificado[]; omitidos: number } | { tipo: 'erro' };

export function useCertificados(pagamentos: PagamentoApi[] | null) {
  const [situacao, setSituacao] = useState<SituacaoCertificados>({ tipo: 'carregando' });
  const nova = useCarga();
  const chave = pagamentos?.map(p => p.id).join(',') ?? null;
  const carregar = useCallback(async () => {
    const signal = nova();
    if (pagamentos == null) return;
    setSituacao({ tipo: 'carregando' });
    const alvo = pagamentos.slice(0, MAX_CERTIFICADOS);
    try {
      const itens: ItemCertificado[] = [];
      for (let i = 0; i < alvo.length; i += 4) {
        const parte = await Promise.all(alvo.slice(i, i + 4).map(async p => ({ pagamento: p, certificado: await clienteProdutor.certificado(p.id, signal) })));
        if (signal.aborted) return;
        itens.push(...parte);
      }
      if (!signal.aborted) setSituacao({ tipo: 'pronto', itens, omitidos: pagamentos.length - alvo.length });
    } catch (e) {
      if (signal.aborted || cancelada(e)) return;
      console.error('Loading certificates failed:', e);
      setSituacao({ tipo: 'erro' });
    }
  }, [chave, nova]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void carregar(); }, [carregar]);
  return { situacao, recarregar: carregar };
}

// A payment counts as released only when the backend recorded it as completed or the chain says Released.
export const pagamentoLiberado = (p: PagamentoApi) => p.status === 'completed' || p.onchain_state === 'Released';

export interface LinhaPeriodo {
  chave: string;
  periodoId: number;
  rotulo: string;
  estado: EstadoPeriodo;
  score: number | null;
  versao: number | null;
  auditHash: string | null;
  prazo: string | null;
  loteId: number | null;
  pagamento?: PagamentoApi;
}

function rotuloDoPeriodo(inicioIso: string | null | undefined, periodoId: number, idioma: Idioma): string {
  const inicio = inicioIso ? new Date(inicioIso) : null;
  return inicio && !Number.isNaN(inicio.getTime())
    ? inicio.toLocaleDateString(idioma === 'en' ? 'en-GB' : 'pt-BR', { month: 'short', year: 'numeric', timeZone: 'UTC' })
    : `#${periodoId}`;
}

// One row per on-chain period, oldest first. The batch comes with the period (the backend picks the
// one whose audit hash the contract holds). The payment is the one for the hash the contract holds,
// else the one for that batch; a match by period id alone only takes a released payment, because an
// earlier rejected attempt of the same period has its own row.
export function montarLinhas(on: PeriodoOnchainApi[], pagamentos: PagamentoApi[], idioma: Idioma): LinhaPeriodo[] {
  return [...on].sort((a, b) => a.periodId - b.periodId).map(p => {
    const hash = p.auditHash?.toLowerCase();
    const pagamento = (hash ? pagamentos.find(x => x.audit_hash?.toLowerCase() === hash) : undefined)
      ?? (p.batch ? pagamentos.find(x => x.batch_id === p.batch!.id) : undefined)
      ?? pagamentos.find(x => x.period_id === p.periodId && pagamentoLiberado(x));
    return {
      chave: String(p.periodId), periodoId: p.periodId, rotulo: rotuloDoPeriodo(p.batch?.periodStart, p.periodId, idioma),
      estado: p.state, score: p.score, versao: p.scoreVersion, auditHash: p.auditHash, prazo: p.approvalDeadline, loteId: p.batch?.id ?? null, pagamento,
    };
  });
}

export interface GrupoMedicoes { chave: string; parametro: string; unidade: string; pontos: { t: number; v: number }[]; censuradas: number; semValor: number }

// Groups by parameter and unit (a series never mixes units). Only measured values are plotted:
// a censored record holds a detection limit, not a measurement, so it is counted, not drawn.
export function agruparMedicoes(medicoes: MedicaoApi[]): GrupoMedicoes[] {
  const grupos = new Map<string, GrupoMedicoes>();
  for (const m of medicoes) {
    const chave = `${m.parameter}|${m.unit}`;
    let g = grupos.get(chave);
    if (!g) { g = { chave, parametro: m.parameter, unidade: m.unit, pontos: [], censuradas: 0, semValor: 0 }; grupos.set(chave, g); }
    if (m.qualifier) g.censuradas++;
    else if (m.value === null || !Number.isFinite(m.value)) g.semValor++;
    else g.pontos.push({ t: Date.parse(m.sampled_at), v: m.value });
  }
  for (const g of grupos.values()) g.pontos.sort((a, b) => a.t - b.t);
  return [...grupos.values()].sort((a, b) => a.parametro.localeCompare(b.parametro) || a.unidade.localeCompare(b.unidade));
}

// Time domain of a series; a single sample gets a month on each side so the axis is never empty.
export function dominioDe(pontos: { t: number }[]): [number, number] {
  const ts = pontos.map(p => p.t);
  const a = Math.min(...ts), b = Math.max(...ts);
  const MES = 30 * 24 * 3600 * 1000;
  return a === b ? [a - MES, b + MES] : [a, b];
}
