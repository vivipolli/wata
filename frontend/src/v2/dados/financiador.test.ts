import { describe, expect, it } from 'vitest';
import { acordosDaConta, elegiveis, montarHistorico, somarSaldos, type AcordoFinanciador, type LinhaFinanciador } from './financiador';
import type { SaldoApi } from './detalhe';

const EU = '0x' + 'aa'.repeat(20);
const OUTRO = '0x' + 'bb'.repeat(20);
const acordo = (id: number, over: Partial<AcordoFinanciador> = {}): AcordoFinanciador => ({
  id, agreement_hash: `h${id}`, producer_name: 'P', producer_address: '0x1', base_value: 0, hectares: 1, created_at: '2026-10-01T00:00:00Z',
  is_active: true, blockchain_id: id, investor_address: EU, ...over,
});
const saldo = (over: Partial<SaldoApi> = {}): SaldoApi => ({
  agreementId: 1, onchainId: 1, unit: 'tinybar', funder: EU, deposited: '0', released: '0', refunded: '0', committed: '0', free: '0',
  periodAmount: '200000000', scoreThreshold: 70, mode: 'HYBRID', active: true, source: 'mirror-node', readAt: '2026-11-01T00:00:00Z', ...over,
});
const linha = (id: number, s: Partial<SaldoApi> | null, over: Partial<LinhaFinanciador> = {}): LinhaFinanciador => ({
  acordo: acordo(id), saldo: s ? { tipo: 'pronto', saldo: saldo(s) } : { tipo: 'erro' }, depositos: [], liberacoes: [], ...over,
});

describe('acordosDaConta', () => {
  it('keeps linked agreements whose stored funder is this account, in any letter case', () => {
    const lista = [acordo(1), acordo(2, { investor_address: OUTRO }), acordo(3, { blockchain_id: undefined }), acordo(4, { investor_address: EU.toUpperCase().replace('0X', '0x') }), acordo(5, { investor_address: null })];
    expect(acordosDaConta(lista, EU).map(a => a.id)).toEqual([1, 4]);
  });
});

describe('somarSaldos', () => {
  it('adds tinybar on BigInt, beyond what a float holds', () => {
    const r = somarSaldos([linha(1, { deposited: '9007199254740993', free: '9007199254740993' }), linha(2, { deposited: '1', free: '1' })], EU);
    expect(r.totais.deposited).toBe(9007199254740994n);
    expect(r.totais.free).toBe(9007199254740994n);
    expect(r).toMatchObject({ lidos: 2, total: 2 });
  });

  it('counts unread balances as missing, never as zero', () => {
    expect(somarSaldos([linha(1, { deposited: '5' }), linha(2, null)], EU)).toMatchObject({ lidos: 1, total: 2 });
  });

  it('leaves out an agreement whose on-chain funder is another account', () => {
    const r = somarSaldos([linha(1, { deposited: '5' }), linha(2, { deposited: '7', funder: OUTRO })], EU);
    expect(r.totais.deposited).toBe(5n);
    expect(r).toMatchObject({ lidos: 1, total: 1 });
  });

  it('skips a balance with a non-integer amount instead of guessing', () => {
    expect(somarSaldos([linha(1, { deposited: '1.5' })], EU)).toMatchObject({ lidos: 0, total: 1 });
  });
});

describe('elegiveis', () => {
  it('offers only agreements active locally and on-chain, with the funder confirmed by the contract', () => {
    const linhas = [
      linha(1, {}),
      linha(2, { active: false }),
      linha(3, { funder: OUTRO }),
      linha(4, null),
      linha(5, {}, { acordo: acordo(5, { is_active: false }) }),
      linha(6, { funder: undefined }),
    ];
    expect(elegiveis(linhas, EU).map(l => l.acordo.id)).toEqual([1]);
  });
});

describe('montarHistorico', () => {
  it('lists confirmed deposits and paid releases, newest first', () => {
    const l = linha(1, {}, {
      depositos: [
        { id: 1, agreement_id: 1, investor_address: EU, amount: '300', status: 'confirmed', created_at: '2026-10-02T00:00:00Z', transaction_id: '0.0.1@1.1', transaction_hash: null },
        { id: 2, agreement_id: 1, investor_address: EU, amount: '999', status: 'pending', created_at: '2026-10-05T00:00:00Z' },
      ],
      liberacoes: [
        { id: 8, agreement_id: 1, amount: '100', status: 'completed', created_at: '2026-10-03T00:00:00Z', processed_at: '2026-10-04T00:00:00Z', transaction_hash: '0xabc' },
        { id: 9, agreement_id: 1, amount: '100', status: 'failed', created_at: '2026-10-06T00:00:00Z' },
        { id: 10, agreement_id: 1, amount: '100', status: 'deferred', created_at: '2026-10-01T00:00:00Z' },
      ],
    });
    expect(montarHistorico([l], EU).map(e => [e.chave, e.tinybar, e.tx])).toEqual([
      ['l8', '100', '0xabc'], ['d1', '300', '0.0.1@1.1'], ['l10', '100', null],
    ]);
  });

  it('leaves out agreements whose on-chain funder changed', () => {
    const l = linha(1, { funder: OUTRO }, { depositos: [{ id: 1, agreement_id: 1, investor_address: EU, amount: '1', status: 'confirmed', created_at: '2026-10-02T00:00:00Z' }] });
    expect(montarHistorico([l], EU)).toEqual([]);
  });
});
