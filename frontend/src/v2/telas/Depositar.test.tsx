import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { encodeFunctionData, parseAbi } from 'viem';
import type { EstadoCarteira } from '../ds';

const EU = '0x' + 'aa'.repeat(20);
const ESCROW = '0x00000000000000000000000000000000000004d2';
const HASH = '0x' + 'ab'.repeat(32);
const CALLDATA = encodeFunctionData({ abi: parseAbi(['function deposit(uint256 agreementId) payable']), functionName: 'deposit', args: [11n] });

const ok = (data: unknown) => ({ data: { success: true, data } });
const get = vi.fn(async (url: string) => {
  if (url === '/agreements') return ok([{ id: 1, agreement_hash: 'h', producer_name: 'Produtor A', producer_address: '0x1', base_value: 0, hectares: 1, created_at: '2026-10-01T00:00:00Z', is_active: true, blockchain_id: 11, station_code: '00RJ24MC0010', investor_address: EU }]);
  if (url === '/agreements/1/balance') return ok({ agreementId: 1, onchainId: 11, unit: 'tinybar', funder: EU, deposited: '0', released: '0', refunded: '0', committed: '0', free: '0', periodAmount: '200000000', scoreThreshold: 70, mode: 'HYBRID', active: true, source: 'mirror-node', readAt: '2026-11-01T10:00:00Z' });
  if (url === '/agreements/1/payments' || url === '/payments/investments/1') return ok([]);
  throw new Error('unexpected url ' + url);
});
const post = vi.fn();
vi.mock('../../services/api', () => ({ default: { get, post } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: '2', email: 'f@exemplo.org', name: 'F', role: 'INVESTOR', address: EU } }) }));
const carteira = { estado: 'conectada' as EstadoCarteira, endereco: EU as string | undefined, conectar: vi.fn(), desconectar: vi.fn(), trocarRede: vi.fn() };
vi.mock('../app/carteira', () => ({ useCarteira: () => carteira }));
// The real wallet wiring is not exercised here; the flow receives its dependencies.
vi.mock('wagmi', () => ({ useConfig: () => ({}), useSendTransaction: () => ({ sendTransactionAsync: vi.fn() }) }));
vi.mock('wagmi/actions', () => ({ waitForTransactionReceipt: vi.fn() }));
vi.mock('../../config/wagmi', () => ({ APP_CHAIN: { id: 296 } }));

const { FluxoDeposito } = await import('./Depositar');
const { usePrefs } = await import('../ds');
type Deps = import('../dados/deposito').Dependencias;

const CHAMADA = { contract: ESCROW, function: 'deposit', args: { agreementId: 11 }, payableTinybar: '1250000000', callData: CALLDATA, signer: EU };
const REGISTRO = { investmentId: 31, amount: '1250000000', transactionId: '0.0.902@1700000000.000000001', transactionHash: '0x' + 'cd'.repeat(48) };

function deps(over: Partial<Deps> = {}): Deps {
  return {
    enviar: vi.fn(async () => HASH as `0x${string}`),
    aguardarRecibo: vi.fn(async () => 'sucesso' as const),
    confirmar: vi.fn(async () => ({ tipo: 'registrado' as const, ...REGISTRO })),
    esperar: vi.fn(async () => undefined),
    guardarPendente: vi.fn(() => true),
    removerPendente: vi.fn(),
    ...over,
  };
}
const montar = (d: Deps) => render(<MemoryRouter><FluxoDeposito deps={d} /></MemoryRouter>);

async function preencherEContinuar(valor = '12,5') {
  fireEvent.change(await screen.findByLabelText('Valor em HBAR'), { target: { value: valor } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
}

describe('Depositar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.localStorage.clear();
    usePrefs.getState().setIdioma('pt');
    carteira.estado = 'conectada'; carteira.endereco = EU;
    post.mockResolvedValue(ok(CHAMADA));
  });

  it('shows the exact tinybar and the periods it covers while typing', async () => {
    montar(deps());
    fireEvent.change(await screen.findByLabelText('Valor em HBAR'), { target: { value: '12,5' } });
    expect(screen.getByText('1.250.000.000 tinybar')).toBeInTheDocument();
    expect(screen.getByText(/Cobre 6 período\(s\) de 2 HBAR/)).toBeInTheDocument();
  });

  it('refuses an ambiguous amount before calling the server', async () => {
    montar(deps());
    await preencherEContinuar('1.000');
    expect(await screen.findByText(/com vírgula para os decimais/)).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('runs the whole flow: prepare, review, sign in the wallet, record', async () => {
    const d = deps();
    montar(d);
    await preencherEContinuar();
    expect(post).toHaveBeenCalledWith('/payments/deposit-call/1', { amountTinybar: '1250000000' });
    expect(await screen.findByText('deposit(11)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText('Depósito registrado')).toBeInTheDocument();
    expect(d.enviar).toHaveBeenCalledWith({ to: ESCROW, data: CALLDATA, value: 12_500_000_000_000_000_000n, account: EU });
    expect(d.confirmar).toHaveBeenCalledWith(1, HASH);
    expect(screen.getByText('0.0.902@1700000000.000000001')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('never sends a call that does not match the request', async () => {
    post.mockResolvedValue(ok({ ...CHAMADA, payableTinybar: '1250000001' }));
    const d = deps();
    montar(d);
    await preencherEContinuar();
    expect(await screen.findByText('A chamada preparada não confere')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assinar na carteira' })).toBeNull();
    expect(d.enviar).not.toHaveBeenCalled();
  });

  it('explains a refusal from the server', async () => {
    post.mockRejectedValue(Object.assign(new Error('403'), { response: { status: 403, data: { success: false, data: { reason: 'not_funder' } } } }));
    montar(deps());
    await preencherEContinuar();
    expect(await screen.findByText('Esta conta não é a financiadora do acordo')).toBeInTheDocument();
  });

  it('does not let another wallet account sign', async () => {
    carteira.endereco = '0x' + '99'.repeat(20);
    montar(deps());
    await preencherEContinuar();
    expect(await screen.findByText(/não é a conta financiadora/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Assinar na carteira' })).toBeDisabled();
  });

  it('does not let a wallet on the wrong network sign, and offers the switch', async () => {
    carteira.estado = 'redeErrada';
    montar(deps());
    await preencherEContinuar();
    expect(await screen.findByRole('button', { name: 'Assinar na carteira' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Trocar para Hedera testnet' }));
    expect(carteira.trocarRede).toHaveBeenCalled();
  });

  it('says nothing was sent when the wallet declines', async () => {
    const d = deps({ enviar: vi.fn(async () => { throw { name: 'UserRejectedRequestError', code: 4001 }; }) });
    montar(d);
    await preencherEContinuar();
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText('A carteira recusou a assinatura')).toBeInTheDocument();
    expect(d.confirmar).not.toHaveBeenCalled();
    expect(screen.queryByText('Depósito registrado')).toBeNull();
  });

  it('warns against sending twice when the wallet outcome is uncertain', async () => {
    montar(deps({ enviar: vi.fn(async () => { throw new Error('relay timeout'); }) }));
    await preencherEContinuar();
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText(/para não depositar duas vezes/)).toBeInTheDocument();
  });

  it('keeps an unrecorded sending and lets it be checked again', async () => {
    const confirmar = vi.fn(async () => ({ tipo: 'aindaNao' as const }));
    const { pendentes } = await import('../dados/deposito');
    const d = deps({ confirmar, guardarPendente: pendentes.guardar, removerPendente: pendentes.remover });
    montar(d);
    await preencherEContinuar();
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText('Enviado, ainda sem registro')).toBeInTheDocument();
    expect(screen.queryByText('Depósito registrado')).toBeNull();
    expect(screen.getByText('Envios aguardando registro')).toBeInTheDocument();
    confirmar.mockResolvedValue({ tipo: 'registrado', ...REGISTRO } as never);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Verificar registro' })[0]); });
    expect(await screen.findByText('Depósito registrado')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Envios aguardando registro')).toBeNull());
  });

  it('reports a refused transaction without claiming a deposit', async () => {
    montar(deps({ aguardarRecibo: vi.fn(async () => 'revertida' as const) }));
    await preencherEContinuar();
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText('A rede recusou a transação')).toBeInTheDocument();
  });

  it('shows the hash only once the wallet has given one', async () => {
    let soltar: (h: `0x${string}`) => void = () => undefined;
    const d = deps({ enviar: vi.fn(() => new Promise<`0x${string}`>(r => { soltar = r; })) });
    montar(d);
    await preencherEContinuar();
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText('Aguardando a carteira')).toBeInTheDocument();
    expect(screen.queryByText('Hash da transação (informado pela carteira)')).toBeNull();
    await act(async () => { soltar(HASH as `0x${string}`); });
    expect(await screen.findByText('Depósito registrado')).toBeInTheDocument();
    expect(screen.getByText('Hash da transação (informado pela carteira)')).toBeInTheDocument();
  });

  it('flags a recorded amount that differs from the one sent', async () => {
    montar(deps({ confirmar: vi.fn(async () => ({ tipo: 'registrado' as const, ...REGISTRO, amount: '1000000000' })) }));
    await preencherEContinuar();
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText('Depósito registrado')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('O valor lido no contrato (10 HBAR) difere do pedido (12,5 HBAR).');
  });

  it('flags a differing amount also when the deposit is recorded by a later check', async () => {
    const { pendentes } = await import('../dados/deposito');
    pendentes.guardar({ usuario: '2', acordoId: 1, onchainId: 11, hash: HASH, tinybar: '1250000000', enviadoEm: '2026-11-01T10:00:00Z' });
    montar(deps({ confirmar: vi.fn(async () => ({ tipo: 'registrado' as const, ...REGISTRO, amount: '1000000000' })), removerPendente: pendentes.remover }));
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Verificar registro' })); });
    expect(await screen.findByText('Depósito registrado')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('O valor lido no contrato (10 HBAR) difere do pedido (12,5 HBAR).');
  });

  it('warns when the browser could not keep the sending', async () => {
    montar(deps({ guardarPendente: vi.fn(() => false), confirmar: vi.fn(async () => ({ tipo: 'aindaNao' as const })) }));
    await preencherEContinuar();
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText('Enviado, ainda sem registro')).toBeInTheDocument();
    expect(screen.getByText(/O navegador não deixou guardar este envio/)).toBeInTheDocument();
    expect(screen.queryByText(/O envio fica guardado neste navegador/)).toBeNull();
  });

  it.each([
    [{ tipo: 'naoDeposito' as const }, 'A transação não é um depósito neste acordo', 'O registro existe, mas não mostra depósito para este acordo. Nada foi gravado.'],
    [{ tipo: 'outraConta' as const }, 'Depósito feito por outra conta', 'O registro mostra outro remetente; ele não é gravado para esta conta.'],
    [{ tipo: 'erro' as const }, 'O servidor não gravou o depósito', 'A resposta não foi reconhecida. O envio continua guardado para verificar depois.'],
  ])('explains a server refusal of the record (%o)', async (resposta, titulo, texto) => {
    montar(deps({ confirmar: vi.fn(async () => resposta) }));
    await preencherEContinuar();
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText(titulo)).toBeInTheDocument();
    expect(screen.getByText(texto)).toBeInTheDocument();
    expect(screen.queryByText('Depósito registrado')).toBeNull();
  });

  it('does not claim an unrecognised refusal is kept when the browser did not keep it', async () => {
    montar(deps({ guardarPendente: vi.fn(() => false), confirmar: vi.fn(async () => ({ tipo: 'erro' as const })) }));
    await preencherEContinuar();
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText('O servidor não gravou o depósito')).toBeInTheDocument();
    expect(screen.queryByText(/O envio continua guardado/)).toBeNull();
    expect(screen.getByText(/o navegador não guardou o envio\. Anote o hash acima/)).toBeInTheDocument();
  });

  it('speaks English', async () => {
    usePrefs.getState().setIdioma('en');
    montar(deps());
    fireEvent.change(await screen.findByLabelText('Amount in HBAR'), { target: { value: '12.5' } });
    expect(screen.getByText('1,250,000,000 tinybar')).toBeInTheDocument();
  });
});
