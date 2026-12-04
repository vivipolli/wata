import { describe, expect, it } from 'vitest';
import { formatarHbar, tinybarParaHbar } from './hbar';

describe('tinybarParaHbar', () => {
  it('splits whole HBAR and the 8-digit fraction', () => {
    expect(tinybarParaHbar('600000000')).toEqual({ inteiro: '6', fracao: '00000000' });
    expect(tinybarParaHbar('1')).toEqual({ inteiro: '0', fracao: '00000001' });
    expect(tinybarParaHbar('0')).toEqual({ inteiro: '0', fracao: '00000000' });
  });

  it('stays exact beyond 2^53', () => {
    // 2^64 - 1 tinybar: a float would round this
    expect(tinybarParaHbar('18446744073709551615')).toEqual({ inteiro: '184467440737', fracao: '09551615' });
  });

  it('rejects anything that is not a non-negative integer string', () => {
    for (const v of ['', '-1', '1.5', '1e8', ' 1', 'abc', '0x10']) expect(tinybarParaHbar(v)).toBeNull();
    expect(tinybarParaHbar(100 as unknown as string)).toBeNull();
  });
});

describe('formatarHbar', () => {
  it('formats in PT-BR and EN without losing fractional tinybar', () => {
    expect(formatarHbar('200000000', 'pt')).toBe('2');
    expect(formatarHbar('150000001', 'pt')).toBe('1,50000001');
    expect(formatarHbar('150000001', 'en')).toBe('1.50000001');
    expect(formatarHbar('123456789000000000', 'pt')).toBe('1.234.567.890');
    expect(formatarHbar('123456789000000000', 'en')).toBe('1,234,567,890');
  });

  it('keeps every digit of a huge amount', () => {
    expect(formatarHbar('18446744073709551615', 'en')).toBe('184,467,440,737.09551615');
  });

  it('returns null for an invalid amount instead of guessing', () => {
    expect(formatarHbar('1.5', 'pt')).toBeNull();
  });
});
