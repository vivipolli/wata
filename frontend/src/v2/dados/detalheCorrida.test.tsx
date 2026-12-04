import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { CanceledError } from 'axios';
import type { AcordoApi } from './acordos';

// A controllable fake API: each call returns a promise the test resolves by hand, and honours the abort signal.
type Pendente = { url: string; signal?: AbortSignal; resolver: (v: unknown) => void; rejeitar: (e: unknown) => void };
const pendentes: Pendente[] = [];
// When true, the fake ignores aborts: a response already on its way still arrives.
let ignorarAbort = false;
vi.mock('../../services/api', () => ({
  default: {
    get: (url: string, cfg?: { signal?: AbortSignal }) => new Promise((resolver, rejeitar) => {
      if (!ignorarAbort) cfg?.signal?.addEventListener('abort', () => rejeitar(new CanceledError()));
      pendentes.push({ url, signal: cfg?.signal, resolver, rejeitar });
    }),
  },
}));

const { useDetalheAcordo, useSaldo } = await import('./detalhe');

const acordo = (id: number): AcordoApi => ({ id, agreement_hash: 'h', producer_name: `Produtor ${id}`, producer_address: '0x1', base_value: 0, hectares: 1, created_at: '2026-10-25T00:00:00Z', is_active: true });
const responder = (url: string, data: unknown) => {
  const p = pendentes.find(x => x.url === url && !x.signal?.aborted);
  if (!p) throw new Error(`no pending request for ${url}`);
  p.resolver({ data: { success: true, data } });
};

describe('agreement detail requests', () => {
  beforeEach(() => { pendentes.length = 0; ignorarAbort = false; vi.restoreAllMocks(); });

  it('never shows the previous agreement after a fast switch', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result, rerender } = renderHook(({ id }) => useDetalheAcordo(id), { initialProps: { id: 1 } });
    rerender({ id: 2 });
    expect(pendentes.find(p => p.url === '/agreements/1')!.signal!.aborted).toBe(true);
    await act(async () => { responder('/agreements/2', acordo(2)); });
    await act(async () => { responder('/oracle/batches/agreement/2', []); responder('/agreements/2/payments', []); });
    await waitFor(() => expect(result.current.situacao.tipo).toBe('pronto'));
    expect(result.current.situacao.tipo === 'pronto' && result.current.situacao.acordo.id).toBe(2);
    // The cancelled request is not reported as an error.
    expect(erro).not.toHaveBeenCalled();
  });

  it('ignores a late balance answer for the previous agreement', async () => {
    ignorarAbort = true;
    const { result, rerender } = renderHook(({ id }) => useSaldo(id, true), { initialProps: { id: 1 } });
    const primeira = pendentes.find(p => p.url === '/agreements/1/balance')!;
    rerender({ id: 2 });
    // Even if the old request somehow answers, the state stays on agreement 2.
    await act(async () => { primeira.resolver({ data: { success: true, data: { agreementId: 1 } } }); });
    expect(result.current.situacao.tipo).toBe('carregando');
    await act(async () => { pendentes.find(p => p.url === '/agreements/2/balance')!.resolver({ data: { success: true, data: { agreementId: 2 } } }); });
    await waitFor(() => expect(result.current.situacao.tipo).toBe('pronto'));
    expect(result.current.situacao.tipo === 'pronto' && result.current.situacao.saldo.agreementId).toBe(2);
  });

  it('logs the real cause when a request fails', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useSaldo(5, true));
    const causa = Object.assign(new Error('boom'), { response: { status: 502 } });
    await act(async () => { pendentes.find(p => p.url === '/agreements/5/balance')!.rejeitar(causa); });
    await waitFor(() => expect(result.current.situacao.tipo).toBe('erro'));
    expect(erro).toHaveBeenCalledWith(expect.stringContaining('agreement 5'), causa);
  });
});
