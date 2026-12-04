/* Guard: session tokens never go back to web storage (audit 2026-11-20). The access token lives in memory
 * (services/sessao.ts) and the refresh token in an HttpOnly cookie; any script on the page can read
 * localStorage and sessionStorage. */
import { describe, expect, it } from 'vitest';

const FONTES = import.meta.glob('/src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const GRAVA_TOKEN = /(localStorage|sessionStorage)\s*\.\s*setItem\s*\([^)]*(token|jwt|refresh)/i;

export function gravacoesDeToken(fontes: Record<string, string>): string[] {
  return Object.entries(fontes)
    .filter(([caminho]) => !/\.test\.tsx?$/.test(caminho))
    .flatMap(([caminho, texto]) => texto.split('\n').map((linha, i) => ({ caminho, linha, n: i + 1 })))
    .filter(({ linha }) => GRAVA_TOKEN.test(linha))
    .map(({ caminho, n }) => `${caminho}:${n}`);
}

describe('session tokens stay out of web storage', () => {
  it('no source file writes a token to localStorage or sessionStorage', () => {
    expect(gravacoesDeToken(FONTES)).toEqual([]);
  });

  it('recognizes such a write', () => {
    expect(gravacoesDeToken({ '/src/a.ts': "localStorage.setItem('wata_token', t)" })).toEqual(['/src/a.ts:1']);
    expect(gravacoesDeToken({ '/src/a.ts': "localStorage.setItem('wata.app.idioma', 'pt')" })).toEqual([]);
  });
});
