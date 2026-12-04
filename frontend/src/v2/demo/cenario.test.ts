import { describe, expect, it } from 'vitest';
import { montarCenario } from './cenario';

describe('demo scenario', () => {
  it('reads like an escrow v3.2 agreement: a period count the opened periods fit in', async () => {
    const c = await montarCenario(Date.parse('2026-11-20T12:00:00Z'));
    for (const [id, saldo] of Object.entries(c.saldo)) {
      expect(Number.isInteger(saldo.periodCount), `agreement ${id}`).toBe(true);
      expect(saldo.periodCount).toBeGreaterThanOrEqual(1);
      expect(saldo.periodCount).toBeLessThanOrEqual(1000);
      // Every period the scenario shows was opened on the contract, and none beyond the count
      expect(saldo.periodsOpened).toBe((c.periodos[Number(id)] ?? []).length);
      expect(saldo.periodsOpened as number).toBeLessThanOrEqual(saldo.periodCount as number);
    }
  });
});
