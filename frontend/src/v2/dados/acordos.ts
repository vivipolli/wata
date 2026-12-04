/* Agreements for the v2 screens, read from the backend. Read only: nothing here writes.
 * Producers are blocked from GET /agreements, so they read their own list by address. */
import { useCallback, useEffect, useState } from 'react';
import apiClient from '../../services/api';
import type { Agreement } from '../../types';

// Fields the backend returns beyond the shared Agreement type (escrow v3 columns).
export interface AcordoApi extends Agreement {
  station_code?: string | null;
  governance_mode?: string;
  score_threshold?: number | null;
  period_amount?: string | null;
}

// The list route returns either an array or { agreements: [...] }; accept both, nothing else.
export function normalizarAcordos(data: unknown): AcordoApi[] {
  if (Array.isArray(data)) return data as AcordoApi[];
  if (data && typeof data === 'object' && Array.isArray((data as { agreements?: unknown }).agreements)) {
    return (data as { agreements: AcordoApi[] }).agreements;
  }
  return [];
}

export type Situacao = { tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'semEndereco' } | { tipo: 'pronto'; acordos: AcordoApi[] };

export function useAcordos(papel: string | undefined, endereco: string | undefined) {
  const [situacao, setSituacao] = useState<Situacao>({ tipo: 'carregando' });
  const carregar = useCallback(async () => {
    if (papel === 'PRODUCER' && !endereco) { setSituacao({ tipo: 'semEndereco' }); return; }
    setSituacao({ tipo: 'carregando' });
    try {
      const url = papel === 'PRODUCER' ? `/agreements/producer/${encodeURIComponent(endereco!)}` : '/agreements';
      const r = (await apiClient.get<{ success: boolean; data?: unknown }>(url)).data;
      setSituacao(r.success ? { tipo: 'pronto', acordos: normalizarAcordos(r.data) } : { tipo: 'erro' });
    } catch (err) {
      console.error('Loading agreements failed:', err);
      setSituacao({ tipo: 'erro' });
    }
  }, [papel, endereco]);
  useEffect(() => { void carregar(); }, [carregar]);
  return { situacao, recarregar: carregar };
}
