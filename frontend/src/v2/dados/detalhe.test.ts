import { describe, expect, it } from 'vitest';
import { montarPeriodos, scoreOnchain, situacaoDoErroSaldo, type LoteApi, type PagamentoApi } from './detalhe';

const erro = (status: number) => ({ response: { status } });

describe('situacaoDoErroSaldo', () => {
  it('maps each balance route status to its own state', () => {
    expect(situacaoDoErroSaldo(erro(409))).toEqual({ tipo: 'naoVinculado' });
    expect(situacaoDoErroSaldo(erro(404))).toEqual({ tipo: 'indisponivel' });
    // Missing route: the default HTML 404 page. Missing agreement: the route's JSON error.
    expect(situacaoDoErroSaldo({ response: { status: 404, data: '<pre>Cannot GET /api/agreements/1/balance</pre>' } })).toEqual({ tipo: 'indisponivel' });
    expect(situacaoDoErroSaldo({ response: { status: 404, data: { success: false, error: 'Agreement not found' } } })).toEqual({ tipo: 'naoEncontrado' });
    expect(situacaoDoErroSaldo(erro(403))).toEqual({ tipo: 'semPermissao' });
    expect(situacaoDoErroSaldo(erro(502))).toEqual({ tipo: 'erro' });
    expect(situacaoDoErroSaldo(new Error('network'))).toEqual({ tipo: 'erro' });
  });
});

describe('scoreOnchain', () => {
  it('turns the 0..1 batch score into the 0..100 on-chain scale', () => {
    expect(scoreOnchain(0.734)).toBe(73);
    expect(scoreOnchain(1.2)).toBe(100);
    expect(scoreOnchain(-0.1)).toBe(0);
    expect(scoreOnchain(null)).toBeNull();
    expect(scoreOnchain(Number.NaN)).toBeNull();
  });
});

const lote = (o: Partial<LoteApi>): LoteApi => ({ id: 1, agreement_id: 1, audit_hash: 'ab'.repeat(32), score: 0.8, validation_status: 'submitted', created_at: '2026-10-25T00:00:00Z', ...o });
const pag = (o: Partial<PagamentoApi>): PagamentoApi => ({ id: 1, agreement_id: 1, amount: '200000000', status: 'completed', created_at: '2026-10-26T00:00:00Z', ...o });

describe('montarPeriodos', () => {
  it('orders periods oldest first and joins each batch with its payment', () => {
    const ps = montarPeriodos(
      [lote({ id: 2, period_id: 2, period_start: '2025-01-01T00:00:00Z' }), lote({ id: 1, period_id: 1, period_start: '2024-01-01T00:00:00Z' })],
      [pag({ id: 9, batch_id: 2, onchain_state: 'Released' })], 'pt');
    expect(ps.map(p => p.chave)).toEqual(['1', '2']);
    expect(ps[1].pagamento?.id).toBe(9);
    expect(ps[1].estado).toBe('Released');
  });

  it('never claims a state it does not have', () => {
    const [enviado, pendente] = montarPeriodos(
      [lote({ id: 1, validation_status: 'submitted', period_start: '2024-01-01T00:00:00Z' }), lote({ id: 2, validation_status: 'pending', period_start: '2025-01-01T00:00:00Z' })], [], 'pt');
    // Submitted without a stored on-chain state: unknown, not "no batch yet"
    expect(enviado.estado).toBeNull();
    expect(pendente.estado).toBe('None');
  });

  it('ignores an on-chain state outside the contract states', () => {
    const [p] = montarPeriodos([lote({ id: 1 })], [pag({ batch_id: 1, onchain_state: 'Paid' })], 'pt');
    expect(p.estado).toBeNull();
  });

  it('falls back to the period id when the payment has no batch id', () => {
    const [p] = montarPeriodos([lote({ id: 5, period_id: 7 })], [pag({ batch_id: null, period_id: 7, onchain_state: 'Approved' })], 'en');
    expect(p.estado).toBe('Approved');
  });
});
