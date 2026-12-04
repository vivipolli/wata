import { describe, expect, it } from 'vitest';
import { encodeFunctionData } from 'viem';
import { ABI_ADMIN, conferirChamadaAdmin, lerEntrega, lerExpirar, lerResultadoEntrega, SELETOR_ASSOCIAR } from './operacoes';

const ESCROW = '0x' + 'ab'.repeat(20); const ADMIN = '0x' + 'cd'.repeat(20); const F = '0x' + '22'.repeat(20);
const chamada = (functionName: 'refund' | 'closeNoPay' | 'setFunder' | 'deactivateAgreement', args: readonly unknown[], extra = {}) => ({
  function: functionName, args: {}, to: ESCROW, signer: ADMIN, checks: {},
  callData: encodeFunctionData({ abi: ABI_ADMIN, functionName, args } as never), ...extra,
});

describe('admin call check', () => {
  it('accepts a call that encodes exactly the request on this agreement', () => {
    expect(conferirChamadaAdmin(chamada('refund', [3n, 5n]), { function: 'refund', amount: '5' }, 3)).toBeNull();
    expect(conferirChamadaAdmin(chamada('closeNoPay', [3n, 9n]), { function: 'closeNoPay', periodId: 9 }, 3)).toBeNull();
    expect(conferirChamadaAdmin(chamada('setFunder', [3n, F]), { function: 'setFunder', newFunder: F.toUpperCase().replace('0X', '0x') }, 3)).toBeNull();
    expect(conferirChamadaAdmin(chamada('deactivateAgreement', [3n]), { function: 'deactivateAgreement' }, 3)).toBeNull();
  });
  it('refuses another agreement, amount, period, address or function', () => {
    expect(conferirChamadaAdmin(chamada('refund', [4n, 5n]), { function: 'refund', amount: '5' }, 3)).toBe('chamada');
    expect(conferirChamadaAdmin(chamada('refund', [3n, 6n]), { function: 'refund', amount: '5' }, 3)).toBe('chamada');
    expect(conferirChamadaAdmin(chamada('closeNoPay', [3n, 8n]), { function: 'closeNoPay', periodId: 9 }, 3)).toBe('chamada');
    expect(conferirChamadaAdmin(chamada('setFunder', [3n, ADMIN]), { function: 'setFunder', newFunder: F }, 3)).toBe('chamada');
    // The label says refund but the bytes deactivate the agreement
    expect(conferirChamadaAdmin({ ...chamada('deactivateAgreement', [3n]), function: 'refund' }, { function: 'refund', amount: '5' }, 3)).toBe('chamada');
    expect(conferirChamadaAdmin({ ...chamada('refund', [3n, 5n]), to: 'x' }, { function: 'refund', amount: '5' }, 3)).toBe('formato');
  });
});

describe('expire and delivery answers', () => {
  it('reads each outcome and refuses anything else', () => {
    expect(lerExpirar(200, { outcome: 'expired', state: 'InReview', transactionId: '0.0.1@1.2', transactionHash: null }).tipo).toBe('expirado');
    expect(lerExpirar(200, { outcome: 'already', state: 'InReview' }).tipo).toBe('ja');
    expect(lerExpirar(202, { outcome: 'unknown', transactionId: '0.0.1@1.2' }).tipo).toBe('desconhecido');
    expect(() => lerExpirar(200, { outcome: 'unknown', transactionId: '0.0.1@1.2' })).toThrow();
    expect(lerResultadoEntrega(202, { outcome: 'unknown', transactionId: '0.0.1@1.2' }).tipo).toBe('desconhecido');
    expect(() => lerResultadoEntrega(200, {})).toThrow();
  });
  it('accepts only associate() on the certificate token as the wallet call', () => {
    const T = '0x' + '00'.repeat(19) + '07';
    const base = { certificateId: 1, tokenId: '0.0.7', serialNumber: 1, tokenEvmAddress: T, producerAddress: F, producerAccountId: '0.0.9', autoAssociation: false,
      associated: false, owner: '0.0.2', delivered: false, treasuryAccountId: '0.0.2', associateCall: { to: T, data: SELETOR_ASSOCIAR }, deliveryTransactionId: null };
    expect(lerEntrega(base).tokenId).toBe('0.0.7');
    expect(() => lerEntrega({ ...base, associateCall: { to: ESCROW, data: SELETOR_ASSOCIAR } })).toThrow();
    expect(() => lerEntrega({ ...base, associateCall: { to: T, data: '0x095ea7b3' } })).toThrow();
  });
});
