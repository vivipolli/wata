import { describe, expect, it } from 'vitest';
import { encodeFunctionData } from 'viem';
import { ABI_DECIDE, CODIGO_VEREDITO, codigoDaFalha, jcs, listarPendentes, listarPeriodosGestor, sha256Hex, verificarChamada, type DocumentoDecisao, type PeriodoPendente, type Veredito } from './gestor';

export const DELEGADO = '0x3a64e56bc635ef3dcd716ae2580d632fd1f57efa';
export const GATE = '0x0000000000000000000000000000000000aa9e18';
export const ITEM: PeriodoPendente = { agreementId: 17, onchainId: 0, periodId: 2, producerName: 'Produtor A', stationCode: '00RJ24MC0010', score: 82, scoreThreshold: 70, auditHash: 'a1'.repeat(32), approvalDeadline: '2030-01-01T00:00:00.000Z' };

export async function chamadaValida(veredito: Veredito = 'approve', mudar: (d: DocumentoDecisao) => void = () => {}) {
  const document: DocumentoDecisao = {
    format: 'coorre-decision/1', hostId: 'wata', decisionPoint: 'approve-or-reject-period', case_ref: 'urn:x', case_id: 'b2'.repeat(32), chainId: 296,
    escrow: '0x0000000000000000000000000000000000aa8f45', agreementId: '0', periodId: '2', auditHash: 'a1'.repeat(32), score: '82', scoreVersion: '1',
    verdict: veredito, mandateId: '03bcb244b43911733f19e124dba1543610d4d2ea498e8dd1c913e77449940009', delegate: DELEGADO, path: 'A',
  };
  mudar(document);
  const evidenceHash = await sha256Hex(jcs(document));
  const data = encodeFunctionData({ abi: ABI_DECIDE, functionName: 'decide', args: [
    ('0x' + document.mandateId) as `0x${string}`, BigInt(document.agreementId), BigInt(document.periodId), ('0x' + document.auditHash) as `0x${string}`,
    CODIGO_VEREDITO[document.verdict], ('0x' + evidenceHash) as `0x${string}`] });
  return { to: GATE as `0x${string}`, data, evidenceHash, document, approvalDeadline: 1893456000 };
}

describe('verificarChamada', () => {
  const escolha = (veredito: Veredito = 'approve') => ({ item: ITEM, veredito, delegado: DELEGADO });

  it('accepts a call that encodes exactly the document and the choice', async () => {
    expect(await verificarChamada(await chamadaValida(), escolha())).toBeNull();
    expect(await verificarChamada(await chamadaValida('reject'), escolha('reject'))).toBeNull();
  });

  it('refuses a document for another verdict, agreement or period than the one chosen', async () => {
    expect(await verificarChamada(await chamadaValida('reject'), escolha('approve'))).toBe('escolha');
    expect(await verificarChamada(await chamadaValida('approve', d => { d.agreementId = '1'; }), escolha())).toBe('escolha');
    expect(await verificarChamada(await chamadaValida('approve', d => { d.periodId = '3'; }), escolha())).toBe('escolha');
  });

  it('refuses a call whose data differs from the document shown', async () => {
    const c = await chamadaValida('approve');
    const outra = await chamadaValida('reject');
    // Server shows an approval but hands the wallet a rejection
    expect(await verificarChamada({ ...c, data: outra.data }, escolha())).toBe('chamada');
    expect(await verificarChamada({ ...c, data: '0xdeadbeef' }, escolha())).toBe('chamada');
  });

  it('refuses evidence that is not the fingerprint of the document', async () => {
    const c = await chamadaValida();
    const adulterado = { ...c, document: { ...c.document, score: '99' } };
    expect(await verificarChamada(adulterado, escolha())).toBe('evidencia');
  });

  it('refuses a decision prepared for another delegate', async () => {
    expect(await verificarChamada(await chamadaValida('approve', d => { d.delegate = '0x' + '11'.repeat(20); }), escolha())).toBe('delegado');
  });

  it('refuses malformed answers', async () => {
    for (const ruim of [null, {}, { ...(await chamadaValida()), to: 'x' }, { ...(await chamadaValida()), evidenceHash: 'nope' }]) {
      expect(await verificarChamada(ruim, escolha())).toBe('formato');
    }
  });
});

describe('codigoDaFalha', () => {
  const erro = (status: number, data: Record<string, unknown>) => ({ response: { status, data } });
  it('reads every documented code, the reason and the retry delay', () => {
    expect(codigoDaFalha(erro(409, { code: 'WOULD_REVERT', reason: 'NotDelegate' }))).toEqual({ codigo: 'WOULD_REVERT', motivo: 'NotDelegate', reenviarEmMs: undefined });
    expect(codigoDaFalha(erro(409, { code: 'NOT_VISIBLE_YET', retryAfterSeconds: 5 }))).toMatchObject({ codigo: 'NOT_VISIBLE_YET', reenviarEmMs: 5000 });
    expect(codigoDaFalha(erro(502, {})).codigo).toBe('LEDGER_UNAVAILABLE');
    expect(codigoDaFalha(erro(409, { code: 'SOMETHING_ELSE' })).codigo).toBe('DESCONHECIDO');
    expect(codigoDaFalha(erro(409, { code: 'NOT_VISIBLE_YET', retryAfterSeconds: 9999 })).reenviarEmMs).toBeUndefined();
  });
});

describe('listarPendentes', () => {
  it('keeps only PendingApproval periods within the deadline of linked active agreements, soonest first', async () => {
    const agora = Date.parse('2026-11-01T12:00:00Z');
    const lidos: number[] = [];
    const r = await listarPendentes(agora, {
      acordos: async () => [
        { id: 1, producer_name: 'A', blockchain_id: 0, is_active: true, score_threshold: 70 },
        { id: 2, producer_name: 'B', blockchain_id: null },
        { id: 3, producer_name: 'C', blockchain_id: 1, is_active: false },
        { id: 4, producer_name: 'D', blockchain_id: 2 },
      ],
      periodos: async (id) => {
        lidos.push(id);
        if (id === 1) return [
          { periodId: 1, state: 'PendingApproval', score: 80, auditHash: 'x', approvalDeadline: '2026-11-01T13:00:00Z' },
          { periodId: 2, state: 'PendingApproval', score: 80, auditHash: 'x', approvalDeadline: '2026-11-01T11:00:00Z' },
          { periodId: 3, state: 'Released', score: 90, auditHash: 'x', approvalDeadline: null },
        ];
        return [{ periodId: 7, state: 'PendingApproval', score: 75, auditHash: 'y', approvalDeadline: '2026-11-01T12:30:00Z' }];
      },
    });
    expect(lidos.sort()).toEqual([1, 4]);
    expect(r.map(p => [p.agreementId, p.periodId])).toEqual([[4, 7], [1, 1]]);
  });
});

describe('listarPeriodosGestor', () => {
  // Lacuna 1: a window that passed without a decision used to vanish from the panel; it now waits to be closed
  it('keeps expired, rejected and under-review periods as waiting to be closed', async () => {
    const agora = Date.parse('2026-11-01T12:00:00Z');
    const r = await listarPeriodosGestor(agora, {
      acordos: async () => [{ id: 1, producer_name: 'A', blockchain_id: 0, is_active: true }],
      periodos: async () => [
        { periodId: 1, state: 'PendingApproval', score: 80, auditHash: 'x', approvalDeadline: '2026-11-01T11:00:00Z', expired: true },
        { periodId: 2, state: 'Rejected', score: 80, auditHash: 'x', approvalDeadline: null },
        { periodId: 3, state: 'InReview', score: 80, auditHash: 'x', approvalDeadline: null },
        { periodId: 4, state: 'PendingApproval', score: 80, auditHash: 'x', approvalDeadline: '2026-11-01T13:00:00Z', expired: false },
        { periodId: 5, state: 'ClosedNoPay', score: 10, auditHash: 'x', approvalDeadline: null },
      ],
    });
    expect(r.pendentes.map(p => p.periodId)).toEqual([4]);
    expect(r.aEncerrar.map(p => [p.periodId, p.state])).toEqual([[1, 'PendingApproval'], [2, 'Rejected'], [3, 'InReview']]);
  });
});
