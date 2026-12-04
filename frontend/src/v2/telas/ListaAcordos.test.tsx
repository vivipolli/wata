import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { AcordoApi } from '../dados/acordos';

const servico = { getAll: vi.fn(), getByProducer: vi.fn() };
// The list reads straight from the API client: producers by their own address, everyone else the full list.
vi.mock('../../services/api', () => ({ default: { get: async (url: string) => ({ data: url.startsWith('/agreements/producer/')
  ? await servico.getByProducer(decodeURIComponent(url.slice('/agreements/producer/'.length)))
  : await servico.getAll() }) } }));

let usuario: { role: string; address?: string } = { role: 'INVESTOR' };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: usuario }) }));

const { ListaAcordos, filtrarAcordos } = await import('./ListaAcordos');
const { normalizarAcordos } = await import('../dados/acordos');

const base = { agreement_hash: 'h', producer_address: '0xabc', base_value: 0, created_at: '2026-10-25T12:00:00Z', is_active: true };
const ACORDOS: AcordoApi[] = [
  { ...base, id: 1, producer_name: 'Sítio Macaé', hectares: 12, blockchain_id: 0, station_code: '00RJ24MC0010', governance_mode: 'HYBRID', score_threshold: 70 },
  { ...base, id: 2, producer_name: 'Fazenda Ostras', hectares: 30, blockchain_id: undefined, station_code: null, governance_mode: 'AUTO', score_threshold: null },
];

describe('normalizarAcordos', () => {
  it('accepts a bare array and the { agreements } shape', () => {
    expect(normalizarAcordos(ACORDOS)).toHaveLength(2);
    expect(normalizarAcordos({ agreements: ACORDOS })).toHaveLength(2);
  });
  it('returns an empty list for anything else', () => {
    expect(normalizarAcordos(null)).toEqual([]);
    expect(normalizarAcordos({ data: ACORDOS })).toEqual([]);
  });
});

describe('filtrarAcordos', () => {
  it('treats on-chain id 0 as linked', () => {
    expect(filtrarAcordos(ACORDOS, 'vinculados').map(a => a.id)).toEqual([1]);
    expect(filtrarAcordos(ACORDOS, 'semVinculo').map(a => a.id)).toEqual([2]);
    expect(filtrarAcordos(ACORDOS, 'todos')).toHaveLength(2);
  });
});

describe('ListaAcordos', () => {
  beforeEach(() => { vi.clearAllMocks(); usuario = { role: 'INVESTOR' }; });

  it('lists every agreement the API returns, with on-chain id 0 shown as #0', async () => {
    servico.getAll.mockResolvedValue({ success: true, data: ACORDOS });
    render(<MemoryRouter><ListaAcordos /></MemoryRouter>);
    const tabela = await screen.findByRole('table');
    expect(within(tabela).getByText('Sítio Macaé')).toBeInTheDocument();
    expect(within(tabela).getByText('Fazenda Ostras')).toBeInTheDocument();
    expect(within(tabela).getByText('#0')).toBeInTheDocument();
    expect(within(tabela).getByText('sem vínculo')).toBeInTheDocument();
    expect(within(tabela).getByText('Híbrido')).toBeInTheDocument();
    expect(servico.getByProducer).not.toHaveBeenCalled();
  });

  it('filters to linked agreements', async () => {
    servico.getAll.mockResolvedValue({ success: true, data: ACORDOS });
    render(<MemoryRouter><ListaAcordos /></MemoryRouter>);
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('radio', { name: 'Com vínculo on-chain' }));
    expect(screen.queryByText('Fazenda Ostras')).toBeNull();
    expect(screen.getByText('Sítio Macaé')).toBeInTheDocument();
  });

  it('reads a producer list by the account address, never the full list', async () => {
    usuario = { role: 'PRODUCER', address: '0xabc' };
    servico.getByProducer.mockResolvedValue({ success: true, data: { agreements: [ACORDOS[0]], producerAddress: '0xabc', totalAgreements: 1 } });
    render(<MemoryRouter><ListaAcordos /></MemoryRouter>);
    await screen.findByRole('table');
    expect(servico.getByProducer).toHaveBeenCalledWith('0xabc');
    expect(servico.getAll).not.toHaveBeenCalled();
  });

  it('asks a producer without an address to connect the wallet, without calling the API', async () => {
    usuario = { role: 'PRODUCER' };
    render(<MemoryRouter><ListaAcordos /></MemoryRouter>);
    expect(await screen.findByText('Falta o endereço da sua carteira')).toBeInTheDocument();
    expect(servico.getByProducer).not.toHaveBeenCalled();
    expect(servico.getAll).not.toHaveBeenCalled();
  });

  it('shows an error with a retry that calls the API again', async () => {
    servico.getAll.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce({ success: true, data: ACORDOS });
    render(<MemoryRouter><ListaAcordos /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(servico.getAll).toHaveBeenCalledTimes(2);
  });

  it('shows an empty state when there are no agreements', async () => {
    servico.getAll.mockResolvedValue({ success: true, data: [] });
    render(<MemoryRouter><ListaAcordos /></MemoryRouter>);
    expect(await screen.findByText('Nenhum acordo ainda')).toBeInTheDocument();
  });

  // WCAG 2.5.3 (label in name): the link's accessible name starts with the text it shows
  it('names each agreement link starting with its visible text', async () => {
    servico.getAll.mockResolvedValue({ success: true, data: ACORDOS });
    usuario = { role: 'INVESTOR' };
    render(<MemoryRouter><ListaAcordos /></MemoryRouter>);
    for (const link of await screen.findAllByRole('link', { name: /abrir acordo/ })) {
      expect(link.getAttribute('aria-label')!.startsWith(link.textContent!)).toBe(true);
    }
    expect(screen.getByRole('link', { name: '#0, abrir acordo Sítio Macaé' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'sem vínculo, abrir acordo Fazenda Ostras' })).toBeInTheDocument();
  });

  it('offers the manager the new agreement and the operation of each one', async () => {
    servico.getAll.mockResolvedValue({ success: true, data: ACORDOS });
    usuario = { role: 'MANAGER' };
    render(<MemoryRouter><ListaAcordos /></MemoryRouter>);
    expect((await screen.findAllByRole('link', { name: 'Operar' }))[0]).toHaveAttribute('href', '/v2/operar/1');
    expect(screen.getByRole('link', { name: 'Novo acordo' })).toHaveAttribute('href', '/v2/novo-acordo');
    usuario = { role: 'INVESTOR' };
  });
});
