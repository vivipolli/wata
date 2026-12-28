import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const ok = (data: unknown, status = 200) => ({ status, data: { success: true, data } });
let falharHistorico = false;
const get = vi.fn(async (url: string) => {
  if (url === '/payments/stats') return ok({ pendingPayments: 1, totalPendingAmount: '250000000' });
  if (url.startsWith('/payments/history')) { if (falharHistorico) throw Object.assign(new Error('502'), { response: { status: 502 } }); return ok({ payments: [
    { id: 31, agreement_id: 5, amount: '250000000', status: 'failed', created_at: '2026-11-01T00:00:00Z', period_id: 2 },
    { id: 32, agreement_id: 5, amount: '250000000', status: 'deferred', created_at: '2026-11-02T00:00:00Z', period_id: 3, transaction_hash: '0x' + 'aa'.repeat(32) },
  ] }); }
  if (url === '/oracle/stats') return ok({ pendingBatches: 0, recentSubmissions: 2, lastActivity: '2026-11-02T10:00:00Z' });
  if (url.startsWith('/oracle/logs')) return ok([{ id: 1, batch_id: 4, action: 'score_period_submitted', timestamp: '2026-11-02T10:00:00Z', transaction_hash: null }]);
  throw new Error('unexpected url ' + url);
});
const post = vi.fn();
vi.mock('../../services/api', () => ({ default: { get: (u: string) => get(u), post: (...a: unknown[]) => post(...a) } }));
const auth = { user: { role: 'MANAGER' } as Record<string, unknown> };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
const { Pagamentos } = await import('./Pagamentos');
const { usePrefs } = await import('../ds');
const montar = () => render(<MemoryRouter><Pagamentos /></MemoryRouter>);

describe('Pagamentos', () => {
  beforeEach(() => { vi.clearAllMocks(); usePrefs.getState().setIdioma('pt'); auth.user = { role: 'MANAGER' }; falharHistorico = false; });

  it('shows totals, history and oracle activity, with manager actions', async () => {
    montar();
    expect(await screen.findAllByRole('link', { name: '#5' })).toHaveLength(2);
    expect(await screen.findByText('2,5', { selector: 'dd *' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Emitir certificado' })).toHaveAttribute('href', '/v2/emitir/32');
    expect(screen.getByRole('button', { name: 'Reprocessar' })).toBeInTheDocument();
    expect(await screen.findByText('score_period_submitted')).toBeInTheDocument();
    post.mockResolvedValueOnce(ok([]));
    fireEvent.click(screen.getByRole('button', { name: 'Conciliar agora' }));
    expect(await screen.findByText('Nenhum pagamento aguardando conciliação.')).toBeInTheDocument();
  });

  it('retries a failed payment only from the confirmation', async () => {
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Reprocessar' }));
    const dialogo = await screen.findByRole('dialog');
    expect(post).not.toHaveBeenCalled();
    post.mockRejectedValueOnce(Object.assign(new Error('409'), { response: { status: 409, data: { success: false, error: 'x', data: { code: 'NOT_RETRYABLE', status: 'completed' } } } }));
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Liberar e pagar a taxa' }));
    expect(await screen.findByText('Só um pagamento pendente ou com falha pode ser reprocessado.')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/payments/process/31', {});
  });

  it('gives a funder the lists without any action', async () => {
    auth.user = { role: 'INVESTOR' };
    montar();
    // Both lists on screen first: an action missing only because its row has not loaded would prove nothing
    expect(await screen.findAllByRole('link', { name: '#5' })).toHaveLength(2);
    expect(await screen.findByText('score_period_submitted')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Conciliar agora' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reprocessar' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Emitir certificado' })).toBeNull();
  });

  it('keeps the other blocks when one read fails', async () => {
    falharHistorico = true;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();
    expect(await screen.findByText('Não deu para ler o histórico')).toBeInTheDocument();
    expect(await screen.findByText('score_period_submitted')).toBeInTheDocument();
  });
});
