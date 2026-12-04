import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const EU = '0x' + 'aa'.repeat(20);
const OUTRO = '0x' + 'bb'.repeat(20);
const api = { acordos: vi.fn(), saldo: vi.fn(), depositos: vi.fn(), pagamentos: vi.fn() };
const ok = (data: unknown) => ({ data: { success: true, data } });
const get = vi.fn(async (url: string) => {
  let m: RegExpMatchArray | null;
  if (url === '/agreements') return ok(await api.acordos());
  if ((m = url.match(/^\/agreements\/(\d+)\/balance$/))) return ok(await api.saldo(Number(m[1])));
  if ((m = url.match(/^\/agreements\/(\d+)\/payments$/))) return ok(await api.pagamentos(Number(m[1])));
  if ((m = url.match(/^\/payments\/investments\/(\d+)$/))) return ok(await api.depositos(Number(m[1])));
  throw new Error('unexpected url ' + url);
});
vi.mock('../../services/api', () => ({ default: { get, post: vi.fn() } }));

const auth = { user: { id: '2', email: 'f@exemplo.org', name: 'Financiador', role: 'INVESTOR', address: EU } as Record<string, unknown> | null };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { PainelFinanciador } = await import('./PainelFinanciador');
const { usePrefs } = await import('../ds');

const acordo = (id: number, over: object = {}) => ({ id, agreement_hash: `h${id}`, producer_name: `Produtor ${id}`, producer_address: '0x1', base_value: 0, hectares: 1,
  created_at: '2026-10-01T00:00:00Z', is_active: true, blockchain_id: id + 10, station_code: `00RJ24MC00${id}0`, investor_address: EU, ...over });
const saldo = (id: number, over: object = {}) => ({ agreementId: id, onchainId: id + 10, unit: 'tinybar', funder: EU, deposited: '600000000', released: '200000000',
  refunded: '0', committed: '0', free: '400000000', periodAmount: '200000000', scoreThreshold: 70, mode: 'HYBRID', active: true, source: 'mirror-node', readAt: '2026-11-01T10:00:00Z', ...over });
const montar = () => render(<MemoryRouter><PainelFinanciador /></MemoryRouter>);

describe('PainelFinanciador', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.localStorage.clear();
    usePrefs.getState().setIdioma('pt');
    auth.user = { id: '2', email: 'f@exemplo.org', name: 'Financiador', role: 'INVESTOR', address: EU };
    api.acordos.mockResolvedValue([acordo(1), acordo(2, { investor_address: OUTRO }), acordo(3)]);
    api.saldo.mockImplementation(async (id: number) => saldo(id, id === 3 ? { deposited: '150000001', released: '0', free: '150000001' } : {}));
    api.depositos.mockResolvedValue([]);
    api.pagamentos.mockResolvedValue([]);
  });

  it('shows only agreements funded by this account, with exact totals from the contract', async () => {
    montar();
    const tit = await screen.findByText('No contrato, somando seus acordos');
    const cartao = tit.closest('section')!;
    expect(within(cartao).getByText('Depositado').nextSibling).toHaveTextContent('7,50000001 HBAR');
    expect(within(cartao).getByText('Saldo livre').nextSibling).toHaveTextContent('5,50000001 HBAR');
    expect(api.saldo).toHaveBeenCalledTimes(2);
    expect(api.saldo).not.toHaveBeenCalledWith(2);
    expect(screen.getByRole('link', { name: '#11 · 00RJ24MC0010' })).toHaveAttribute('href', '/v2/acordos/1');
    expect(screen.queryByText(/#12/)).toBeNull();
  });

  it('says the sum is partial when a balance could not be read', async () => {
    api.saldo.mockImplementation(async (id: number) => { if (id === 3) throw Object.assign(new Error('502'), { response: { status: 502 } }); return saldo(id); });
    montar();
    expect(await screen.findByText('Soma de 1 de 2 acordos: o saldo dos demais não pôde ser lido agora.')).toBeInTheDocument();
    expect(screen.getByText('Saldo não lido')).toBeInTheDocument();
  });

  it('shows no totals at all when no balance was read', async () => {
    api.saldo.mockRejectedValue(Object.assign(new Error('502'), { response: { status: 502 } }));
    montar();
    expect(await screen.findByText(/Nenhum saldo pôde ser lido agora/)).toBeInTheDocument();
    expect(screen.queryByText('7,50000001 HBAR')).toBeNull();
  });

  it('leaves out an agreement whose on-chain funder changed, and says why', async () => {
    api.saldo.mockImplementation(async (id: number) => saldo(id, id === 3 ? { funder: OUTRO } : {}));
    montar();
    expect(await screen.findByText(/O contrato indica outra conta como financiadora/)).toBeInTheDocument();
    const cartao = screen.getByText('No contrato, somando seus acordos').closest('section')!;
    expect(within(cartao).getByText('Depositado').nextSibling).toHaveTextContent('6 HBAR');
  });

  it('lists recorded deposits and releases with their transactions', async () => {
    api.depositos.mockImplementation(async (id: number) => (id === 1 ? [{ id: 5, agreement_id: 1, investor_address: EU, amount: '600000000', status: 'confirmed', created_at: '2026-10-02T12:00:00Z', transaction_id: '0.0.902@1700000000.000000001', transaction_hash: '0x' + 'cd'.repeat(48) }] : []));
    api.pagamentos.mockImplementation(async (id: number) => (id === 1 ? [{ id: 8, agreement_id: 1, amount: '200000000', status: 'completed', created_at: '2026-10-03T00:00:00Z', transaction_hash: '0x' + 'ef'.repeat(48) }] : []));
    montar();
    const lista = (await screen.findByText('Depósitos e liberações registrados')).closest('section')!.querySelector('ol')!;
    const itens = within(lista).getAllByRole('listitem');
    expect(itens).toHaveLength(2);
    expect(itens[0]).toHaveTextContent('Liberação ao produtor · #11');
    expect(itens[0]).toHaveTextContent('2 HBAR');
    expect(itens[1]).toHaveTextContent('Depósito · #11');
    expect(itens[1]).toHaveTextContent('6 HBAR');
  });

  it('says part of the history is missing when a list could not be read', async () => {
    api.depositos.mockRejectedValue(new Error('down'));
    montar();
    expect(await screen.findByText(/Parte do histórico não pôde ser lida \(2 acordo\(s\)\)/)).toBeInTheDocument();
  });

  it('explains an empty account and an unlinked wallet', async () => {
    api.acordos.mockResolvedValue([acordo(2, { investor_address: OUTRO })]);
    montar();
    expect(await screen.findByText('Nenhum acordo com esta conta como financiadora')).toBeInTheDocument();
    auth.user = { ...auth.user!, address: undefined };
    montar();
    expect(await screen.findByText('Carteira ainda não vinculada')).toBeInTheDocument();
  });

  it('offers a retry when the list fails', async () => {
    api.acordos.mockRejectedValueOnce(new Error('down'));
    montar();
    expect(await screen.findByText('Não deu para carregar seus acordos')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText('No contrato, somando seus acordos')).toBeInTheDocument();
    expect(screen.queryByText('Não deu para carregar seus acordos')).toBeNull();
    expect(api.acordos).toHaveBeenCalledTimes(2);
  });

  it('is closed to other roles and loads nothing for them', async () => {
    auth.user = { id: '3', email: 'g@exemplo.org', name: 'Gestor', role: 'MANAGER' };
    montar();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Esta tela não é do seu papel');
    expect(get).not.toHaveBeenCalled();
  });

  it('points to pending sendings kept in this browser', async () => {
    window.localStorage.setItem('wata.v2.depositosPendentes', JSON.stringify([{ usuario: '2', acordoId: 1, onchainId: 11, hash: '0x' + 'ab'.repeat(32), tinybar: '1', enviadoEm: '2026-11-01T10:00:00Z' }]));
    montar();
    expect(await screen.findByText(/1 depósito\(s\) enviado\(s\) ainda sem registro/)).toBeInTheDocument();
  });

  it('speaks English', async () => {
    usePrefs.getState().setIdioma('en');
    montar();
    const cartao = (await screen.findByText('In the contract, across your agreements')).closest('section')!;
    expect(within(cartao).getByText('Deposited').nextSibling).toHaveTextContent('7.50000001 HBAR');
  });
});
