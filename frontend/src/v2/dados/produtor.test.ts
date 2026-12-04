import { describe, expect, it, vi } from 'vitest';

const get = vi.fn();
vi.mock('../../services/api', () => ({ default: { get } }));

const { agruparMedicoes, clienteProdutor, dominioDe, montarLinhas, pagamentoLiberado, situacaoDoErroPeriodos, validarPeriodos } = await import('./produtor');

const HASH = 'ab'.repeat(32);
const base = { agreementId: 1, onchainId: 0, unit: 'tinybar', source: 'mirror-node', readAt: '2026-10-31T22:00:00Z', truncated: false, periods: [],
  pendingWithdrawal: { address: '0xabc0000000000000000000000000000000000001', amount: '0', matchesRegistered: true } };
const periodo = (o: Record<string, unknown> = {}) => ({ periodId: 1, batch: { id: 1, periodStart: '2016-01-01T00:00:00Z' }, state: 'Released', score: 80, scoreVersion: 1, auditHash: HASH, approvalDeadline: null, ...o });
const erro = (status: number, data: unknown) => Object.assign(new Error(String(status)), { response: { status, data } });

describe('validarPeriodos', () => {
  it('accepts the contract of the periods route', () => {
    const d = { ...base, periods: [periodo(), periodo({ periodId: 2, batch: null }), periodo({ periodId: 3, batch: { id: 4, periodStart: null } })],
      pendingWithdrawal: { address: '0xabc0000000000000000000000000000000000001', amount: '123456789012345678901234567890', matchesRegistered: false } };
    expect(validarPeriodos(d)).toBe(d);
  });

  it.each([
    ['an unknown state', { periods: [periodo({ state: 'Paid' })] }],
    ['a score above 100', { periods: [periodo({ score: 101 })] }],
    ['a fractional score', { periods: [periodo({ score: 80.5 })] }],
    ['a hash that is not 32 bytes of hex', { periods: [periodo({ auditHash: '0x' + HASH })] }],
    ['a negative period id', { periods: [periodo({ periodId: -1 })] }],
    ['a bad deadline', { periods: [periodo({ approvalDeadline: 'soon' })] }],
    ['a pending amount with decimals', { pendingWithdrawal: { ...base.pendingWithdrawal, amount: '1.5' } }],
    ['a pending address that is not EVM', { pendingWithdrawal: { ...base.pendingWithdrawal, address: '0.0.1234' } }],
    ['no address-match flag', { pendingWithdrawal: { address: base.pendingWithdrawal.address, amount: '0' } }],
    ['no pending withdrawal', { pendingWithdrawal: null }],
    ['a batch without id', { periods: [periodo({ batch: { periodStart: null } })] }],
    ['a batch with a bad start', { periods: [periodo({ batch: { id: 1, periodStart: 'jan' } })] }],
    ['a period without the batch field', { periods: [periodo({ batch: undefined })] }],
    ['another unit', { unit: 'hbar' }],
    ['another source', { source: 'cache' }],
    ['no period list', { periods: undefined }],
  ])('rejects %s', (_n, o) => {
    expect(() => validarPeriodos({ ...base, ...o })).toThrow();
  });
});

describe('situacaoDoErroPeriodos', () => {
  it('maps the route answers to explicit states', () => {
    expect(situacaoDoErroPeriodos(erro(409, { success: false }))).toEqual({ tipo: 'naoVinculado' });
    expect(situacaoDoErroPeriodos(erro(403, { success: false }))).toEqual({ tipo: 'semPermissao' });
    expect(situacaoDoErroPeriodos(erro(404, { success: false }))).toEqual({ tipo: 'naoEncontrado' });
    expect(situacaoDoErroPeriodos(erro(404, '<html>'))).toEqual({ tipo: 'indisponivel' });
    expect(situacaoDoErroPeriodos(erro(502, { success: false }))).toEqual({ tipo: 'erro' });
    expect(situacaoDoErroPeriodos(new Error('network'))).toEqual({ tipo: 'erro' });
  });
});

describe('clienteProdutor.certificado', () => {
  it('reads a JSON 404 as "no certificate yet"', async () => {
    get.mockRejectedValueOnce(erro(404, { success: false, error: 'Certificate not found' }));
    await expect(clienteProdutor.certificado(9)).resolves.toBeNull();
  });

  it('treats a 404 page that is not JSON as a failure', async () => {
    get.mockRejectedValueOnce(erro(404, '<html>Not found</html>'));
    await expect(clienteProdutor.certificado(9)).rejects.toThrow();
  });

  it('rejects a certificate of another payment', async () => {
    get.mockResolvedValueOnce({ data: { success: true, data: { id: 1, paymentId: 10, status: 'minted' } } });
    await expect(clienteProdutor.certificado(9)).rejects.toThrow();
  });

  it('reads the certificate in the shape the backend serves (certificateView, camelCase)', async () => {
    const servido = { id: 1, paymentId: 9, agreementId: 1, status: 'minted', tokenId: '0.0.777', serialNumber: 3, mintTransactionHash: '0x' + 'ab'.repeat(48), metadataUri: 'ipfs://x' };
    get.mockResolvedValueOnce({ data: { success: true, data: servido } });
    await expect(clienteProdutor.certificado(9)).resolves.toEqual(servido);
  });
});

describe('clienteProdutor.medicoes', () => {
  it('asks for the station as a query parameter and rejects a malformed answer', async () => {
    get.mockResolvedValueOnce({ data: { success: true, data: [{ parameter: 'pH', unit: '-', value: 'x', qualifier: null, sampled_at: '2016-01-01' }] } });
    await expect(clienteProdutor.medicoes('ESTACAO01')).rejects.toThrow();
    expect(get).toHaveBeenLastCalledWith('/measurements', expect.objectContaining({ params: { station: 'ESTACAO01' } }));
  });
});

describe('montarLinhas', () => {
  const pag = (o: Record<string, unknown>) => ({ id: 7, agreement_id: 1, amount: '1', status: 'completed', created_at: '2026-01-02T00:00:00Z', ...o });

  it('labels each period by the batch the backend sent with it, for any number of batches', () => {
    // The label comes with the period itself, so an old period never falls back to '#id'
    const linhas = montarLinhas([periodo({ periodId: 3, batch: { id: 120, periodStart: '2016-03-01T00:00:00Z' } })] as never, [], 'en');
    expect(linhas[0].rotulo).toMatch(/Mar 2016/);
    expect(linhas[0].loteId).toBe(120);
  });

  it('matches the payment of the hash the contract holds, not an earlier attempt of the same period', () => {
    const pagamentos = [pag({ id: 6, batch_id: 1, period_id: 3, status: 'failed', audit_hash: 'cd'.repeat(32) }), pag({ id: 7, batch_id: 2, period_id: 3, audit_hash: HASH.toUpperCase() })];
    const [l] = montarLinhas([periodo({ periodId: 3, batch: { id: 1, periodStart: null } })] as never, pagamentos, 'pt');
    expect(l.pagamento?.id).toBe(7);
  });

  it('falls back to the batch, then only to a released payment of the period', () => {
    const porLote = montarLinhas([periodo({ periodId: 3, batch: { id: 2, periodStart: null } })] as never, [pag({ id: 8, batch_id: 2, period_id: 3 })], 'pt');
    expect(porLote[0].pagamento?.id).toBe(8);
    const tentativas = [pag({ id: 5, batch_id: 90, period_id: 3, status: 'failed' }), pag({ id: 9, batch_id: 91, period_id: 3 })];
    expect(montarLinhas([periodo({ periodId: 3, batch: null })] as never, tentativas, 'pt')[0].pagamento?.id).toBe(9);
    expect(montarLinhas([periodo({ periodId: 3, batch: null })] as never, [tentativas[0]], 'pt')[0].pagamento).toBeUndefined();
  });

  it('labels a period without a stored batch by its id and keeps chain order', () => {
    const linhas = montarLinhas([periodo({ periodId: 5, batch: null }), periodo({ periodId: 2, batch: null })] as never, [], 'en');
    expect(linhas.map(l => l.rotulo)).toEqual(['#2', '#5']);
  });
});

describe('agruparMedicoes', () => {
  const m = (o: Record<string, unknown>) => ({ id: 1, station_code: 'X', parameter: 'pH', value: 7, unit: '-', qualifier: null, sampled_at: '2016-01-01', source: 'INEA', ...o });

  it('never mixes units in one series and leaves censored or empty records out of the plot', () => {
    const g = agruparMedicoes([
      m({ parameter: 'fosforo', unit: 'mg/L', value: 0.1, sampled_at: '2016-05-01' }),
      m({ parameter: 'fosforo', unit: 'mg/L', value: 0.2, sampled_at: '2016-02-01' }),
      m({ parameter: 'fosforo', unit: 'ug/L', value: 90 }),
      m({ parameter: 'fosforo', unit: 'mg/L', value: 0.01, qualifier: '<' }),
      m({ parameter: 'fosforo', unit: 'mg/L', value: null }),
    ] as never);
    expect(g.map(x => x.chave)).toEqual(['fosforo|mg/L', 'fosforo|ug/L']);
    expect(g[0].pontos.map(p => p.v)).toEqual([0.2, 0.1]);
    expect(g[0].censuradas).toBe(1);
    expect(g[0].semValor).toBe(1);
  });
});

describe('dominioDe and pagamentoLiberado', () => {
  it('widens a single-sample domain so the axis is never empty', () => {
    const [a, b] = dominioDe([{ t: 1000 }]);
    expect(a).toBeLessThan(1000);
    expect(b).toBeGreaterThan(1000);
  });

  it('counts a payment as released only when completed or Released on-chain', () => {
    const p = { id: 1, agreement_id: 1, amount: '1', created_at: '' };
    expect(pagamentoLiberado({ ...p, status: 'completed' })).toBe(true);
    expect(pagamentoLiberado({ ...p, status: 'deferred', onchain_state: 'Released' })).toBe(true);
    expect(pagamentoLiberado({ ...p, status: 'pending', onchain_state: 'Approved' })).toBe(false);
  });
});
