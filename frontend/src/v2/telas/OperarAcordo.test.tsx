import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const ok = (data: unknown, status = 200) => ({ status, data: { success: true, data } });
const falha = (status: number, data: Record<string, unknown>) => Object.assign(new Error(String(status)), { response: { status, data: { success: false, error: 'x', data } } });
let acordo: Record<string, unknown>;
let pagamentos: unknown[];
const get = vi.fn(async (url: string) => {
  if (url === '/agreements/5') return ok(acordo);
  if (url === '/agreements/5/payments') return ok(pagamentos);
  if (url === '/oracle/batches/agreement/5') return ok([]);
  throw new Error('unexpected url ' + url);
});
const post = vi.fn();
vi.mock('../../services/api', () => ({ default: { get: (u: string) => get(u), post: (...a: unknown[]) => post(...a) } }));
const { OperarAcordo } = await import('./OperarAcordo');
const { usePrefs } = await import('../ds');

const P = '0x' + '11'.repeat(20), F = '0x' + '22'.repeat(20);
const BASE = { id: 5, agreement_hash: 'h', producer_name: 'Sítio A', producer_address: P, investor_address: F, base_value: 1, hectares: 3, created_at: '2026-11-01T00:00:00Z',
  is_active: true, station_code: 'MC0010', governance_mode: 'HYBRID', score_threshold: 70, period_amount: '250000000' };
const RELATORIO = { status: 'scored', score: 0.81, onchainScore: 81, coverage: 1, ruleVersion: 1, conamaClass: 2, ignoredMeasurements: 0,
  parameters: [{ id: 'pH', weight: 0.11, status: 'evaluated', compliance: 1, compliant: 4, nonCompliant: 0, excluded: {}, articles: '' }] };
const montar = () => render(<MemoryRouter initialEntries={['/v2/operar/5']}><Routes><Route path="/v2/operar/:id" element={<OperarAcordo />} /></Routes></MemoryRouter>);

describe('OperarAcordo', () => {
  beforeEach(() => {
    vi.clearAllMocks(); usePrefs.getState().setIdioma('pt');
    acordo = { ...BASE, blockchain_id: 3 }; pagamentos = [];
  });

  it('links an unlinked agreement with the on-chain id and reloads it linked', async () => {
    acordo = { ...BASE, blockchain_id: null };
    post.mockImplementationOnce(async () => { acordo = { ...BASE, blockchain_id: 7 }; return ok({ id: 5, blockchainId: 7, transactionId: null }); });
    montar();
    fireEvent.change(await screen.findByLabelText('Número do acordo no contrato'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conferir e vincular' }));
    expect(await screen.findByText('Vinculado ao acordo 7 do contrato')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/agreements/5/link-onchain', { onchainAgreementId: 7 });
  });

  it('names the period count among the terms that differ on-chain', async () => {
    acordo = { ...BASE, blockchain_id: null };
    post.mockRejectedValueOnce(falha(409, { code: 'TERMS_MISMATCH', mismatches: ['periodCount'] }));
    montar();
    fireEvent.change(await screen.findByLabelText('Número do acordo no contrato'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conferir e vincular' }));
    expect(await screen.findByText('Diferem no contrato: Períodos permitidos')).toBeInTheDocument();
  });

  it('names the terms that differ on-chain when the link is refused', async () => {
    acordo = { ...BASE, blockchain_id: null };
    post.mockRejectedValueOnce(falha(409, { code: 'TERMS_MISMATCH', mismatches: ['funder', 'periodAmount'] }));
    montar();
    fireEvent.change(await screen.findByLabelText('Número do acordo no contrato'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conferir e vincular' }));
    expect(await screen.findByText(/não batem com os daqui/)).toBeInTheDocument();
    expect(screen.getByText('Diferem no contrato: Financiador, Valor por período')).toBeInTheDocument();
  });

  it('previews the score for free, and submits only from the confirmation that states the cost', async () => {
    post.mockResolvedValueOnce(ok({ status: 'preview', measurements: 28, report: RELATORIO }));
    montar();
    fireEvent.change(await screen.findByLabelText('De'), { target: { value: '2024-01-01' } });
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2024-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Calcular prévia' }));
    expect(await screen.findByText('Prévia (nada foi enviado)')).toBeInTheDocument();
    expect(post).toHaveBeenLastCalledWith('/oracle/score-period/preview', { agreementId: 5, from: '2024-01-01T00:00:00Z', to: '2024-12-31T23:59:59Z' });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar ao contrato' }));
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByText('Custo estimado: cerca de 0,21 HBAR (de 0,2 a 0,3).')).toBeInTheDocument();
    expect(within(dialogo).getByText(/conta operadora do servidor/)).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
    post.mockResolvedValueOnce(ok({ status: 'submitted', batchId: 4, periodId: 4, auditHash: 'ab'.repeat(32), onchainScore: 81, onchainState: 'PendingApproval', transactionId: '0.0.9@1.2', transactionHash: null, report: RELATORIO }, 201));
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Enviar e pagar a taxa' }));
    expect(await screen.findByText('Período 4 enviado ao contrato com score 81')).toBeInTheDocument();
    expect(post).toHaveBeenLastCalledWith('/oracle/score-period', { agreementId: 5, from: '2024-01-01T00:00:00Z', to: '2024-12-31T23:59:59Z' });
  });

  describe('score of a reopened period', () => {
    const montarReaberto = (busca = '?reabrir=4&de=2024-01-01&ate=2024-12-31') =>
      render(<MemoryRouter initialEntries={[`/v2/operar/5${busca}`]}><Routes><Route path="/v2/operar/:id" element={<OperarAcordo />} /></Routes></MemoryRouter>);

    it('says which period is being scored again, fills the dates of that period and sends its id with the submission only', async () => {
      post.mockResolvedValueOnce(ok({ status: 'preview', measurements: 30, report: RELATORIO }));
      montarReaberto();
      expect(await screen.findByText('Novo score do período 4, reaberto pelo gestor. As datas são as do período e não mudam.')).toBeInTheDocument();
      expect(screen.getByLabelText('De')).toHaveValue('2024-01-01');
      expect(screen.getByLabelText('Até')).toHaveValue('2024-12-31');
      fireEvent.click(screen.getByRole('button', { name: 'Calcular prévia' }));
      await screen.findByText('Prévia (nada foi enviado)');
      expect(post).toHaveBeenLastCalledWith('/oracle/score-period/preview', { agreementId: 5, from: '2024-01-01T00:00:00Z', to: '2024-12-31T23:59:59Z' });
      fireEvent.click(screen.getByRole('button', { name: 'Enviar ao contrato' }));
      const dialogo = await screen.findByRole('dialog');
      post.mockResolvedValueOnce(ok({ status: 'submitted', batchId: 8, periodId: 4, auditHash: 'ab'.repeat(32), onchainScore: 81, onchainState: 'PendingApproval', transactionId: '0.0.9@1.2', transactionHash: null, report: RELATORIO }, 201));
      fireEvent.click(within(dialogo).getByRole('button', { name: 'Enviar e pagar a taxa' }));
      expect(await screen.findByText('Período 4 enviado ao contrato com score 81')).toBeInTheDocument();
      expect(post).toHaveBeenLastCalledWith('/oracle/score-period', { agreementId: 5, from: '2024-01-01T00:00:00Z', to: '2024-12-31T23:59:59Z', reopenPeriodId: 4 });
    });

    it('locks the dates of the reopened period so the new score cannot be sent over other dates', async () => {
      montarReaberto();
      expect(await screen.findByLabelText('De')).toBeDisabled();
      expect(screen.getByLabelText('Até')).toBeDisabled();
    });

    it('lets the manager type the dates when the link has none, and still sends the period id', async () => {
      post.mockResolvedValueOnce(ok({ status: 'preview', measurements: 30, report: RELATORIO }));
      montarReaberto('?reabrir=4');
      fireEvent.change(await screen.findByLabelText('De'), { target: { value: '2024-01-01' } });
      fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2024-12-31' } });
      fireEvent.click(screen.getByRole('button', { name: 'Calcular prévia' }));
      await screen.findByText('Prévia (nada foi enviado)');
      fireEvent.click(screen.getByRole('button', { name: 'Enviar ao contrato' }));
      const dialogo = await screen.findByRole('dialog');
      post.mockResolvedValueOnce(ok({ status: 'submitted', batchId: 8, periodId: 4, auditHash: 'ab'.repeat(32), onchainScore: 81, onchainState: 'Approved', transactionId: '0.0.9@1.2', transactionHash: null, report: RELATORIO }, 201));
      fireEvent.click(within(dialogo).getByRole('button', { name: 'Enviar e pagar a taxa' }));
      await screen.findByText('Período 4 enviado ao contrato com score 81');
      expect(post).toHaveBeenLastCalledWith('/oracle/score-period', expect.objectContaining({ reopenPeriodId: 4 }));
    });

    it.each([
      ['NOT_REOPENED', 'Este período não está reaberto no contrato.'],
      ['PERIOD_MISMATCH', 'As datas não são as do período reaberto.'],
      ['NO_CHANGE', 'As medições não mudaram: o novo score teria o mesmo hash de auditoria do anterior. Importe ou corrija medições antes.']
    ])('explains %s', async (code, texto) => {
      post.mockResolvedValueOnce(ok({ status: 'preview', measurements: 30, report: RELATORIO }));
      montarReaberto();
      fireEvent.click(await screen.findByRole('button', { name: 'Calcular prévia' }));
      await screen.findByText('Prévia (nada foi enviado)');
      fireEvent.click(screen.getByRole('button', { name: 'Enviar ao contrato' }));
      const dialogo = await screen.findByRole('dialog');
      post.mockRejectedValueOnce(falha(409, { code }));
      fireEvent.click(within(dialogo).getByRole('button', { name: 'Enviar e pagar a taxa' }));
      expect(await screen.findByText(texto)).toBeInTheDocument();
    });

    it('ignores a reopen parameter that is not a whole number', async () => {
      montarReaberto('?reabrir=abc&de=x');
      expect(await screen.findByLabelText('De')).not.toBeDisabled();
      expect(screen.queryByText(/reaberto pelo gestor/)).toBeNull();
    });
  });

  it('offers nothing to send when the preview has no score', async () => {
    post.mockResolvedValueOnce(ok({ status: 'preview', measurements: 3, report: { ...RELATORIO, status: 'insufficient_coverage', score: null, onchainScore: null, coverage: 0.4 } }));
    montar();
    fireEvent.change(await screen.findByLabelText('De'), { target: { value: '2024-01-01' } });
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2024-03-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Calcular prévia' }));
    expect(await screen.findByText('Sem score, nada vai ao contrato.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enviar ao contrato' })).toBeNull();
  });

  it('never retries a release whose outcome is unknown: it asks to reconcile', async () => {
    post.mockResolvedValueOnce({ status: 202, data: { success: true, data: { paymentId: 11, transactionId: '0.0.9@1700000000.1', outcome: 'unknown' } } });
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Liberar o último período' }));
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByText('Custo estimado: cerca de 0,11 HBAR (de 0,1 a 0,15).')).toBeInTheDocument();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Liberar e pagar a taxa' }));
    expect(await screen.findByText('Liberação enviada, resultado ainda desconhecido')).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
    post.mockResolvedValueOnce(ok([{ paymentId: 11, action: 'completed' }]));
    fireEvent.click(screen.getByRole('button', { name: 'Conciliar agora' }));
    expect(await screen.findByText('Pagamento 11: concluído')).toBeInTheDocument();
    expect(post).toHaveBeenLastCalledWith('/payments/reconcile', {});
  });

  it('explains a period awaiting approval and links to the approvals', async () => {
    post.mockRejectedValueOnce(falha(409, { code: 'PENDING_APPROVAL', approvalDeadline: 1 }));
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Liberar o último período' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Liberar e pagar a taxa' }));
    expect(await screen.findByText('O período aguarda a aprovação do gestor financeiro.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Abrir as aprovações' })).toHaveAttribute('href', '/v2/gestor');
  });

  it('retries a failed payment and links a released one to its certificate', async () => {
    pagamentos = [
      { id: 21, agreement_id: 5, amount: '250000000', status: 'failed', created_at: '2026-11-01T00:00:00Z', period_id: 2 },
      { id: 22, agreement_id: 5, amount: '250000000', status: 'completed', created_at: '2026-11-01T00:00:00Z', period_id: 3, transaction_hash: '0x' + 'aa'.repeat(32) },
    ];
    post.mockResolvedValueOnce(ok({ success: true, paymentId: 21, outcome: 'released', amount: '250000000', transactionId: '0.0.9@1.2', transactionHash: null, hcsTransactionId: '0.0.7@1.2' }));
    montar();
    expect(await screen.findByRole('link', { name: 'Emitir certificado' })).toHaveAttribute('href', '/v2/emitir/22');
    fireEvent.click(screen.getByRole('button', { name: 'Reprocessar' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Liberar e pagar a taxa' }));
    expect(await screen.findByText('Pagamento 21 liberado ao produtor')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/payments/process/21', {});
  });

  it('closes the confirmation without sending anything', async () => {
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Liberar o último período' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
    expect(post).not.toHaveBeenCalled();
  });

  it('says when the server has no free preview, and never falls back to the paid route', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('404'), { response: { status: 404, data: { success: false, error: 'Route not found' } } }));
    montar();
    fireEvent.change(await screen.findByLabelText('De'), { target: { value: '2024-01-01' } });
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2024-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Calcular prévia' }));
    expect(await screen.findByText('Este servidor ainda não tem a prévia gratuita. Nada foi enviado.')).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalledWith('/oracle/score-period', expect.anything());
  });
});
