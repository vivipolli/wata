import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Mock at the HTTP boundary: each certificate route answers through its own spy.
const rotas = { meus: vi.fn(), doPagamento: vi.fn() };
const ok = (data: unknown) => ({ data: { success: true, data } });
const get = vi.fn(async (url: string, opts?: { params?: { before?: number } }) => {
  let m: RegExpMatchArray | null;
  if (url === '/certificates/mine') return ok(await rotas.meus(opts?.params?.before ?? null));
  if ((m = url.match(/^\/certificates\/payment\/(\d+)$/))) return ok(await rotas.doPagamento(Number(m[1])));
  throw new Error('unexpected url ' + url);
});
vi.mock('../../services/api', () => ({ default: { get } }));
// Session: a producer with a wallet proven by signature, unless a test says otherwise
const PROVADO = { role: 'PRODUCER', address: '0x742d35cc6639c0532feb217f5e4b9af48bf9ba2a', addressVerified: true };
let usuario: Record<string, unknown> | null = PROVADO;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: usuario }) }));

// The producer's delivery card has its own tests (AssociarToken.test.tsx); here it only has to show up for a producer
vi.mock('./AssociarToken', () => ({ EntregaDoProdutor: ({ certificadoId }: { certificadoId: number }) => <section aria-label="entrega">{`entrega ${certificadoId}`}</section> }));
const { TelaCertificado } = await import('./Certificados');
const { usePrefs } = await import('../ds/prefs');

const HASH = 'ab'.repeat(48);
const METADATA = {
  name: 'W.A.T.A. PSA certificate - agreement 17, period 2', creator: 'W.A.T.A.', description: 'Payment released.',
  image: 'ipfs://bafyimage', type: 'image/png', format: 'HIP412@2.0.0',
  properties: { agreementId: 17, onchainAgreementId: 0, periodId: 2, producerAddress: '0x742d35cc6639c0532feb217f5e4b9af48bf9ba2a',
    amountTinybar: '200000001', score: 0.82, auditHash: '0x' + 'cd'.repeat(32), releaseTransactionId: '0.0.2@1700000000.123456789', releaseTransactionHash: HASH },
  attributes: [{ trait_type: 'period', value: 2 }, { trait_type: 'outcome', value: 'completed' }],
};
const CERT = {
  id: 5, paymentId: 41, agreementId: 17, status: 'minted', metadata: METADATA, metadataSha256: 'e'.repeat(64), metadataUri: 'ipfs://bafymeta',
  tokenId: '0.0.5000', serialNumber: 12, scheduleId: '0.0.6000', mintTransactionHash: HASH,
  createdAt: '2026-04-02T10:00:00.000Z', mintedAt: '2026-04-02T11:00:00.000Z',
  stationCode: '00RJ24MC0010', scoreThreshold: 70, periodStart: '2026-03-01T00:00:00.000Z', periodEnd: '2026-04-01T00:00:00.000Z',
};
const pagina = (certificates: unknown[], unreadable: unknown[] = [], nextBefore: number | null = null) => ({ certificates, unreadable, nextBefore });
const erro = (status: number, data?: unknown) => Object.assign(new Error(String(status)), { response: { status, data } });

function montar(rota: string) {
  return render(<MemoryRouter initialEntries={[rota]}><Routes><Route path="/v2/certificado/:paymentId?" element={<TelaCertificado />} /></Routes></MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  usePrefs.setState({ idioma: 'pt' });
  rotas.meus.mockResolvedValue(pagina([CERT]));
  rotas.doPagamento.mockResolvedValue(CERT);
});

describe('certificate detail', () => {
  it('renders the minted certificate from its metadata and ledger record', async () => {
    montar('/v2/certificado/41');
    const placa = await screen.findByRole('group', { name: /Certificado do período: 00RJ24MC0010 2026/ });
    expect(rotas.doPagamento).toHaveBeenCalledWith(41);
    expect(within(placa).getByText('NFT')).toBeInTheDocument();
    expect(within(placa).getByText('2026 · #2')).toBeInTheDocument();
    expect(within(placa).getByText('82 / 100 · limiar 70')).toBeInTheDocument();
    // Exact amount from tinybar, in the reader's language
    expect(within(placa).getByText('2,00000001 HBAR · testnet')).toBeInTheDocument();
    expect(within(placa).getByText(/HIP-412 · ipfs:\/\/bafymeta · ID on-chain 0/)).toBeInTheDocument();
    expect(screen.getByText('Emitido')).toBeInTheDocument();
    expect(screen.getByText('HIP412@2.0.0')).toBeInTheDocument();
    expect(screen.getByText('Resultado')).toBeInTheDocument();
    expect(screen.getByText('Pago ao produtor')).toBeInTheDocument();
  });

  // Lacuna 7: people read labels and formatted values; raw keys and ledger ids stay in a collapsed technical section
  it('shows the properties with translated labels and formatted values, technical ids folded away', async () => {
    montar('/v2/certificado/41');
    await screen.findByText('Emitido');
    const corpo = document.body.textContent ?? '';
    for (const chave of ['amountTinybar', 'releaseTransactionHash', 'releaseTransactionId', 'onchainAgreementId', 'producerAddress', 'auditHash', 'trait_type']) {
      expect(corpo, chave).not.toContain(chave);
    }
    const valor = screen.getByText('Valor pago').closest('div')!;
    expect(valor).toHaveTextContent('2,00000001 HBAR');
    expect(screen.getAllByText('Score').map(e => e.closest('div')!).find(d => d.closest('.cert-campos'))!).toHaveTextContent('82 / 100');
    expect(screen.getByText('Certificado PSA da W.A.T.A.: acordo 0, período 2')).toBeInTheDocument();
    // The producer address is shortened, with a copy button
    const produtor = screen.getAllByText('Produtor').map(e => e.closest('div')!).find(d => d.querySelector('.hash'))!;
    expect(produtor).toHaveTextContent('0x742d35…f9ba2a');
    expect(within(produtor).getByRole('button', { name: /Copiar/ })).toBeInTheDocument();
    // Ledger references and the English text recorded in the NFT live in closed technical sections
    const tecnicos = [...document.querySelectorAll('details.cert-tecnico')] as HTMLDetailsElement[];
    expect(tecnicos.length).toBe(2);
    expect(tecnicos.every(d => !d.open)).toBe(true);
    const dentro = tecnicos.map(d => d.textContent).join(' ');
    expect(dentro).toContain('Transação de pagamento (hash)');
    expect(dentro).toContain('W.A.T.A. PSA certificate - agreement 17, period 2');
    expect(dentro).toContain('0.0.6000');
  });

  it('shows the producer delivery card only to the producer of a minted certificate', async () => {
    montar('/v2/certificado/41');
    expect(await screen.findByRole('region', { name: 'entrega' })).toHaveTextContent('entrega 5');
  });

  it('links to HashScan testnet only from verified ids, in a new tab', async () => {
    montar('/v2/certificado/41');
    await screen.findByText('Emitido');
    const links = screen.getAllByRole('link').map(a => a.getAttribute('href')).filter(h => h?.startsWith('http'));
    expect(links).toEqual([
      'https://hashscan.io/testnet/token/0.0.5000/12',
      'https://hashscan.io/testnet/token/0.0.5000',
      `https://hashscan.io/testnet/transaction/${HASH}`,
      `https://hashscan.io/testnet/transaction/${HASH}`,
    ]);
    for (const a of screen.getAllByRole('link', { name: /abre em nova aba/ })) {
      expect(a).toHaveAttribute('target', '_blank');
      expect(a).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });

  it('builds no link from malformed ids and does not claim an NFT', async () => {
    rotas.doPagamento.mockResolvedValue({ ...CERT, tokenId: 'https://evil.example', serialNumber: 12, mintTransactionHash: 'zz', metadata: { ...METADATA, properties: { ...METADATA.properties, releaseTransactionId: 'x', releaseTransactionHash: 'y' } } });
    montar('/v2/certificado/41');
    await screen.findByText('Emitido');
    expect(screen.queryAllByRole('link').filter(a => a.getAttribute('href')?.startsWith('http'))).toEqual([]);
    expect(screen.getByRole('group', { name: /Não emitido/ })).toBeInTheDocument();
    expect(screen.getByText(/nenhum NFT é afirmado/)).toBeInTheDocument();
  });

  it('shows a scheduled certificate as not issued, with dashes for what does not exist yet', async () => {
    rotas.doPagamento.mockResolvedValue({ ...CERT, status: 'scheduled', serialNumber: null, mintTransactionHash: null, mintedAt: null, stationCode: null, scoreThreshold: null, periodStart: null });
    montar('/v2/certificado/41');
    const placa = await screen.findByRole('group', { name: /Não emitido/ });
    expect(within(placa).getAllByText('Não emitido').length).toBeGreaterThan(0);
    expect(within(placa).getByText('#2')).toBeInTheDocument();
    expect(within(placa).getByText('82 / 100')).toBeInTheDocument();
    expect(screen.getByText('Aguardando assinaturas')).toBeInTheDocument();
    expect(screen.getByText(/2 de 3 assinaturas/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /#12/ })).toBeNull();
  });

  it('says the payment has no certificate yet', async () => {
    rotas.doPagamento.mockRejectedValue(erro(404, { success: false, data: { code: 'NOT_ISSUED' } }));
    montar('/v2/certificado/41');
    expect(await screen.findByText('Este pagamento ainda não tem certificado')).toBeInTheDocument();
  });

  it('treats a hidden or missing payment as not found', async () => {
    rotas.doPagamento.mockRejectedValue(erro(404, { success: false, data: { code: 'NOT_FOUND' } }));
    montar('/v2/certificado/41');
    expect(await screen.findByText('Certificado não encontrado')).toBeInTheDocument();
  });

  it('rejects a non-numeric id without calling the API', async () => {
    montar('/v2/certificado/abc');
    expect(await screen.findByText('Certificado não encontrado')).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
  });

  it('refuses an answer for another payment', async () => {
    rotas.doPagamento.mockResolvedValue({ ...CERT, paymentId: 99 });
    montar('/v2/certificado/41');
    expect(await screen.findByText('Não deu para carregar o certificado')).toBeInTheDocument();
    expect(console.error).toHaveBeenCalled();
  });

  it('reports a server error and retries on request', async () => {
    rotas.doPagamento.mockRejectedValueOnce(erro(500, { success: false }));
    montar('/v2/certificado/41');
    fireEvent.click(await screen.findByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText('Emitido')).toBeInTheDocument();
    expect(rotas.doPagamento).toHaveBeenCalledTimes(2);
  });

  it('speaks English', async () => {
    usePrefs.setState({ idioma: 'en' });
    montar('/v2/certificado/41');
    const placa = await screen.findByRole('group', { name: /Period certificate/ });
    expect(within(placa).getByText('2.00000001 HBAR · testnet')).toBeInTheDocument();
    expect(screen.getByText('Minted')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'View on HashScan (opens in a new tab)' }).length).toBe(1);
    expect(screen.getByRole('link', { name: 'View the payment transaction on HashScan (opens in a new tab)' })).toBeInTheDocument();
    expect(screen.getByText('W.A.T.A. PSA certificate: agreement 0, period 2')).toBeInTheDocument();
    expect(screen.getByText('Amount paid')).toBeInTheDocument();
  });
});

describe('certificate detail, access and integrity', () => {
  it('asks a party with an unproven wallet to link it by signature, without calling it a missing payment', async () => {
    rotas.doPagamento.mockRejectedValue(erro(403, { success: false, data: { code: 'ADDRESS_NOT_VERIFIED' } }));
    montar('/v2/certificado/41');
    expect(await screen.findByText('Carteira ainda não comprovada')).toBeInTheDocument();
    expect(screen.queryByText('Certificado não encontrado')).toBeNull();
    expect(screen.queryByRole('group', { name: /Certificado do período/ })).toBeNull();
  });

  it('shows a record that failed its integrity check as such, with no plate', async () => {
    rotas.doPagamento.mockRejectedValue(erro(500, { success: false, data: { code: 'INTEGRITY_FAILED' } }));
    montar('/v2/certificado/41');
    expect(await screen.findByText('Registro do certificado não confere')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /Certificado do período/ })).toBeNull();
  });

  it('states where the plate data comes from without claiming the IPFS content was checked', async () => {
    montar('/v2/certificado/41');
    await screen.findByRole('group', { name: /Certificado do período/ });
    const nota = screen.getByText(/^Dados da placa:/);
    expect(nota.textContent).not.toMatch(/fixados no IPFS/);
    expect(nota.textContent).toMatch(/registrados no backend/);
    expect(nota.textContent).toMatch(/cujo conteúdo esta tela não lê/);
    expect(screen.getByText(/carrega o ponteiro de metadados/)).toBeInTheDocument();
  });

  it('says the same in English', async () => {
    usePrefs.setState({ idioma: 'en' });
    montar('/v2/certificado/41');
    await screen.findByRole('group', { name: /Period certificate/ });
    const nota = screen.getByText(/^Plate data:/);
    expect(nota.textContent).not.toMatch(/pinned on IPFS/);
    expect(nota.textContent).toMatch(/whose content this screen does not read/);
  });
});

describe('certificate list', () => {
  beforeEach(() => { usuario = PROVADO; });

  it('does not ask the server when the wallet is not proven: the answer is known (403)', async () => {
    usuario = { role: 'PRODUCER', address: '0x742d35cc6639c0532feb217f5e4b9af48bf9ba2a', addressVerified: false };
    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => {});
    montar('/v2/certificado');
    expect(await screen.findByText('Carteira ainda não comprovada')).toBeInTheDocument();
    expect(rotas.meus).not.toHaveBeenCalled();
    expect(erroConsole).not.toHaveBeenCalled();
    erroConsole.mockRestore();
  });

  it('lists for a manager, who sees every certificate without a linked wallet', async () => {
    usuario = { role: 'MANAGER', addressVerified: false };
    rotas.meus.mockResolvedValue(pagina([CERT]));
    montar('/v2/certificado');
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(rotas.meus).toHaveBeenCalledTimes(1);
  });

  it('lists the certificates with keyboard-reachable links to each one', async () => {
    rotas.meus.mockResolvedValue(pagina([CERT, { ...CERT, id: 6, paymentId: 42, status: 'prepared', tokenId: null, serialNumber: null, metadata: {} }]));
    montar('/v2/certificado');
    const tabela = await screen.findByRole('table');
    expect(within(tabela).getByRole('link', { name: 'Pagamento 41' })).toHaveAttribute('href', '/v2/certificado/41');
    expect(within(tabela).getByRole('link', { name: 'Pagamento 42' })).toHaveAttribute('href', '/v2/certificado/42');
    expect(within(tabela).getByText('0.0.5000 #12')).toBeInTheDocument();
    expect(within(tabela).getByText('Preparado')).toBeInTheDocument();
    expect(rotas.doPagamento).not.toHaveBeenCalled();
  });

  it('opens a certificate from its row', async () => {
    montar('/v2/certificado');
    const tabela = await screen.findByRole('table');
    fireEvent.click(within(tabela).getByText('Emitido'));
    expect(await screen.findByRole('group', { name: /Certificado do período/ })).toBeInTheDocument();
  });

  it('shows an empty state with no made-up rows', async () => {
    rotas.meus.mockResolvedValue(pagina([]));
    montar('/v2/certificado');
    expect(await screen.findByText('Nenhum certificado ainda')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('tells a backend without the route from a failure', async () => {
    rotas.meus.mockRejectedValue(erro(404, '<html>Cannot GET</html>'));
    montar('/v2/certificado');
    expect(await screen.findByText('Leitura de certificados indisponível')).toBeInTheDocument();
  });

  it('reports a failure and retries', async () => {
    rotas.meus.mockRejectedValueOnce(erro(500, { success: false }));
    montar('/v2/certificado');
    fireEvent.click(await screen.findByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  it('refuses a malformed answer instead of showing an empty list', async () => {
    get.mockResolvedValueOnce({ data: { success: true, data: { certificates: [] } } });
    montar('/v2/certificado');
    expect(await screen.findByText('Não deu para carregar os certificados')).toBeInTheDocument();
  });

  it('asks a party with an unproven wallet to link it by signature when the server refuses (stale session)', async () => {
    rotas.meus.mockRejectedValue(erro(403, { success: false, data: { code: 'ADDRESS_NOT_VERIFIED' } }));
    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => {});
    montar('/v2/certificado');
    expect(await screen.findByText('Carteira ainda não comprovada')).toBeInTheDocument();
    expect(screen.queryByText('Nenhum certificado ainda')).toBeNull();
    // An expected refusal is shown, not logged as a failure
    expect(erroConsole).not.toHaveBeenCalled();
    erroConsole.mockRestore();
  });

  it('names the rows that failed their integrity check and still lists the others', async () => {
    rotas.meus.mockResolvedValue(pagina([CERT], [{ id: 9, paymentId: 77, agreementId: 17 }]));
    montar('/v2/certificado');
    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent('1 certificado(s) não puderam ser exibidos.');
    expect(aviso).toHaveTextContent('pagamentos #77');
    expect(within(screen.getByRole('table')).getByRole('link', { name: 'Pagamento 41' })).toBeInTheDocument();
  });

  it('does not call a page of only unreadable rows empty', async () => {
    rotas.meus.mockResolvedValue(pagina([], [{ id: 9, paymentId: 77, agreementId: 17 }]));
    montar('/v2/certificado');
    expect(await screen.findByRole('alert')).toHaveTextContent('#77');
    expect(screen.queryByText('Nenhum certificado ainda')).toBeNull();
  });

  it('loads the next page from the cursor and keeps the list when it fails', async () => {
    const outro = { ...CERT, id: 4, paymentId: 40 };
    rotas.meus.mockImplementation(async (antes: number | null) => (antes == null ? pagina([CERT], [], 5) : pagina([outro])));
    rotas.meus.mockImplementationOnce(async () => pagina([CERT], [], 5)).mockImplementationOnce(async () => { throw erro(500, { success: false }); });
    montar('/v2/certificado');
    fireEvent.click(await screen.findByRole('button', { name: 'Carregar mais' }));
    expect(await screen.findByText(/Não deu para carregar a próxima página/)).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByRole('link', { name: 'Pagamento 41' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('link', { name: 'Pagamento 40' })).toBeInTheDocument();
    expect(rotas.meus).toHaveBeenLastCalledWith(5);
    expect(screen.getAllByRole('link', { name: /^Pagamento/ })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Carregar mais' })).toBeNull();
  });

  it('refuses the old bare-array answer and rows without ids', async () => {
    get.mockResolvedValueOnce({ data: { success: true, data: [CERT] } });
    montar('/v2/certificado');
    expect(await screen.findByText('Não deu para carregar os certificados')).toBeInTheDocument();
  });
});
