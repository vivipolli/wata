import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Mock at the HTTP boundary: each backend route answers through its own spy.
const api = {
  acordos: vi.fn(), saldo: vi.fn(), periodos: vi.fn(), lotes: vi.fn(), pagamentos: vi.fn(), medicoes: vi.fn(), certificado: vi.fn(),
};
const ok = (data: unknown) => ({ data: { success: true, data } });
const get = vi.fn(async (url: string, cfg?: { params?: Record<string, string> }) => {
  let m: RegExpMatchArray | null;
  if ((m = url.match(/^\/agreements\/producer\/(.+)$/))) return ok({ agreements: await api.acordos(decodeURIComponent(m[1])) });
  if ((m = url.match(/^\/agreements\/(\d+)\/balance$/))) return ok(await api.saldo(Number(m[1])));
  if ((m = url.match(/^\/agreements\/(\d+)\/payments$/))) return ok(await api.pagamentos(Number(m[1])));
  if ((m = url.match(/^\/oracle\/batches\/agreement\/(\d+)$/))) return ok(await api.lotes(Number(m[1])));
  if ((m = url.match(/^\/periods\/agreement\/(\d+)$/))) return ok(await api.periodos(Number(m[1])));
  if (url === '/measurements') return ok(await api.medicoes(cfg?.params?.station));
  if ((m = url.match(/^\/certificates\/payment\/(\d+)$/))) return ok(await api.certificado(Number(m[1])));
  throw new Error('unexpected url ' + url);
});
vi.mock('../../services/api', () => ({ default: { get } }));

const auth = { user: { id: '4', email: 'p@test.local', name: 'Produtor de teste', role: 'PRODUCER', address: '0xAbC0000000000000000000000000000000000001' } as Record<string, unknown> | null };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
// The withdrawal dialog has its own tests (Saque.test.tsx); here only its presence matters
vi.mock('wagmi', () => ({ useConfig: () => ({}), useSendTransaction: () => ({ sendTransactionAsync: vi.fn() }) }));
vi.mock('wagmi/actions', () => ({ getGasPrice: vi.fn(), waitForTransactionReceipt: vi.fn() }));
vi.mock('../../config/wagmi', () => ({ APP_CHAIN: { id: 296 } }));
vi.mock('../app/carteira', () => ({ useCarteira: () => ({ estado: 'desconectada' }) }));

const { PainelProdutor } = await import('./PainelProdutor');
const { usePrefs } = await import('../ds');

const HASH_A = 'aa'.repeat(32), HASH_B = 'bb'.repeat(32);
const ACORDO = { id: 1, agreement_hash: 'h', producer_name: 'Produtor de teste', producer_address: '0xabc0000000000000000000000000000000000001', base_value: 0, hectares: 12,
  created_at: '2026-10-25T12:00:00Z', is_active: true, blockchain_id: 0, station_code: '00RJ24MC0010', governance_mode: 'HYBRID', score_threshold: 70 };
const SALDO = { agreementId: 1, onchainId: 0, unit: 'tinybar', deposited: '600000000', released: '200000000', refunded: '0', committed: '0', free: '400000000',
  periodAmount: '200000000', scoreThreshold: 70, mode: 'HYBRID', active: true, source: 'mirror-node', readAt: '2026-10-31T22:00:00Z' };
const per = (periodId: number, state: string, o: Record<string, unknown> = {}) =>
  ({ periodId, batch: { id: 10 + periodId, periodStart: `${2015 + periodId}-01-01T00:00:00Z` }, state, score: state === 'None' ? null : 80, scoreVersion: state === 'None' ? null : 1, auditHash: state === 'None' ? null : HASH_A, approvalDeadline: null, ...o });
const PERIODOS = (periods: unknown[], o: Record<string, unknown> = {}) => ({
  agreementId: 1, onchainId: 0, unit: 'tinybar', source: 'mirror-node', readAt: '2026-10-31T22:00:00Z', truncated: false, periods,
  pendingWithdrawal: { address: '0xabc0000000000000000000000000000000000001', amount: '0', matchesRegistered: true }, ...o,
});
const PAG = { id: 9, agreement_id: 1, batch_id: 11, amount: '200000000', status: 'completed', created_at: '2026-10-26T00:00:00Z', period_id: 1, onchain_state: 'Released', transaction_id: '0.0.5@1.2' };
const erro = (status: number, data: unknown = { success: false }) => Object.assign(new Error(String(status)), { response: { status, data } });

const montar = () => render(<MemoryRouter initialEntries={['/v2/produtor']}><PainelProdutor /></MemoryRouter>);

describe('PainelProdutor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePrefs.getState().setIdioma('pt');
    auth.user = { id: '4', email: 'p@test.local', name: 'Produtor de teste', role: 'PRODUCER', address: '0xAbC0000000000000000000000000000000000001' };
    api.acordos.mockResolvedValue([ACORDO]);
    api.saldo.mockResolvedValue(SALDO);
    api.periodos.mockResolvedValue(PERIODOS([per(1, 'Released'), per(2, 'BelowThreshold', { score: 40, auditHash: HASH_B })]));
    api.pagamentos.mockResolvedValue([PAG]);
    api.medicoes.mockResolvedValue([]);
    api.certificado.mockRejectedValue(erro(404));
  });

  it('lists only the agreements of the signed-in producer address', async () => {
    montar();
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Painel do produtor');
    await waitFor(() => expect(api.acordos).toHaveBeenCalledWith('0xAbC0000000000000000000000000000000000001'));
    expect(get.mock.calls.some(([u]) => u === '/agreements')).toBe(false);
  });

  it('opens the agreement through a link whose accessible name starts with its visible text (WCAG 2.5.3)', async () => {
    montar();
    const tabela = await screen.findByRole('table', { name: 'Seus acordos' });
    const link = within(tabela).getByRole('link', { name: /^Ver/ });
    expect(link).toHaveTextContent(/^Ver/);
    expect(link).not.toHaveAttribute('aria-label');
  });

  it('shows the amount released by the contract and the released periods count', async () => {
    montar();
    const dt = await screen.findByText('Liberado pelo contrato');
    expect(dt.nextSibling).toHaveTextContent('2 HBAR');
    expect((await screen.findByText('Períodos liberados')).nextSibling).toHaveTextContent('1 de 2');
  });

  it('shows the on-chain state of every period, including below threshold, with the batch label', async () => {
    montar();
    const tabela = await screen.findByRole('table', { name: 'Períodos no contrato' });
    expect(within(tabela).getAllByText('Liberado').length).toBeGreaterThan(0);
    expect(within(tabela).getByText('Abaixo do limiar')).toBeInTheDocument();
    expect(within(tabela).getByText(/2016/)).toBeInTheDocument();
    expect(within(tabela).getByText('40')).toBeInTheDocument();
    expect(api.periodos).toHaveBeenCalledWith(1);
  });

  it('labels the periods from the batch sent with each period, without the capped batch list', async () => {
    // The batch list route returns only the latest 50 batches; the label must not depend on it
    montar();
    const tabela = await screen.findByRole('table', { name: 'Períodos no contrato' });
    expect(within(tabela).getByText(/2017/)).toBeInTheDocument();
    expect(within(tabela).queryByText('#2')).toBeNull();
    expect(api.lotes).not.toHaveBeenCalled();
  });

  it('says which periods the released count covers when the list is truncated', async () => {
    api.periodos.mockResolvedValue(PERIODOS([per(1, 'Released'), per(2, 'Released')], { truncated: true }));
    montar();
    expect((await screen.findByText('Períodos liberados (nos 2 mais recentes)')).nextSibling).toHaveTextContent('2 de 2');
    expect(screen.queryByText('Períodos liberados')).toBeNull();
  });

  it('warns when the contract pays an address other than the stored producer', async () => {
    api.periodos.mockResolvedValue(PERIODOS([per(1, 'Released')], { pendingWithdrawal: { address: '0x00000000000000000000000000000000000004d2', amount: '200000000', matchesRegistered: false } }));
    montar();
    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent(/não é o endereço cadastrado/);
    expect(aviso).toHaveTextContent('0x000000…0004d2');
    expect(aviso).toHaveTextContent('0xabc000…000001');
  });

  it('shows no address warning when the contract pays the stored producer', async () => {
    montar();
    await screen.findByText(/Nenhum valor pendente de saque/);
    expect(screen.queryByText(/não é o endereço cadastrado/)).toBeNull();
  });

  it('reports a failed payments read in the certificates instead of "no released payment"', async () => {
    api.pagamentos.mockRejectedValueOnce(erro(500));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();
    expect(await screen.findByText('Não deu para ler os pagamentos')).toBeInTheDocument();
    expect(screen.queryByText('Nenhum pagamento liberado ainda')).toBeNull();
    expect(api.certificado).not.toHaveBeenCalled();
    // The periods still come from the contract, with the missing payments said
    const tabela = await screen.findByRole('table', { name: 'Períodos no contrato' });
    expect(within(tabela).getAllByRole('row')[1]).not.toHaveTextContent('HBAR');
    expect(screen.getByText(/pagamentos registrados não carregaram/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Tentar de novo' })[0]);
    expect(await screen.findByRole('table', { name: 'Certificados dos pagamentos' })).toBeInTheDocument();
    expect(screen.queryByText('Não deu para ler os pagamentos')).toBeNull();
    expect(api.pagamentos).toHaveBeenCalledTimes(2);
  });

  it('shows the recorded payment only for a released period', async () => {
    montar();
    const tabela = await screen.findByRole('table', { name: 'Períodos no contrato' });
    const linhas = within(tabela).getAllByRole('row').slice(1);
    expect(linhas[0]).toHaveTextContent('2 HBAR');
    expect(linhas[1]).not.toHaveTextContent('HBAR');
  });

  it('does not show a payment row of a period the contract has not released', async () => {
    // The local row even claims completion: the contract state decides
    api.periodos.mockResolvedValue(PERIODOS([per(1, 'Approved')]));
    api.pagamentos.mockResolvedValue([{ ...PAG, status: 'completed', onchain_state: 'Approved' }]);
    montar();
    const tabela = await screen.findByRole('table', { name: 'Períodos no contrato' });
    expect(within(tabela).getAllByRole('row')[1]).not.toHaveTextContent('HBAR');
  });

  it('does not show a failed local payment as the payment of a released period', async () => {
    api.periodos.mockResolvedValue(PERIODOS([per(1, 'Released')]));
    api.pagamentos.mockResolvedValue([{ ...PAG, status: 'failed', onchain_state: null }]);
    montar();
    const tabela = await screen.findByRole('table', { name: 'Períodos no contrato' });
    expect(within(tabela).getAllByRole('row')[1]).not.toHaveTextContent('HBAR');
  });

  it('renders each of the 8 states the contract can return', async () => {
    const estados = ['None', 'PendingApproval', 'Approved', 'Released', 'Rejected', 'InReview', 'ClosedNoPay', 'BelowThreshold'];
    api.periodos.mockResolvedValue(PERIODOS(estados.map((e, i) => per(i, e, { batch: null }))));
    montar();
    const tabela = await screen.findByRole('table', { name: 'Períodos no contrato' });
    for (const e of estados) expect(tabela.querySelector(`[data-estado="${e}"]`)).not.toBeNull();
  });

  it('labels Released as released and Rejected as rejected by the manager, by name', async () => {
    api.periodos.mockResolvedValue(PERIODOS([per(1, 'Released'), per(2, 'Rejected', { auditHash: HASH_B })]));
    montar();
    const tabela = await screen.findByRole('table', { name: 'Períodos no contrato' });
    expect(within(tabela.querySelector('[data-estado="Released"]')!.closest('tr')!).getByText('Liberado')).toBeInTheDocument();
    expect(within(tabela.querySelector('[data-estado="Rejected"]')!.closest('tr')!).getByText('Rejeitado pelo gestor')).toBeInTheDocument();
  });

  it('explains every state in the legend', async () => {
    montar();
    expect(await screen.findByText('O que cada estado quer dizer')).toBeInTheDocument();
    expect(screen.getByText(/O gestor pode reabri-lo, no máximo duas vezes/)).toBeInTheDocument();
    expect(screen.getByText(/O gestor reabriu o período depois de um score abaixo do limiar/)).toBeInTheDocument();
  });

  it('shows the pending withdrawal when the contract holds one', async () => {
    api.periodos.mockResolvedValue(PERIODOS([per(1, 'Released')], { pendingWithdrawal: { address: '0xabc0000000000000000000000000000000000001', amount: '250000000', matchesRegistered: true } }));
    montar();
    expect(await screen.findByText(/withdrawPending/)).toBeInTheDocument();
    expect(screen.getByText('2,5')).toBeInTheDocument();
    // The withdraw action is offered, held back until the wallet is linked by signature
    expect(screen.getByRole('button', { name: 'Sacar para a minha carteira' })).toBeDisabled();
    expect(screen.getByText(/Vincule a sua carteira por assinatura/)).toBeInTheDocument();
  });

  it('says plainly that nothing is pending', async () => {
    montar();
    expect(await screen.findByText(/Nenhum valor pendente de saque/)).toBeInTheDocument();
  });

  it('rejects a malformed period answer instead of showing it', async () => {
    api.periodos.mockResolvedValue(PERIODOS([per(1, 'Paid')]));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();
    expect((await screen.findAllByText('Não deu para ler os períodos no contrato')).length).toBe(2);
    expect(screen.queryByRole('table', { name: 'Períodos no contrato' })).toBeNull();
  });

  it('retries the period read on request', async () => {
    api.periodos.mockRejectedValueOnce(erro(502));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();
    const botoes = await screen.findAllByRole('button', { name: 'Tentar de novo' });
    fireEvent.click(botoes[0]);
    expect(await screen.findByRole('table', { name: 'Períodos no contrato' })).toBeInTheDocument();
    expect(api.periodos).toHaveBeenCalledTimes(2);
  });

  it('tells a backend without the periods route from a missing agreement', async () => {
    api.periodos.mockRejectedValue(erro(404, '<html>Not found</html>'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();
    expect((await screen.findAllByText('Leitura dos períodos ainda não disponível')).length).toBeGreaterThan(0);
  });

  it('does not read the chain for an agreement that is not linked', async () => {
    api.acordos.mockResolvedValue([{ ...ACORDO, blockchain_id: null }]);
    montar();
    expect((await screen.findAllByText('Ainda sem vínculo on-chain')).length).toBeGreaterThan(0);
    expect(api.periodos).not.toHaveBeenCalled();
    expect(api.saldo).not.toHaveBeenCalled();
  });

  it('switches every section when another agreement is chosen', async () => {
    api.acordos.mockResolvedValue([ACORDO, { ...ACORDO, id: 2, blockchain_id: 5, station_code: 'ESTACAO0002' }]);
    montar();
    await screen.findByRole('table', { name: 'Períodos no contrato' });
    const tabela = screen.getByRole('table', { name: 'Seus acordos' });
    fireEvent.click(within(tabela).getByText('#5'));
    await waitFor(() => expect(api.periodos).toHaveBeenCalledWith(2));
    await waitFor(() => expect(api.medicoes).toHaveBeenCalledWith('ESTACAO0002'));
    expect(screen.getByText(/Acordo exibido/)).toHaveTextContent('#5 · ESTACAO0002');
  });

  it('plots only measured values and counts the censored ones', async () => {
    api.medicoes.mockResolvedValue([
      { id: 1, station_code: 'X', parameter: 'turbidez_UNT', value: 12, unit: 'UNT', qualifier: null, sampled_at: '2016-03-01', source: 'INEA' },
      { id: 2, station_code: 'X', parameter: 'turbidez_UNT', value: 20, unit: 'UNT', qualifier: null, sampled_at: '2016-06-01', source: 'INEA' },
      { id: 3, station_code: 'X', parameter: 'turbidez_UNT', value: 1, unit: 'UNT', qualifier: '<', sampled_at: '2016-09-01', source: 'INEA' },
    ]);
    montar();
    expect(await screen.findByText(/2 medições no gráfico/)).toBeInTheDocument();
    expect(screen.getByText(/1 registros censurados/)).toBeInTheDocument();
    expect(screen.getByText(/Fonte registrada: INEA/)).toBeInTheDocument();
    expect(api.medicoes).toHaveBeenCalledWith('00RJ24MC0010');
  });

  it('says what the count in each parameter option is', async () => {
    api.medicoes.mockResolvedValue([
      { id: 1, station_code: 'X', parameter: 'turbidez_UNT', value: 12, unit: 'UNT', qualifier: null, sampled_at: '2016-03-01', source: 'INEA' },
      { id: 2, station_code: 'X', parameter: 'pH', value: 7, unit: '-', qualifier: null, sampled_at: '2016-03-01', source: 'INEA' },
    ]);
    montar();
    fireEvent.click(await screen.findByRole('button', { name: /Parâmetro/ }));
    const opcao = screen.getByRole('option', { name: /turbidez_UNT/ });
    expect(opcao).toHaveTextContent('turbidez_UNT (UNT)1 medições no gráfico');
  });

  it('shows an explicit state for an agreement without a station', async () => {
    api.acordos.mockResolvedValue([{ ...ACORDO, station_code: null }]);
    montar();
    expect(await screen.findByText('Acordo sem estação de monitoramento')).toBeInTheDocument();
    expect(api.medicoes).not.toHaveBeenCalled();
  });

  it('marks a released payment without certificate as not issued and shows an issued one', async () => {
    api.pagamentos.mockResolvedValue([PAG, { ...PAG, id: 10, batch_id: 12, period_id: 2 }]);
    api.certificado.mockImplementation(async (id: number) => {
      if (id === 9) throw erro(404);
      return { id: 1, paymentId: 10, agreementId: 1, status: 'minted', tokenId: '0.0.777', serialNumber: 3, metadataUri: 'ipfs://x', mintTransactionHash: '0xfeed', mintedAt: '2026-10-30T00:00:00Z' };
    });
    montar();
    const tabela = await screen.findByRole('table', { name: 'Certificados dos pagamentos' });
    expect(within(tabela).getByText('Não emitido')).toBeInTheDocument();
    expect(within(tabela).getByText('Emitido')).toBeInTheDocument();
    expect(within(tabela).getByText('0.0.777 #3')).toBeInTheDocument();
  });

  it('never reads certificates of payments that were not released', async () => {
    api.pagamentos.mockResolvedValue([{ ...PAG, status: 'pending', onchain_state: 'PendingApproval' }]);
    montar();
    expect(await screen.findByText('Nenhum pagamento liberado ainda')).toBeInTheDocument();
    expect(api.certificado).not.toHaveBeenCalled();
  });

  it('reports a certificate read failure instead of showing "not issued"', async () => {
    api.certificado.mockRejectedValue(erro(500));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();
    expect(await screen.findByText('Não deu para ler os certificados')).toBeInTheDocument();
    expect(screen.queryByText('Não emitido')).toBeNull();
  });

  it('keeps other roles out of producer data', async () => {
    auth.user = { id: '2', email: 'i@test.local', name: 'Investidor', role: 'INVESTOR' };
    montar();
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Esta tela não é do seu papel');
    expect(get).not.toHaveBeenCalled();
  });

  it('asks for the wallet address when the producer has none', async () => {
    auth.user = { id: '4', email: 'p@test.local', name: 'P', role: 'PRODUCER' };
    montar();
    expect(await screen.findByText('Falta o endereço da sua carteira')).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
  });

  it('speaks English when the preference is EN', async () => {
    usePrefs.getState().setIdioma('en');
    montar();
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Producer dashboard');
    expect(await screen.findByText('Released by the contract')).toBeInTheDocument();
  });
});
