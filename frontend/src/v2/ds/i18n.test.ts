import { describe, expect, it, vi } from 'vitest';
import { traduzir, type Chave } from './i18n';
import fonteApp from './i18n.ts?raw';
import fonteGestao from './i18n-gestao.ts?raw';

const fonte = `${fonteApp}\n${fonteGestao}`;

describe('translations', () => {
  it('fills every occurrence of a placeholder', () => {
    const s = traduzir('pt', 'painelProd.saqueOutroEndereco', { endereco: '0xAAA', cadastrado: '0xBBB' });
    expect(s).not.toMatch(/\{\w+\}/);
    expect(s.split('0xAAA')).toHaveLength(3);
  });

  it('reports a key missing from the dictionary instead of showing it silently', () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(traduzir('pt', 'nao.existe' as Chave)).toBe('nao.existe');
    expect(erro).toHaveBeenCalledWith('Missing translation key: nao.existe');
    erro.mockRestore();
  });

  // The gallery is a dev-only tool: its strings must not ride in the production dictionary.
  it('keeps gallery strings out of the production dictionary', () => {
    expect(fonte.match(/^ {2}'galeria\./gm) ?? []).toEqual([]);
  });

  // PT and EN of the same key take the same values: a placeholder only in one language reaches the screen raw.
  it('uses the same placeholders in PT and EN, each filled', () => {
    const pares = [...fonte.matchAll(/^ {2}'([^']+)': \{ pt: '((?:[^'\\]|\\.)*)', en: '((?:[^'\\]|\\.)*)' \},$/gm)];
    expect(pares.length).toBeGreaterThan(400);
    const vars = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort().join(',');
    expect(pares.filter(([, , pt, en]) => vars(pt) !== vars(en)).map(([, k]) => k)).toEqual([]);
  });

  it('refuses a key defined twice across the dictionaries', async () => {
    const { registrarTextos } = await import('./i18n');
    expect(() => registrarTextos({ 'comum.testnet': { pt: 'x', en: 'x' } })).toThrow('Translation key defined twice: comum.testnet');
    const app = new Set([...fonteApp.matchAll(/^ {2}'([^']+)':/gm)].map(m => m[1]));
    expect([...fonteGestao.matchAll(/^ {2}'([^']+)':/gm)].map(m => m[1]).filter(k => app.has(k))).toEqual([]);
  });

  // Keys of the on-demand dictionary exist only after a lazy screen loads; a main-chunk file using one would show it raw.
  it('uses on-demand strings only in the screens that load them', () => {
    const FONTES = import.meta.glob('/src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const gestao = [...fonteGestao.matchAll(/^ {2}'([^']+)':/gm)].map(m => m[1]);
    // gestaoComum: its paid confirmation and cost are rendered only by those screens; Saque uses only main-chunk keys
    const PODEM = ['NovoAcordo', 'OperarAcordo', 'Medicoes', 'Pagamentos', 'EmitirCertificado', 'Conta', 'AdministrarAcordo', 'AssociarToken', 'gestaoComum'].map(n => `/src/v2/telas/${n}.tsx`);
    const achados = Object.entries(FONTES).filter(([f]) => !/\.test\.tsx?$/.test(f) && !PODEM.includes(f) && !/\/ds\/i18n(-gestao)?\.ts$/.test(f))
      .flatMap(([f, s]) => gestao.filter(k => s.includes(`'${k}'`)).map(k => `${f}: ${k}`));
    expect(achados).toEqual([]);
    for (const f of PODEM.filter(f => !f.endsWith('gestaoComum.tsx'))) expect(FONTES[f], f).toContain("import '../ds/i18n-gestao';");
  });
});
