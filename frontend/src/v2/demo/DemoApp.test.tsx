/* The demo page opens the real screens of each role on illustrative data and never reaches the network.
 * The browser's network primitives are replaced by spies before the demo loads: any request that left the
 * in-memory adapter or the simulated wallet would be recorded here, and the test fails on it. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The real wallet configuration starts the MetaMask SDK; the demo page must never load it
vi.mock('../../config/wagmi', () => { throw new Error('the demo loaded the real wallet configuration'); });
vi.mock('@metamask/sdk', () => { throw new Error('the demo loaded the MetaMask SDK'); });

// Spies standing in for the network, installed before the demo replaces them with its lock
const redeOriginal = { fetch: vi.fn(async (..._a: unknown[]) => { throw new Error('real fetch reached'); }), xhr: 0 };
window.fetch = redeOriginal.fetch as unknown as typeof fetch;
(window as unknown as { XMLHttpRequest: unknown }).XMLHttpRequest = class { constructor() { redeOriginal.xhr++; throw new Error('real XMLHttpRequest reached'); } };
window.localStorage.setItem('wata_token', 'sessao-real-de-outro-teste');

const { default: DemoApp } = await import('./DemoApp');
const { tentativasBloqueadas, gravacoesBloqueadas } = await import('./rede');
const { leiturasSemDados } = await import('./adaptador');
const { acoesAnunciadas } = await import('./acoes');
const { usePrefs } = await import('../ds');
const { default: apiClient } = await import('../../services/api');

const ultima = () => acoesAnunciadas()[acoesAnunciadas().length - 1];
type Papel = 'produtor' | 'financiador' | 'comite';
let erros: unknown[][] = [];

async function abrir(papel: Papel, tela: string) {
  window.history.replaceState({}, '', `/demo/${papel}${tela}`);
  const r = render(<DemoApp papel={papel} />);
  await screen.findByRole('heading', { level: 1 }, { timeout: 8000 });
  // Every read answers from memory; waiting for the loading states to end is enough
  await waitFor(() => expect(document.querySelector('[aria-busy="true"], .esqueleto')).toBeNull());
  return r;
}

beforeAll(() => {
  usePrefs.getState().setIdioma('pt');
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { erros.push(a); });
  // Router warnings (e.g. a nested <Routes> that can never match deeper) count as errors too
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { erros.push(a); });
});
afterAll(() => vi.restoreAllMocks());

const TELAS: Record<Papel, string[]> = {
  produtor: ['/v2/produtor', '/v2/acordos/1', '/v2/certificado', '/v2/certificado/1', '/v2/conta'],
  financiador: ['/v2/acordos', '/v2/acordos/1', '/v2/financiador', '/v2/depositar', '/v2/pagamentos', '/v2/certificado', '/v2/certificado/1', '/v2/conta'],
  comite: ['/v2/acordos', '/v2/acordos/1', '/v2/gestor', '/v2/operar/1', '/v2/operar/2', '/v2/administrar/1', '/v2/novo-acordo', '/v2/medicoes', '/v2/pagamentos', '/v2/emitir/1', '/v2/certificado', '/v2/certificado/1', '/v2/conta'],
};

describe('demo mode', () => {
  for (const papel of Object.keys(TELAS) as Papel[]) {
    for (const tela of TELAS[papel]) {
      it(`opens ${tela} of /demo/${papel} from memory only`, async () => {
        erros = [];
        const r = await abrir(papel, tela);
        expect(screen.getAllByText('Demonstração com dados ilustrativos').length).toBeGreaterThan(0);
        // No screen of the demo shows a role gate, an error or a failed load
        expect(screen.queryByText('Esta tela não é do seu papel')).toBeNull();
        expect(screen.queryByText(/Não deu para carregar|não respondeu/)).toBeNull();
        expect(leiturasSemDados()).toEqual([]);
        expect(erros.map(e => String(e[0]))).toEqual([]);
        r.unmount();
      });
    }
  }

  // The link that opens the demo keeps its address: /demo/<papel> shows the role's first screen in place
  for (const [papel, titulo] of [['produtor', 'Painel do produtor'], ['financiador', 'Acordos'], ['comite', 'Acordos']] as [Papel, string][]) {
    it(`opens /demo/${papel} on its first screen without changing the address`, async () => {
      erros = [];
      const r = await abrir(papel, '');
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(titulo);
      expect(erros.map(e => String(e[0]))).toEqual([]);
      expect(window.location.pathname).toBe(`/demo/${papel}`);
      r.unmount();
    });
  }
  it('sends an unknown demo path back to the demo address, not to a nested /v2 path', async () => {
    const r = await abrir('produtor', '/qualquer');
    expect(window.location.pathname).toBe('/demo/produtor');
    r.unmount();
  });

  it('never shows the testnet banner text or the staging wording', async () => {
    const r = await abrir('comite', '/v2/acordos');
    expect(document.body.textContent).not.toMatch(/Nova interface em construção|Hedera testnet:/);
    expect([...document.querySelectorAll('.chip-rede')].map(e => e.textContent)).not.toContain('testnet');
    r.unmount();
  });

  it('shows "nothing was sent" for a paid server action and starts the screen over', async () => {
    const r = await abrir('comite', '/v2/operar/1');
    fireEvent.change(screen.getByLabelText('De'), { target: { value: '2025-01-01' } });
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2025-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Calcular prévia' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Enviar ao contrato' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Enviar e pagar a taxa' }));
    const aviso = await screen.findByRole('dialog', { name: 'Demonstração: nada foi enviado' });
    expect(within(aviso).getByText(/enviaria a nota do período ao contrato de garantia/)).toBeInTheDocument();
    // Plain words for the committee reader: no contract function names in the text
    expect(aviso.textContent).not.toMatch(/submitBatch|createAgreement|\brelease\b/);
    expect(ultima()).toMatchObject({ tipo: 'nota', custo: 'nota' });
    fireEvent.click(within(aviso).getByRole('button', { name: 'Entendi, voltar à tela' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Enviar ao contrato' })).toBeNull();
    r.unmount();
  });

  it('a wallet signature is never sent: the deposit stops at the simulated wallet', async () => {
    const r = await abrir('financiador', '/v2/depositar');
    fireEvent.change(await screen.findByLabelText('Valor em HBAR'), { target: { value: '12,5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    const aviso = await screen.findByRole('dialog', { name: 'Demonstração: nada foi enviado' });
    expect(within(aviso).getByText(/12,5 HBAR/)).toBeInTheDocument();
    expect(ultima()).toMatchObject({ tipo: 'deposito', detalhe: { tinybar: '1250000000' } });
    r.unmount();
  });

  it('the committee decision is prepared and checked in the browser, then stops at the simulated wallet', async () => {
    const r = await abrir('comite', '/v2/gestor');
    fireEvent.click(await screen.findByRole('button', { name: 'Aprovar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    await screen.findByRole('dialog', { name: 'Demonstração: nada foi enviado' });
    expect(ultima()).toMatchObject({ tipo: 'decisaoAprovar' });
    r.unmount();
  });

  it('the committee sees a score below the threshold to reopen and a period already reopened, and the reopening stops at the simulated wallet', async () => {
    const r = await abrir('comite', '/v2/gestor');
    expect(await screen.findByText('Pode ser reaberto (1)')).toBeInTheDocument();
    expect(screen.getByText('Aguardando novo score (1)')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Calcular o novo score' })).toHaveAttribute('href', '/demo/comite/v2/operar/2?reabrir=1&de=2025-01-01&ate=2025-12-31');
    fireEvent.click(screen.getByRole('button', { name: 'Reabrir' }));
    fireEvent.change(screen.getByLabelText('Motivo da reabertura'), { target: { value: 'Medições de 2019 foram corrigidas pelo laboratório.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preparar reabertura' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    await screen.findByRole('dialog', { name: 'Demonstração: nada foi enviado' });
    expect(ultima()).toMatchObject({ tipo: 'reabertura' });
    r.unmount();
  });

  it('a link to another site is explained, not followed', async () => {
    const r = await abrir('produtor', '/v2/certificado/1');
    const externo = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="http"]')].find(a => new URL(a.href).origin !== window.location.origin);
    expect(externo).toBeDefined();
    await act(async () => { fireEvent.click(externo!); });
    await screen.findByRole('dialog', { name: 'Demonstração' });
    expect(ultima()).toMatchObject({ tipo: 'linkExterno' });
    r.unmount();
  });

  it('shows the ANA discharge beside the INEA MC0010 quality, labelled with its source, in both languages', async () => {
    const { VAZAO_GALDINOPOLIS, QUALIDADE_MC0010 } = await import('./dadosVazao');
    const r = await abrir('comite', '/v2/medicoes');
    const ctx = await screen.findByRole('region', { name: 'Contexto hidrológico' });
    expect(within(ctx).getByText('Vazão: ANA, estação 59125000 Galdinópolis, Rio Macaé, cerca de 7 km a montante do ponto INEA MC0010')).toBeInTheDocument();
    const jan = VAZAO_GALDINOPOLIS.find(v => v.mes === '2019-01')!;
    const linha = within(ctx).getByText('2019-01').closest('tr')!;
    expect(linha).toHaveTextContent(jan.media.toLocaleString('pt-BR', { maximumFractionDigits: 4 }));
    expect(ctx).toHaveTextContent('m³/s');
    expect(ctx).toHaveTextContent(/Acessado em \d{2}\/\d{2}\/\d{4}/);
    // One INEA MC0010 measurement of that year shows in its month
    const q = QUALIDADE_MC0010.find(x => x.data.startsWith('2019-') && x.parametro === 'TURBIDEZ')!;
    expect(within(ctx).getByText(q.data.slice(0, 7)).closest('tr')).toHaveTextContent(String(q.valor).replace('.', ','));
    act(() => usePrefs.getState().setIdioma('en'));
    const ctxEn = await screen.findByRole('region', { name: 'Hydrological context' });
    expect(within(ctxEn).getByText('Discharge: ANA, station 59125000 Galdinópolis, Rio Macaé, about 7 km upstream of the INEA point MC0010')).toBeInTheDocument();
    act(() => usePrefs.getState().setIdioma('pt'));
    r.unmount();
  });

  it('nothing reached the network and nothing of the demo was stored in the browser', async () => {
    expect(redeOriginal.fetch).not.toHaveBeenCalled();
    expect(redeOriginal.xhr).toBe(0);
    expect(tentativasBloqueadas()).toEqual([]);
    expect(gravacoesBloqueadas()).toEqual([]);
    const chaves = Object.keys(window.localStorage).filter(k => k !== 'wata_token');
    expect(chaves.every(k => k.startsWith('wata.app.'))).toBe(true);
    // The real session of this browser is left exactly as it was
    expect(window.localStorage.getItem('wata_token')).toBe('sessao-real-de-outro-teste');
  });

  it('the lock refuses the network even for code that skips the adapter', async () => {
    await expect(window.fetch('/api/agreements')).rejects.toThrow(/network access refused/);
    expect(() => new XMLHttpRequest()).toThrow(/network access refused/);
    // The API client itself, with any adapter but the demo's, could only reach the lock
    await expect(apiClient.get('/agreements', { adapter: 'xhr' })).rejects.toThrow();
    expect(tentativasBloqueadas().map(t => t.via)).toEqual(['fetch', 'XMLHttpRequest', 'XMLHttpRequest']);
    expect(redeOriginal.fetch).not.toHaveBeenCalled();
  });
});
