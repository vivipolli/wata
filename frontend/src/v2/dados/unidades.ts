/* Amount units of a deposit. The person types HBAR; the contract accounts in tinybar (8 decimals);
 * the wallet sends through the Hashio JSON-RPC relay, where the transaction value is written with
 * 18 decimals (weibar). Every conversion is integer string/BigInt math: a float never touches an
 * amount, so no tinybar is lost or invented. */
import type { Idioma } from '../ds';
import { TINYBAR_POR_HBAR } from './hbar';

const CASAS_TINYBAR = 8;

export type ErroValor = 'vazio' | 'formato' | 'casas' | 'zero';
export type LeituraValor = { ok: true; tinybar: string } | { ok: false; erro: ErroValor };

// Parses an HBAR amount typed in the reader's language into an exact tinybar decimal string.
// Only the language's own decimal separator is accepted (',' in PT-BR, '.' in EN) and no thousands
// grouping: "1.000" means one thousand in PT-BR and one in EN, so any ambiguous form is refused
// instead of guessed.
export function hbarParaTinybar(texto: string, idioma: Idioma): LeituraValor {
  const v = texto.trim();
  if (v === '') return { ok: false, erro: 'vazio' };
  const sep = idioma === 'en' ? '.' : ',';
  const m = new RegExp(`^(\\d+)(?:\\${sep}(\\d+))?$`).exec(v);
  if (!m) return { ok: false, erro: 'formato' };
  const fracao = m[2] ?? '';
  if (fracao.length > CASAS_TINYBAR) return { ok: false, erro: 'casas' };
  const tinybar = BigInt(m[1]) * TINYBAR_POR_HBAR + BigInt(fracao.padEnd(CASAS_TINYBAR, '0') || '0');
  if (tinybar === 0n) return { ok: false, erro: 'zero' };
  return { ok: true, tinybar: tinybar.toString() };
}

// Hedera docs, "Decimal Handling (8 vs. 18 Decimals)"
// (docs.hedera.com/hedera/core-concepts/smart-contracts/understanding-hederas-evm-differences-and-compatibility/for-evm-developers-migrating-to-hedera/decimal-handling-8-vs.-18-decimals):
// "For compatibility with EVM tooling, `msg.value` in JSON-RPC Relay represents HBAR with 18 decimal
// places." and "Within the EVM environment, HBAR maintains 8 decimal places", with the helper note
// "1 tinybar = 10^10 weibar". The wallet therefore sends tinybar x 10^10 and the contract receives
// msg.value in tinybar, the amount the backend prepared.
export const WEIBAR_POR_TINYBAR = 10_000_000_000n;

// The only tinybar -> transaction value conversion of the deposit flow.
export function tinybarParaWeibar(tinybar: string): bigint {
  if (typeof tinybar !== 'string' || !/^[1-9]\d*$/.test(tinybar)) {
    throw new Error('tinybar must be a positive integer decimal string');
  }
  return BigInt(tinybar) * WEIBAR_POR_TINYBAR;
}
