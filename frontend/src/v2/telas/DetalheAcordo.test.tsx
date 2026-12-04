import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Mock at the HTTP boundary: each backend route answers through its own spy.
const cliente = { acordo: vi.fn(), pagamentos: vi.fn(), lotes: vi.fn(), saldo: vi.fn(), documento: vi.fn() };
const ok = (data: unknown) => ({ data: { success: true, data } });
const get = vi.fn(async (url: string) => {
  let m: RegExpMatchArray | null;
  if ((m = url.match(/^\/agreements\/(\d+)\/balance$/))) return ok(await cliente.saldo(Number(m[1])));
  if ((m = url.match(/^\/agreements\/(\d+)\/payments$/))) return ok(await cliente.pagamentos(Number(m[1])));
  if ((m = url.match(/^\/oracle\/batches\/agreement\/(\d+)$/))) return ok(await cliente.lotes(Number(m[1])));
  if ((m = url.match(/^\/agreements\/(\d+)$/))) return ok(await cliente.acordo(Number(m[1])));
  if ((m = url.match(/^\/oracle\/batch\/(\d+)\/audit-document$/))) return ok(await cliente.documento(Number(m[1])));
  throw new Error('unexpected url ' + url);
});
vi.mock('../../services/api', () => ({ default: { get } }));
const auth = { user: { role: 'INVESTOR' } as Record<string, unknown> };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { DetalheAcordo } = await import('./DetalheAcordo');

const ACORDO = { id: 1, agreement_hash: 'h', producer_name: 'Produtor de exemplo A', producer_address: '0xabc', base_value: 0, hectares: 12,
  created_at: '2026-10-25T12:00:00Z', is_active: true, blockchain_id: 0, station_code: '00RJ24MC0010', governance_mode: 'HYBRID', score_threshold: 70 };
const SALDO = { agreementId: 1, onchainId: 0, unit: 'tinybar', deposited: '600000000', released: '200000000', refunded: '0', committed: '0', free: '400000000',
  periodAmount: '200000000', scoreThreshold: 70, mode: 'HYBRID', active: true, source: 'mirror-node', readAt: '2026-10-31T22:00:00Z', periodCount: 12, periodsOpened: 3 };
const erro = (status: number) => Object.assign(new Error(String(status)), { response: { status } });

function montar(id = '1') {
  return render(<MemoryRouter initialEntries={[`/v2/acordos/${id}`]}><Routes><Route path="/v2/acordos/:id" element={<DetalheAcordo />} /></Routes></MemoryRouter>);
}

describe('DetalheAcordo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cliente.acordo.mockResolvedValue(ACORDO);
    cliente.lotes.mockResolvedValue([]);
    cliente.pagamentos.mockResolvedValue([]);
    cliente.saldo.mockResolvedValue(SALDO);
  });

  it('says how many of the allowed periods the agreement has opened, and stays silent on an older backend', async () => {
    const { unmount } = montar();
    expect(await screen.findByText('Períodos abertos: 3 de 12')).toBeInTheDocument();
    unmount();
    const { periodCount: _c, periodsOpened: _o, ...antigo } = SALDO;
    cliente.saldo.mockResolvedValue(antigo);
    montar();
    await screen.findByText('Depositado');
    expect(screen.queryByText(/Períodos abertos/)).toBeNull();
  });

  it('shows the on-chain balance converted from tinybar, with its source', async () => {
    montar();
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Acordo #0');
    const saldos = await screen.findByText('Depositado');
    const lista = saldos.closest('dl')!;
    expect(within(lista).getByText('Saldo livre').nextSibling).toHaveTextContent('4 HBAR');
    expect(within(lista).getByText('Depositado').nextSibling).toHaveTextContent('6 HBAR');
    expect(within(lista).getByText('Valor por período').nextSibling).toHaveTextContent('2 HBAR');
    expect(screen.getByText(/Lido do contrato na Hedera testnet/)).toBeInTheDocument();
    expect(cliente.saldo).toHaveBeenCalledWith(1);
  });

  it('does not call the balance route for an agreement without an on-chain link', async () => {
    cliente.acordo.mockResolvedValue({ ...ACORDO, blockchain_id: null });
    montar();
    expect(await screen.findByText('Ainda sem vínculo on-chain')).toBeInTheDocument();
    expect(cliente.saldo).not.toHaveBeenCalled();
  });

  it('explains a 409 from the balance route as not linked yet', async () => {
    cliente.saldo.mockRejectedValue(erro(409));
    montar();
    expect(await screen.findByText('Ainda sem vínculo on-chain')).toBeInTheDocument();
  });

  it('tells an older backend apart (404 on the balance route)', async () => {
    cliente.saldo.mockRejectedValue(erro(404));
    montar();
    expect(await screen.findByText('Leitura de saldo ainda não disponível')).toBeInTheDocument();
  });

  it('says the agreement was not found when the balance route answers its JSON 404', async () => {
    cliente.saldo.mockRejectedValue(Object.assign(new Error('404'), { response: { status: 404, data: { success: false, error: 'Agreement not found' } } }));
    montar();
    expect(await screen.findByText('Acordo não encontrado no servidor')).toBeInTheDocument();
    expect(screen.queryByText('Leitura de saldo ainda não disponível')).toBeNull();
  });

  it('shows a producer reading another agreement that the balance is not theirs (403)', async () => {
    cliente.saldo.mockRejectedValue(erro(403));
    montar();
    expect(await screen.findByText('Saldo de outra conta')).toBeInTheDocument();
  });

  it('offers a retry when the mirror read fails (502) and reads again', async () => {
    cliente.saldo.mockRejectedValueOnce(erro(502)).mockResolvedValueOnce(SALDO);
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText('Depositado')).toBeInTheDocument();
    expect(cliente.saldo).toHaveBeenCalledTimes(2);
  });

  it('shows not found for an unknown agreement and for a malformed id', async () => {
    cliente.acordo.mockRejectedValue(erro(404));
    montar();
    expect(await screen.findByText('Acordo não encontrado')).toBeInTheDocument();
    montar('abc');
    expect((await screen.findAllByText('Acordo não encontrado')).length).toBe(2);
    expect(cliente.acordo).toHaveBeenCalledTimes(1);
  });

  it('lists scored periods and payments from the backend, without inventing states', async () => {
    cliente.lotes.mockResolvedValue([{ id: 3, agreement_id: 1, audit_hash: 'cd'.repeat(32), score: 0.82, validation_status: 'submitted', created_at: '2026-10-25T00:00:00Z', period_id: 3, period_start: '2024-01-01T00:00:00Z', transaction_hash: '0x' + 'ef'.repeat(32) }]);
    cliente.pagamentos.mockResolvedValue([{ id: 7, agreement_id: 1, batch_id: 3, amount: '200000000', status: 'completed', created_at: '2026-10-26T00:00:00Z', onchain_state: 'Released', transaction_hash: '0x' + '12'.repeat(32) }]);
    montar();
    expect(await screen.findByRole('heading', { name: 'Pagamentos' })).toBeInTheDocument();
    expect(screen.getAllByText('82').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Liberado').length).toBeGreaterThan(1);
  });

  it('labels Released as released and Rejected as rejected by the manager, by name', async () => {
    cliente.pagamentos.mockResolvedValue([
      { id: 7, agreement_id: 1, amount: '200000000', status: 'completed', created_at: '2026-10-26T00:00:00Z', onchain_state: 'Released' },
      { id: 8, agreement_id: 1, amount: '200000000', status: 'failed', created_at: '2026-10-27T00:00:00Z', onchain_state: 'Rejected' },
    ]);
    montar();
    const tabela = (await screen.findByRole('heading', { name: 'Pagamentos' })).closest('section')!;
    expect(within(tabela).getByText('Liberado')).toBeInTheDocument();
    expect(within(tabela).getByText('Rejeitado pelo gestor')).toBeInTheDocument();
  });

  it('translates known payment statuses and shows unknown ones as they are', async () => {
    cliente.pagamentos.mockResolvedValue([
      { id: 7, agreement_id: 1, amount: '200000000', status: 'completed', created_at: '2026-10-26T00:00:00Z', onchain_state: 'Released' },
      { id: 8, agreement_id: 1, amount: '0', status: 'odd_status', created_at: '2026-10-27T00:00:00Z', onchain_state: 'NotAState' },
      { id: 9, agreement_id: 1, amount: '200000000', status: 'deferred', created_at: '2026-10-28T00:00:00Z', onchain_state: 'Released' },
    ]);
    montar();
    const tabela = (await screen.findByRole('heading', { name: 'Pagamentos' })).closest('section')!;
    expect(within(tabela).getByText('Concluído')).toBeInTheDocument();
    expect(within(tabela).queryByText('completed')).toBeNull();
    expect(within(tabela).getByText('odd_status')).toBeInTheDocument();
    expect(within(tabela).getByText('Aguardando saque do produtor')).toBeInTheDocument();
    expect(within(tabela).queryByText('deferred')).toBeNull();
    expect(within(tabela).getByText('Estado on-chain não registrado')).toBeInTheDocument();
    expect(within(tabela).getByText('Pagamento')).toBeInTheDocument();
    expect(within(tabela).getByText('Estado on-chain')).toBeInTheDocument();
  });

  it('keeps the agreement visible and warns when periods or payments fail', async () => {
    cliente.lotes.mockRejectedValue(erro(500));
    montar();
    expect(await screen.findByText(/Parte dos dados/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Acordo #0');
  });

  // Every full-page state carries the page title as its h1 (one h1 per screen)
  it('titles the not-found page with an h1', async () => {
    cliente.acordo.mockRejectedValueOnce(erro(404));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(/não encontrado/i);
  });

  it('offers the operation screen to a manager only', async () => {
    cliente.acordo.mockResolvedValue(ACORDO); cliente.lotes.mockResolvedValue([]); cliente.pagamentos.mockResolvedValue([]); cliente.saldo.mockResolvedValue(SALDO);
    const { unmount } = montar();
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Operar este acordo' })).toBeNull();
    unmount();
    auth.user = { role: 'MANAGER' };
    montar();
    expect(await screen.findByRole('link', { name: 'Operar este acordo' })).toHaveAttribute('href', '/v2/operar/1');
    auth.user = { role: 'INVESTOR' };
  });

  // The audit hash is recomputed in the browser from the stored document, never taken from the server's word
  it('checks the audit document of the selected period against its recorded fingerprint', async () => {
    const doc = '{"type":"wata-score-period","agreementId":1}';
    const hash = 'b1c0d1c2f4f4bbba1f7f2e5e8d4b0b6a7f0e0d2b8d5c1a2b3c4d5e6f708192a3';
    cliente.acordo.mockResolvedValue(ACORDO); cliente.saldo.mockResolvedValue(SALDO); cliente.pagamentos.mockResolvedValue([]);
    cliente.lotes.mockResolvedValue([{ id: 7, agreement_id: 1, audit_hash: hash, score: 0.8, validation_status: 'submitted', created_at: '2026-10-25T12:00:00Z', period_id: 7 }]);
    const { sha256Hex } = await import('../dados/gestor');
    const certo = await sha256Hex(doc);
    cliente.documento.mockResolvedValueOnce({ batchId: 7, auditHash: certo, document: doc });
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Conferir o documento de auditoria' }));
    expect(await screen.findByText(/confere com a registrada para o lote/)).toBeInTheDocument();
    expect(screen.queryByText(/NÃO confere/)).toBeNull();
    cleanup();
    cliente.documento.mockResolvedValueOnce({ batchId: 7, auditHash: hash, document: doc });
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Conferir o documento de auditoria' }));
    expect(await screen.findByText(/NÃO confere/)).toBeInTheDocument();
  });
});
