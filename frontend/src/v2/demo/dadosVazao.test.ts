/* The discharge shown in the demo is a snapshot of the ANA public service with its provenance, and it is context
 * only: nothing of it enters the score rule or the scenario of station IM0010. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FONTE_QUALIDADE_MC0010, FONTE_VAZAO, QUALIDADE_MC0010, VAZAO_GALDINOPOLIS } from './dadosVazao';
import { ANOS_IM0010 } from './dadosInea';

describe('discharge snapshot', () => {
  it('records where every value comes from', () => {
    expect(FONTE_VAZAO.orgao).toBe('ANA');
    expect(FONTE_VAZAO.estacao).toMatchObject({ codigo: '59125000', rio: 'RIO MACAÉ' });
    expect(FONTE_VAZAO.unidade).toBe('m3/s');
    expect(FONTE_VAZAO.urlSerie).toContain('codEstacao=59125000');
    expect(FONTE_VAZAO.urlSerie).toContain('tipoDados=3');
    expect(FONTE_VAZAO.acessadoEm).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(FONTE_QUALIDADE_MC0010.xlsxSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(FONTE_QUALIDADE_MC0010.estacao.codigo).toBe('MC0010');
  });

  it('holds 72 consecutive monthly means, 2015-01 to 2020-12, all at the consolidated level', () => {
    expect(VAZAO_GALDINOPOLIS).toHaveLength(72);
    VAZAO_GALDINOPOLIS.forEach((v, i) => {
      expect(v.mes).toBe(`${2015 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
      expect(v.consistencia).toBe(2);
      expect(v.media).toBeGreaterThan(0);
      expect(v.minima).toBeLessThanOrEqual(v.media);
      expect(v.maxima).toBeGreaterThanOrEqual(v.media);
    });
  });

  it('keeps the INEA MC0010 quality inside the discharge period and never mixes it with IM0010', () => {
    expect(QUALIDADE_MC0010.length).toBeGreaterThan(0);
    for (const q of QUALIDADE_MC0010) {
      expect(q.estacao).toMatch(/MC0010$/);
      expect(q.data >= '2015-01-01' && q.data <= '2020-12-31').toBe(true);
    }
    expect(JSON.stringify(ANOS_IM0010)).not.toContain('MC0010');
    expect(JSON.stringify(ANOS_IM0010)).not.toContain('59125000');
  });

  it('is context only: the score rule does not read it', () => {
    // vitest runs from frontend/
    const regra = readFileSync(resolve(process.cwd(), '../backend/src/score/rules/pilot-v1.ts'), 'utf8');
    expect(regra).not.toMatch(/vaz[aã]o|discharge|flow/i);
  });
});
