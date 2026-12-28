import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

const EU = '0x' + 'ab'.repeat(20);
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'PRODUCER', address: EU, addressVerified: true } }) }));
vi.mock('../app/carteira', () => ({ useCarteira: () => ({ estado: 'conectada', endereco: EU }) }));
vi.mock('wagmi', () => ({ useConfig: () => ({}), useSendTransaction: () => ({ sendTransactionAsync: vi.fn() }) }));
vi.mock('wagmi/actions', () => ({ getGasPrice: vi.fn(), waitForTransactionReceipt: vi.fn() }));
vi.mock('../../config/wagmi', () => ({ APP_CHAIN: { id: 296 } }));
const { SaqueCom } = await import('./Saque');
const { DADOS_SAQUE } = await import('../dados/saque');
const { usePrefs } = await import('../ds');

const HASH = ('0x' + 'cc'.repeat(32)) as `0x${string}`;
const chamada = (over: Record<string, unknown> = {}) => ({ contract: '0x00000000000000000000000000000000000abd93', function: 'withdrawPending', callData: DADOS_SAQUE, signer: EU, amountTinybar: '250000000', ...over });
const deps = (over: Record<string, unknown> = {}) => ({
  preparar: vi.fn(async () => chamada()), enviar: vi.fn(async () => HASH), aguardarRecibo: vi.fn(async () => 'sucesso' as const), ...over,
});

describe('Saque', () => {
  beforeEach(() => usePrefs.getState().setIdioma('pt'));

  it('shows the amount, signs only on request, and reloads the pending amount after the receipt', async () => {
    const d = deps(); const fim = vi.fn();
    render(<SaqueCom deps={d as never} aoTerminar={fim} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sacar para a minha carteira' }));
    const dialogo = await screen.findByRole('dialog');
    expect(await within(dialogo).findByText('2,5 HBAR')).toBeInTheDocument();
    expect(d.enviar).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText('2,5 HBAR sacados para a sua carteira.')).toBeInTheDocument();
    expect(d.enviar).toHaveBeenCalledWith({ to: chamada().contract, data: DADOS_SAQUE, account: EU });
    expect(fim).toHaveBeenCalled();
  });

  it.each([
    ['another function', { callData: '0xdeadbeef' }],
    ['another wallet', { signer: '0x' + '12'.repeat(20) }],
  ])('never hands the wallet a call for %s', async (_c, over) => {
    const d = deps({ preparar: vi.fn(async () => chamada(over)) });
    render(<SaqueCom deps={d as never} aoTerminar={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sacar para a minha carteira' }));
    expect(await screen.findByText(/não é o saque da sua carteira/)).toBeInTheDocument();
    expect(d.enviar).not.toHaveBeenCalled();
  });

  it('treats a receipt timeout as unknown and tells not to send again', async () => {
    const d = deps({ aguardarRecibo: vi.fn(async () => 'tempo' as const) });
    render(<SaqueCom deps={d as never} aoTerminar={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sacar para a minha carteira' }));
    fireEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText(/Não envie de novo/)).toBeInTheDocument();
  });

  it('explains nothing to withdraw from the server answer', async () => {
    const erro = Object.assign(new Error('409'), { response: { status: 409, data: { success: false, error: 'x', data: { reason: 'nothing_to_withdraw' } } } });
    const d = deps({ preparar: vi.fn(async () => { throw erro; }) });
    render(<SaqueCom deps={d as never} aoTerminar={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sacar para a minha carteira' }));
    expect(await screen.findByText('Não há valor guardado para esta carteira.')).toBeInTheDocument();
  });
});
