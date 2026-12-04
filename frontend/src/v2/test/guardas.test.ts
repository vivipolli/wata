/* Source guards: patterns that already caused defects fail the build if they come back. */
import { describe, expect, it } from 'vitest';

const FONTES = import.meta.glob('/src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const codigo = Object.entries(FONTES).filter(([f]) => !/\.test\.tsx?$/.test(f));

describe('source guards', () => {
  it('sees the source tree', () => {
    expect(codigo.length).toBeGreaterThan(50);
  });

  // Raw HTML is allowed only where it was reviewed: static icon markup, with any label escaped.
  it('uses dangerouslySetInnerHTML only in reviewed files', () => {
    const REVISADOS = ['/src/v2/ds/Icone.tsx'];
    const usos = codigo.filter(([, s]) => s.includes('dangerouslySetInnerHTML')).map(([f]) => f);
    expect(usos.filter(f => !REVISADOS.includes(f))).toEqual([]);
  });

  // Responses of the auth service carry access and refresh tokens; they must never be printed.
  it('never logs a whole API response', () => {
    const achados = codigo.flatMap(([f, s]) =>
      [...s.matchAll(/console\.(log|info|debug|warn|error)\([^)]*response\.data\b(?!\?\.error|\.error)/g)].map(m => `${f}: ${m[0]}`));
    expect(achados).toEqual([]);
  });

  // The manager role is granted by script, never chosen in a form.
  it('never offers the manager role in a form', () => {
    const achados = codigo.filter(([, s]) => /<option[^>]*(USER_ROLES\.MANAGER|['"]MANAGER['"])/.test(s)).map(([f]) => f);
    expect(achados).toEqual([]);
  });

  // Actions the server's account signs and pays go out only from a screen that renders the paid confirmation
  // (what happens, who pays, estimated cost). A new caller without it would send a paid transaction on one click.
  it('sends paid manager actions only from screens with the paid confirmation', () => {
    const PAGAS = /\b(liberarPagamento|reprocessarPagamento|prepararCertificado|calcularNota)\(/;
    const DEFINICOES = ['/src/v2/dados/gestao.ts', '/src/v2/dados/emissao.ts'];
    const achados = codigo.filter(([f, s]) => !DEFINICOES.includes(f) && PAGAS.test(s) && !s.includes('<ConfirmarPaga')).map(([f]) => f);
    expect(codigo.filter(([f, s]) => !DEFINICOES.includes(f) && PAGAS.test(s)).length).toBeGreaterThan(1);
    expect(achados).toEqual([]);
  });

  // Every paid action shown on screen has an estimate with its source in dados/custos.ts
  it('estimates the cost of every paid confirmation from the cost table', () => {
    const usos = codigo.flatMap(([, s]) => [...s.matchAll(/<ConfirmarPaga[^>]*?acao="(\w+)"/gs)].map(m => m[1]));
    const custos = FONTES['/src/v2/dados/custos.ts'];
    expect(usos.length).toBeGreaterThan(2);
    expect(usos.filter(a => !new RegExp(`\\n  ${a}: \\{ estimado:`).test(custos))).toEqual([]);
  });
});
