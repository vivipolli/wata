import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

const PRODUTOR = '0x' + '11'.repeat(20); const T = '0x' + '00'.repeat(19) + '07';
let usuario: Record<string, unknown> = { role: 'PRODUCER', address: PRODUTOR, addressVerified: true };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: usuario }) }));
let carteira = { estado: 'conectada', endereco: PRODUTOR };
vi.mock('../app/carteira', () => ({ useCarteira: () => carteira }));
let entrega: Record<string, unknown>;
const get = vi.fn(async () => ({ data: { success: true, data: entrega } }));
vi.mock('../../services/api', () => ({ default: { get: (...a: unknown[]) => get(...(a as [])), post: vi.fn() } }));
const { EntregaDoProdutorCom } = await import('./AssociarToken');
const { usePrefs } = await import('../ds');

const BASE = { certificateId: 8, tokenId: '0.0.7', serialNumber: 1, tokenEvmAddress: T, producerAddress: PRODUTOR, producerAccountId: '0.0.9', autoAssociation: false,
  associated: false, owner: '0.0.2', delivered: false, treasuryAccountId: '0.0.2', associateCall: { to: T, data: '0x0a754de6' }, deliveryTransactionId: null };
const deps = (over: Record<string, unknown> = {}) => ({ enviar: vi.fn(async () => ('0x' + 'aa'.repeat(32)) as `0x${string}`), aguardarRecibo: vi.fn(async () => 'sucesso' as const), ...over });

describe('EntregaDoProdutor', () => {
  beforeEach(() => {
    vi.clearAllMocks(); usePrefs.getState().setIdioma('pt'); entrega = { ...BASE };
    usuario = { role: 'PRODUCER', address: PRODUTOR, addressVerified: true }; carteira = { estado: 'conectada', endereco: PRODUTOR };
  });

  it('asks the producer to associate in their wallet, states who pays and the cost, then signs associate() on the token', async () => {
    const d = deps();
    render(<EntregaDoProdutorCom certificadoId={8} deps={d} />);
    expect(await screen.findByText('Custo estimado: cerca de 0,72 HBAR (de 0,72 a 0,9).')).toBeInTheDocument();
    expect(screen.getByText(/Pago por quem assina, na própria carteira\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Associar na minha carteira' }));
    const dialogo = await screen.findByRole('dialog');
    expect(d.enviar).not.toHaveBeenCalled();
    entrega = { ...BASE, associated: true };
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText(/Token associado/)).toBeInTheDocument();
    expect(d.enviar).toHaveBeenCalledWith({ to: T, data: '0x0a754de6', account: PRODUTOR });
  });

  it('does not open the wallet from another account', async () => {
    carteira = { estado: 'conectada', endereco: '0x' + '99'.repeat(20) };
    render(<EntregaDoProdutorCom certificadoId={8} deps={deps()} />);
    expect(await screen.findByText('A carteira conectada não é a do produtor deste certificado.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Associar na minha carteira' })).toBeDisabled();
  });

  it('treats a receipt timeout as unknown and never sends the association again by itself', async () => {
    const d = deps({ aguardarRecibo: vi.fn(async () => 'tempo' as const) });
    render(<EntregaDoProdutorCom certificadoId={8} deps={d} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Associar na minha carteira' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText(/Não associe de novo/)).toBeInTheDocument();
    expect(d.enviar).toHaveBeenCalledTimes(1);
  });

  it('says the NFT is in the account once delivered, and that it waits for the transfer once associated', async () => {
    entrega = { ...BASE, associated: true, delivered: true, owner: '0.0.9' };
    const { unmount } = render(<EntregaDoProdutorCom certificadoId={8} deps={deps()} />);
    expect(await screen.findByText('O NFT está na sua conta')).toBeInTheDocument();
    unmount();
    entrega = { ...BASE, autoAssociation: true };
    render(<EntregaDoProdutorCom certificadoId={8} deps={deps()} />);
    expect(await screen.findByText('Conta pronta; aguardando a transferência')).toBeInTheDocument();
  });
});
