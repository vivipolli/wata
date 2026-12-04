import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { encodeFunctionData } from 'viem';
import { ABI_ADMIN } from '../dados/operacoes';

const ok = (data: unknown, status = 200) => ({ status, data: { success: true, data } });
const falha = (status: number, data: Record<string, unknown>) => Object.assign(new Error(String(status)), { response: { status, data: { success: false, error: 'x', data } } });
const P = '0x' + '11'.repeat(20), F = '0x' + '22'.repeat(20), ESCROW = '0x' + 'ab'.repeat(20), ADMIN = '0x' + 'cd'.repeat(20);
let acordo: Record<string, unknown>;
let periodos: unknown[];
const get = vi.fn(async (url: string) => {
  if (url === '/agreements/5') return ok(acordo);
  if (url === '/agreements/5/payments' || url === '/oracle/batches/agreement/5') return ok([]);
  if (url === '/agreements/5/balance') return ok({ agreementId: 5, onchainId: 3, unit: 'tinybar', funder: F, deposited: '500000000', released: '0', refunded: '0', committed: '0', free: '500000000', periodAmount: '250000000', scoreThreshold: 70, mode: 'HYBRID', active: true, source: 'mirror-node', readAt: '' });
  if (url === '/periods/agreement/5') return ok({ periods: periodos });
  throw new Error('unexpected url ' + url);
});
const post = vi.fn();
vi.mock('../../services/api', () => ({ default: { get: (u: string) => get(u), post: (...a: unknown[]) => post(...a) } }));
const { AdministrarAcordo } = await import('./AdministrarAcordo');
const { usePrefs } = await import('../ds');

const BASE = { id: 5, agreement_hash: 'h', producer_name: 'Sítio A', producer_address: P, investor_address: F, base_value: 1, hectares: 3, created_at: '2026-11-01T00:00:00Z',
  is_active: true, station_code: 'MC0010', governance_mode: 'HYBRID', score_threshold: 70, period_amount: '250000000', blockchain_id: 3 };
const VENCIDO = { periodId: 9, state: 'PendingApproval', score: 81, auditHash: 'ab'.repeat(32), approvalDeadline: '2026-10-01T00:00:00.000Z', expired: true };
const montar = () => render(<MemoryRouter initialEntries={['/v2/administrar/5']}><Routes><Route path="/v2/administrar/:id" element={<AdministrarAcordo />} /></Routes></MemoryRouter>);
const chamada = (functionName: string, args: unknown[]) => ({ function: functionName, args: {}, to: ESCROW, signer: ADMIN, checks: {}, callData: encodeFunctionData({ abi: ABI_ADMIN, functionName, args } as never) });

describe('AdministrarAcordo', () => {
  beforeEach(() => { vi.clearAllMocks(); usePrefs.getState().setIdioma('pt'); acordo = { ...BASE }; periodos = [VENCIDO]; vi.spyOn(console, 'error').mockImplementation(() => undefined); });

  it('marks an expired window and closes it only from the confirmation that states the cost', async () => {
    montar();
    expect(await screen.findByText('Prazo vencido')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Encerrar o prazo' }));
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByText('Custo estimado: cerca de 0,04 HBAR (de 0,04 a 0,06).')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    post.mockResolvedValueOnce(ok({ outcome: 'expired', state: 'InReview', transactionId: '0.0.9@1.2', transactionHash: '0x' + 'ee'.repeat(48) }));
    periodos = [{ ...VENCIDO, state: 'InReview', expired: false }];
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Encerrar e pagar a taxa' }));
    expect(await screen.findByText('Período 9 foi para revisão')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/agreements/5/periods/9/expire', {});
    // The reloaded period is under review: closing without payment is now offered
    expect(await screen.findByRole('button', { name: 'Preparar encerramento sem pagamento' })).toBeInTheDocument();
  });

  it('treats a lost expire outcome as unknown and asks to check, never resending by itself', async () => {
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Encerrar o prazo' }));
    post.mockResolvedValueOnce(ok({ outcome: 'unknown', transactionId: '0.0.9@1.2' }, 202));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Encerrar e pagar a taxa' }));
    expect(await screen.findByText('Encerramento enviado, resultado ainda não confirmado')).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('shows the exact closeNoPay call for the admin, decoded and checked, with nothing sent', async () => {
    periodos = [{ ...VENCIDO, state: 'Rejected', expired: false }];
    post.mockResolvedValueOnce(ok(chamada('closeNoPay', [3n, 9n])));
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Preparar encerramento sem pagamento' }));
    const regiao = await screen.findByRole('region', { name: 'Chamada a assinar pela administradora' });
    expect(within(regiao).getByText('closeNoPay')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/agreements/5/admin-call', { function: 'closeNoPay', periodId: 9 });
  });

  it('refuses to show a prepared call that does not encode the request', async () => {
    post.mockResolvedValueOnce(ok({ ...chamada('deactivateAgreement', [3n]), function: 'refund' }));
    montar();
    fireEvent.change(await screen.findByLabelText('Valor a devolver'), { target: { value: '1' } });
    fireEvent.click(within(screen.getByRole('form', { name: 'Devolver ao financiador' })).getByRole('button', { name: 'Preparar a chamada' }));
    expect(await screen.findByText(/não é o pedido feito/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Chamada a assinar pela administradora' })).toBeNull();
  });

  it('checks the refund against the free balance before asking the server', async () => {
    montar();
    fireEvent.change(await screen.findByLabelText('Valor a devolver'), { target: { value: '6' } });
    await screen.findByText('Saldo livre no contrato');
    fireEvent.click(within(screen.getByRole('form', { name: 'Devolver ao financiador' })).getByRole('button', { name: 'Preparar a chamada' }));
    expect(await screen.findByText('O valor passa do saldo livre.')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('names the next step when closing is asked for a period that still needs expire', async () => {
    periodos = [{ ...VENCIDO, state: 'InReview', expired: false }];
    post.mockRejectedValueOnce(falha(409, { code: 'INVALID_STATE', state: 'PendingApproval', expired: true }));
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Preparar encerramento sem pagamento' }));
    expect(await screen.findByText(/Encerre o prazo primeiro/)).toBeInTheDocument();
  });

  it('copies the funder from the contract after the admin signed setFunder', async () => {
    post.mockImplementation(async (url: string) => (url === '/agreements/5/admin-call' ? ok(chamada('setFunder', [3n, '0x' + '33'.repeat(20)])) : ok({ funder: '0x' + '33'.repeat(20), changed: true })));
    montar();
    fireEvent.change(await screen.findByLabelText('Novo financiador (0x)'), { target: { value: '0x' + '33'.repeat(20) } });
    fireEvent.click(within(screen.getByRole('form', { name: 'Corrigir o financiador' })).getByRole('button', { name: 'Preparar a chamada' }));
    expect(await screen.findByText('setFunder')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar o registro pelo contrato' }));
    expect(await screen.findByText(/Registro atualizado/)).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/agreements/5/sync-funder', {});
  });

  it('says an unlinked agreement has nothing to administer yet', async () => {
    acordo = { ...BASE, blockchain_id: null };
    montar();
    expect(await screen.findByText('O acordo ainda não está vinculado ao contrato')).toBeInTheDocument();
  });
});
