/* Agreement detail for the v2 screens: the stored agreement, its scored periods (oracle batches),
 * its payments and the on-chain balance read through the backend. Read only: nothing here writes. */
import { useCallback, useEffect, useRef, useState } from 'react';
import apiClient from '../../services/api';
import type { EstadoPeriodo } from '../ds';
import { ESTADOS } from '../ds';
import type { AcordoApi } from './acordos';

export interface LoteApi {
  id: number;
  agreement_id: number;
  audit_hash: string;
  score: number;
  validation_status: string;
  created_at: string;
  period_id?: number | null;
  period_start?: string | null;
  period_end?: string | null;
  score_version?: number | null;
  transaction_hash?: string | null;
}

export interface PagamentoApi {
  id: number;
  agreement_id: number;
  batch_id?: number | null;
  amount: string;
  status: string;
  created_at: string;
  processed_at?: string | null;
  transaction_hash?: string | null;
  transaction_id?: string | null;
  audit_hash?: string | null;
  period_id?: number | null;
  onchain_state?: string | null;
}

// Contract of GET /agreements/:id/balance: amounts are decimal strings in tinybar.
export interface SaldoApi {
  agreementId: number;
  onchainId: number;
  unit: 'tinybar';
  // On-chain funder, the only account the contract accepts deposits from (absent on older backends)
  funder?: string;
  deposited: string;
  released: string;
  refunded: string;
  committed: string;
  free: string;
  periodAmount: string;
  scoreThreshold: number;
  mode: string;
  active: boolean;
  // Periods the agreement may open and how many it opened (escrow v3.2; absent on older backends)
  periodCount?: number;
  periodsOpened?: number;
  source: 'mirror-node';
  readAt: string;
}

export const statusHttp = (e: unknown): number | undefined =>
  (e as { response?: { status?: number } })?.response?.status;

const lista = <T,>(data: unknown): T[] => (Array.isArray(data) ? (data as T[]) : []);

// A request cancelled because the user moved on is not a failure to report.
export const cancelada = (e: unknown) => (e as { name?: string; code?: string })?.name === 'CanceledError' || (e as { code?: string })?.code === 'ERR_CANCELED';

export const cliente = {
  async acordo(id: number, signal?: AbortSignal): Promise<AcordoApi> {
    const r = await apiClient.get(`/agreements/${id}`, { signal });
    if (!r.data?.success || !r.data.data) throw new Error('agreement');
    return r.data.data as AcordoApi;
  },
  async pagamentos(id: number, signal?: AbortSignal): Promise<PagamentoApi[]> {
    const r = await apiClient.get(`/agreements/${id}/payments`, { signal });
    return lista<PagamentoApi>(r.data?.data);
  },
  async lotes(id: number, signal?: AbortSignal): Promise<LoteApi[]> {
    const r = await apiClient.get(`/oracle/batches/agreement/${id}`, { signal });
    return lista<LoteApi>(r.data?.data);
  },
  async saldo(id: number, signal?: AbortSignal): Promise<SaldoApi> {
    const r = await apiClient.get(`/agreements/${id}/balance`, { signal });
    if (!r.data?.success || !r.data.data) throw new Error('balance');
    return r.data.data as SaldoApi;
  },
};

export type SituacaoDetalhe =
  | { tipo: 'carregando' } | { tipo: 'naoEncontrado' } | { tipo: 'erro' }
  | { tipo: 'pronto'; acordo: AcordoApi; lotes: LoteApi[]; pagamentos: PagamentoApi[]; parcial: boolean };

// Each load gets its own AbortController: switching agreements cancels the previous requests, and a
// late answer for an older id can never overwrite the current one.
function useCarga() {
  const atual = useRef<AbortController | null>(null);
  useEffect(() => () => atual.current?.abort(), []);
  return () => { atual.current?.abort(); const c = new AbortController(); atual.current = c; return c.signal; };
}

// The agreement is required; periods and payments are optional extras, so their failure marks the
// view as partial instead of hiding the agreement.
export function useDetalheAcordo(id: number) {
  const [situacao, setSituacao] = useState<SituacaoDetalhe>({ tipo: 'carregando' });
  const nova = useCarga();
  // silencioso: refresh after an action keeps the screen (and the action's result) mounted while it reloads
  const carregar = useCallback(async (silencioso = false) => {
    const signal = nova();
    if (!Number.isSafeInteger(id) || id < 0) { setSituacao({ tipo: 'naoEncontrado' }); return; }
    if (!silencioso) setSituacao({ tipo: 'carregando' });
    let acordo: AcordoApi;
    try {
      acordo = await cliente.acordo(id, signal);
    } catch (e) {
      if (signal.aborted || cancelada(e)) return;
      console.error(`Loading agreement ${id} failed:`, e);
      // A failed silent refresh keeps the data on screen and says it is partial instead of hiding it
      if (silencioso) { setSituacao(s => (s.tipo === 'pronto' ? { ...s, parcial: true } : { tipo: 'erro' })); return; }
      setSituacao(statusHttp(e) === 404 ? { tipo: 'naoEncontrado' } : { tipo: 'erro' });
      return;
    }
    const [l, p] = await Promise.allSettled([cliente.lotes(id, signal), cliente.pagamentos(id, signal)]);
    if (signal.aborted) return;
    for (const r of [l, p]) if (r.status === 'rejected') console.error(`Loading agreement ${id} details failed:`, r.reason);
    setSituacao({
      tipo: 'pronto', acordo,
      lotes: l.status === 'fulfilled' ? l.value : [],
      pagamentos: p.status === 'fulfilled' ? p.value : [],
      parcial: l.status === 'rejected' || p.status === 'rejected',
    });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void carregar(); }, [carregar]);
  return { situacao, recarregar: carregar };
}

export type SituacaoSaldo =
  | { tipo: 'carregando' } | { tipo: 'pronto'; saldo: SaldoApi }
  | { tipo: 'naoVinculado' } | { tipo: 'naoEncontrado' } | { tipo: 'indisponivel' } | { tipo: 'semPermissao' } | { tipo: 'erro' };

export function situacaoDoErroSaldo(e: unknown): SituacaoSaldo {
  switch (statusHttp(e)) {
    case 409: return { tipo: 'naoVinculado' };
    case 404: {
      // The balance route answers a JSON error for a missing agreement; a backend without the route
      // answers its default 404 page instead.
      const corpo = (e as { response?: { data?: unknown } }).response?.data;
      const json = corpo !== null && typeof corpo === 'object' && (corpo as { success?: unknown }).success === false;
      return json ? { tipo: 'naoEncontrado' } : { tipo: 'indisponivel' };
    }
    case 403: return { tipo: 'semPermissao' };
    default: return { tipo: 'erro' };
  }
}

export function useSaldo(id: number, ativo: boolean) {
  const [situacao, setSituacao] = useState<SituacaoSaldo>({ tipo: 'carregando' });
  const nova = useCarga();
  const carregar = useCallback(async () => {
    const signal = nova();
    if (!ativo) return;
    setSituacao({ tipo: 'carregando' });
    try {
      const saldo = await cliente.saldo(id, signal);
      if (!signal.aborted) setSituacao({ tipo: 'pronto', saldo });
    } catch (e) {
      if (signal.aborted || cancelada(e)) return;
      console.error(`Reading the balance of agreement ${id} failed:`, e);
      setSituacao(situacaoDoErroSaldo(e));
    }
  }, [id, ativo]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void carregar(); }, [carregar]);
  return { situacao, recarregar: carregar };
}

export interface Periodo {
  chave: string;
  periodoId: number | null;
  rotulo: string;
  score: number | null;
  // null: the batch was submitted but no on-chain state is stored locally (no payment row yet)
  estado: EstadoPeriodo | null;
  lote: LoteApi;
  pagamento?: PagamentoApi;
}

export const ehEstadoPeriodo = (s: unknown): s is EstadoPeriodo => typeof s === 'string' && (ESTADOS as string[]).includes(s);

// Batch score is a 0..1 fraction; the contract and the gauge use 0..100.
export function scoreOnchain(score: unknown): number | null {
  if (typeof score !== 'number' || !Number.isFinite(score)) return null;
  return Math.min(100, Math.max(0, Math.round(score * 100)));
}

// One period per oracle batch, oldest first, joined with its payment by batch id (or period id).
export function montarPeriodos(lotes: LoteApi[], pagamentos: PagamentoApi[], idioma: 'pt' | 'en'): Periodo[] {
  return [...lotes]
    .sort((a, b) => (a.period_start ?? a.created_at).localeCompare(b.period_start ?? b.created_at))
    .map((lote) => {
      const pagamento = pagamentos.find(p => p.batch_id === lote.id)
        ?? (lote.period_id != null ? pagamentos.find(p => p.period_id === lote.period_id) : undefined);
      const inicio = lote.period_start ? new Date(lote.period_start) : null;
      const rotulo = inicio && !Number.isNaN(inicio.getTime())
        ? inicio.toLocaleDateString(idioma === 'en' ? 'en-GB' : 'pt-BR', { month: 'short', year: 'numeric', timeZone: 'UTC' })
        : `#${lote.period_id ?? lote.id}`;
      return {
        chave: String(lote.id), periodoId: lote.period_id ?? null, rotulo,
        score: scoreOnchain(lote.score),
        estado: ehEstadoPeriodo(pagamento?.onchain_state) ? pagamento!.onchain_state as EstadoPeriodo
          : lote.validation_status === 'submitted' ? null : 'None',
        lote, pagamento,
      };
    });
}
