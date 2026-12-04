import { describe, expect, it } from 'vitest';
import { hbarParaTinybar, tinybarParaWeibar, WEIBAR_POR_TINYBAR } from './unidades';

describe('hbarParaTinybar', () => {
  it('converts whole and fractional HBAR exactly, in each language', () => {
    expect(hbarParaTinybar('1', 'pt')).toEqual({ ok: true, tinybar: '100000000' });
    expect(hbarParaTinybar('12,5', 'pt')).toEqual({ ok: true, tinybar: '1250000000' });
    expect(hbarParaTinybar('12.5', 'en')).toEqual({ ok: true, tinybar: '1250000000' });
    expect(hbarParaTinybar(' 0,00000001 ', 'pt')).toEqual({ ok: true, tinybar: '1' });
  });

  it('keeps amounts a float cannot hold', () => {
    // 0.1 + 0.2 style errors and values beyond 2^53 tinybar stay exact
    expect(hbarParaTinybar('0.3', 'en')).toEqual({ ok: true, tinybar: '30000000' });
    expect(hbarParaTinybar('92233720368.54775807', 'en')).toEqual({ ok: true, tinybar: '9223372036854775807' });
    expect(hbarParaTinybar('123456789012345678901,12345678', 'pt')).toEqual({ ok: true, tinybar: '12345678901234567890112345678' });
  });

  it('refuses more than 8 decimal places instead of rounding', () => {
    expect(hbarParaTinybar('1,000000001', 'pt')).toEqual({ ok: false, erro: 'casas' });
  });

  it('refuses the other language separator and thousands grouping (ambiguous)', () => {
    expect(hbarParaTinybar('1.000', 'pt')).toEqual({ ok: false, erro: 'formato' });
    expect(hbarParaTinybar('1,000', 'en')).toEqual({ ok: false, erro: 'formato' });
    expect(hbarParaTinybar('1.000,5', 'pt')).toEqual({ ok: false, erro: 'formato' });
  });

  it('refuses empty, zero, negative and non-numeric input', () => {
    expect(hbarParaTinybar('  ', 'pt')).toEqual({ ok: false, erro: 'vazio' });
    expect(hbarParaTinybar('0', 'pt')).toEqual({ ok: false, erro: 'zero' });
    expect(hbarParaTinybar('0,00000000', 'pt')).toEqual({ ok: false, erro: 'zero' });
    expect(hbarParaTinybar('-1', 'pt')).toEqual({ ok: false, erro: 'formato' });
    expect(hbarParaTinybar('1e3', 'en')).toEqual({ ok: false, erro: 'formato' });
    expect(hbarParaTinybar(',5', 'pt')).toEqual({ ok: false, erro: 'formato' });
    expect(hbarParaTinybar('5,', 'pt')).toEqual({ ok: false, erro: 'formato' });
  });
});

describe('tinybarParaWeibar', () => {
  it('writes the relay value with 18 decimals: 1 tinybar = 10^10 weibar', () => {
    expect(WEIBAR_POR_TINYBAR).toBe(10n ** 10n);
    expect(tinybarParaWeibar('1')).toBe(10_000_000_000n);
    // 1 HBAR = 10^18 weibar
    expect(tinybarParaWeibar('100000000')).toBe(10n ** 18n);
    expect(tinybarParaWeibar('9223372036854775807')).toBe(9223372036854775807n * 10n ** 10n);
  });

  it('refuses anything that is not a positive tinybar integer string', () => {
    for (const v of ['0', '-1', '1.5', '', '01', ' 1']) expect(() => tinybarParaWeibar(v)).toThrow();
    expect(() => tinybarParaWeibar(1 as unknown as string)).toThrow();
  });
});
