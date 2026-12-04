/* HBAR amounts from tinybar (1 HBAR = 100,000,000 tinybar). The contract and the backend hand
 * amounts over as decimal strings; they are converted with string math, never through a float,
 * so values beyond 2^53 and fractional tinybar stay exact. */
import type { Idioma } from '../ds';

export const TINYBAR_POR_HBAR = 100_000_000n;
const CASAS = 8;

// Splits a non-negative integer tinybar string into whole HBAR and the 8-digit fraction.
// Returns null for anything that is not a plain non-negative integer string.
export function tinybarParaHbar(tinybar: string): { inteiro: string; fracao: string } | null {
  if (typeof tinybar !== 'string' || !/^\d+$/.test(tinybar)) return null;
  const v = BigInt(tinybar);
  return {
    inteiro: (v / TINYBAR_POR_HBAR).toString(),
    fracao: (v % TINYBAR_POR_HBAR).toString().padStart(CASAS, '0'),
  };
}

// Formats a tinybar amount as HBAR in the reader's language, keeping every significant digit.
export function formatarHbar(tinybar: string, idioma: Idioma): string | null {
  const p = tinybarParaHbar(tinybar);
  if (!p) return null;
  const milhar = idioma === 'en' ? ',' : '.';
  const decimal = idioma === 'en' ? '.' : ',';
  const inteiro = p.inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, milhar);
  const fracao = p.fracao.replace(/0+$/, '');
  return fracao ? `${inteiro}${decimal}${fracao}` : inteiro;
}
