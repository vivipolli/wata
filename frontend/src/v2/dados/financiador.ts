/* Funder data for the v2 screens: the agreements whose funder is this account, each with its on-chain
 * balance, its recorded deposits and its releases. Read only. The local funder copy (checked against
 * the chain when the agreement was linked) picks the candidates; the balance read from the contract
 * has the last word, because the admin can still change the funder before the first deposit. */
import { useCallback, useEffect, useRef, useState } from 'react';
import apiClient from '../../services/api';
import { normalizarAcordos, type AcordoApi } from './acordos';
import { cancelada, cliente, situacaoDoErroSaldo, type PagamentoApi, type SaldoApi, type SituacaoSaldo } from './detalhe';

// Row of GET /payments/investments/:agreementId (backend/prisma investments model).
export interface DepositoApi {
  id: number;
  agreement_id: number;
  investor_address: string;
  amount: string;
  transaction_id?: string | null;
  transaction_hash?: string | null;
  status?: string | null;
  created_at: string;
}

export interface AcordoFinanciador extends AcordoApi { investor_address?: string | null }

export interface LinhaFinanciador {
  acordo: AcordoFinanciador;
  saldo: SituacaoSaldo;
  // null when the list could not be read (shown as unavailable, never as "no deposits")
  depositos: DepositoApi[] | null;
  liberacoes: PagamentoApi[] | null;
}

const igual = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// Candidates: linked agreements whose stored funder is this account.
export function acordosDaConta(acordos: AcordoFinanciador[], conta: string): AcordoFinanciador[] {
  return acordos.filter(a => a.blockchain_id != null && igual(a.investor_address, conta));
}

// The contract confirms the funder; a balance naming another account removes the agreement.
export const funderConfere = (l: LinhaFinanciador, conta: string) =>
  l.saldo.tipo !== 'pronto' || igual(l.saldo.saldo.funder, conta);

// Agreements this account can deposit into now: active locally and on-chain, funder confirmed.
export function elegiveis(linhas: LinhaFinanciador[], conta: string): LinhaFinanciador[] {
  return linhas.filter(l => l.acordo.is_active && l.saldo.tipo === 'pronto' && l.saldo.saldo.active && igual(l.saldo.saldo.funder, conta));
}

export type Totais = { deposited: bigint; released: bigint; refunded: bigint; committed: bigint; free: bigint };
const CAMPOS = ['deposited', 'released', 'refunded', 'committed', 'free'] as const;

// Sum of the balances that were read, with how many of the agreements they cover.
export function somarSaldos(linhas: LinhaFinanciador[], conta: string): { totais: Totais; lidos: number; total: number } {
  const totais: Totais = { deposited: 0n, released: 0n, refunded: 0n, committed: 0n, free: 0n };
  const proprios = linhas.filter(l => funderConfere(l, conta));
  let lidos = 0;
  for (const l of proprios) {
    if (l.saldo.tipo !== 'pronto') continue;
    const s: SaldoApi = l.saldo.saldo;
    if (!CAMPOS.every(c => typeof s[c] === 'string' && /^-?\d+$/.test(s[c]))) continue;
    for (const c of CAMPOS) totais[c] += BigInt(s[c]);
    lidos++;
  }
  return { totais, lidos, total: proprios.length };
}

export interface Evento {
  chave: string;
  tipo: 'deposito' | 'liberacao';
  acordo: AcordoFinanciador;
  data: string;
  tinybar: string;
  tx: string | null;
}

// Released payments: the backend writes completed, or deferred when the contract holds the payout.
const LIBERADO = new Set(['completed', 'deferred']);

// Deposits and releases, newest first. Only recorded deposits count; pending rows are left out.
export function montarHistorico(linhas: LinhaFinanciador[], conta: string): Evento[] {
  const ev: Evento[] = [];
  for (const l of linhas) {
    if (!funderConfere(l, conta)) continue;
    for (const d of l.depositos ?? []) {
      if (d.status !== 'confirmed') continue;
      ev.push({ chave: `d${d.id}`, tipo: 'deposito', acordo: l.acordo, data: d.created_at, tinybar: d.amount, tx: d.transaction_hash ?? d.transaction_id ?? null });
    }
    for (const p of l.liberacoes ?? []) {
      if (!LIBERADO.has(p.status)) continue;
      ev.push({ chave: `l${p.id}`, tipo: 'liberacao', acordo: l.acordo, data: p.processed_at ?? p.created_at, tinybar: p.amount, tx: p.transaction_hash ?? p.transaction_id ?? null });
    }
  }
  return ev.sort((a, b) => b.data.localeCompare(a.data));
}

const lista = <T,>(data: unknown): T[] | null => (Array.isArray(data) ? (data as T[]) : null);

export const clienteFinanciador = {
  async acordos(signal: AbortSignal): Promise<AcordoFinanciador[]> {
    const r = await apiClient.get('/agreements', { signal });
    if (!r.data?.success) throw new Error('agreements');
    return normalizarAcordos(r.data.data) as AcordoFinanciador[];
  },
  async depositos(id: number, signal: AbortSignal): Promise<DepositoApi[] | null> {
    const r = await apiClient.get(`/payments/investments/${id}`, { signal });
    return r.data?.success ? lista<DepositoApi>(r.data.data) : null;
  },
};

export type SituacaoPainel =
  | { tipo: 'carregando' } | { tipo: 'semConta' } | { tipo: 'erro' }
  | { tipo: 'pronto'; linhas: LinhaFinanciador[] };

export function usePainelFinanciador(conta: string | undefined) {
  const [situacao, setSituacao] = useState<SituacaoPainel>({ tipo: 'carregando' });
  const atual = useRef<AbortController | null>(null);
  useEffect(() => () => atual.current?.abort(), []);
  const carregar = useCallback(async () => {
    atual.current?.abort(); const c = new AbortController(); atual.current = c; const { signal } = c;
    if (!conta) { setSituacao({ tipo: 'semConta' }); return; }
    setSituacao({ tipo: 'carregando' });
    let candidatos: AcordoFinanciador[];
    try {
      candidatos = acordosDaConta(await clienteFinanciador.acordos(signal), conta);
    } catch (e) {
      if (signal.aborted || cancelada(e)) return;
      console.error('Loading the funder agreements failed:', e);
      setSituacao({ tipo: 'erro' }); return;
    }
    const linhas = await Promise.all(candidatos.map(async (acordo): Promise<LinhaFinanciador> => {
      const [s, d, p] = await Promise.allSettled([cliente.saldo(acordo.id, signal), clienteFinanciador.depositos(acordo.id, signal), cliente.pagamentos(acordo.id, signal)]);
      for (const r of [s, d, p]) if (r.status === 'rejected' && !cancelada(r.reason)) console.error(`Loading funder data of agreement ${acordo.id} failed:`, r.reason);
      return {
        acordo,
        saldo: s.status === 'fulfilled' ? { tipo: 'pronto', saldo: s.value } : situacaoDoErroSaldo(s.reason),
        depositos: d.status === 'fulfilled' ? d.value : null,
        liberacoes: p.status === 'fulfilled' ? p.value : null,
      };
    }));
    if (!signal.aborted) setSituacao({ tipo: 'pronto', linhas });
  }, [conta]);
  useEffect(() => { void carregar(); }, [carregar]);
  return { situacao, recarregar: carregar };
}
