import { describe, expect, it, vi } from 'vitest';
import { encodeFunctionData, toFunctionSelector } from 'viem';
import { ABI_DECIDE, ABI_REOPEN, CODIGO_VEREDITO, clienteDecisao, codigoDaFalha, jcs, listarPendentes, listarPeriodosGestor, sha256Hex, verificarChamada, verificarReabertura, type DocumentoDecisao, type DocumentoReabertura, type PeriodoPendente, type PeriodoReabrivel, type Veredito } from './gestor';
import apiClient from '../../services/api';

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

export const MOTIVO = 'Duas medições de março foram corrigidas pelo laboratório.';
export const REABRIVEL: PeriodoReabrivel = { agreementId: 17, onchainId: 0, periodId: 3, producerName: 'Produtor A', stationCode: '00RJ24MC0010', score: 40, scoreThreshold: 70, auditHash: 'a1'.repeat(32), reopenings: 0 };

export async function chamadaReabertura(mudar: (d: DocumentoReabertura) => void = () => {}, motivo = MOTIVO) {
  const document: DocumentoReabertura = {
    format: 'coorre-decision/1', hostId: 'wata', decisionPoint: 'reopen-below-threshold-period', case_ref: 'urn:x', case_id: 'b2'.repeat(32), chainId: 296,
    escrow: '0x0000000000000000000000000000000000aa8f45', agreementId: '0', periodId: '3', auditHash: 'a1'.repeat(32), score: '40', scoreVersion: '1',
    verdict: 'reopen', reasonHash: await sha256Hex(motivo.trim()), mandateId: '03bcb244b43911733f19e124dba1543610d4d2ea498e8dd1c913e77449940009', delegate: DELEGADO, path: 'A',
  };
  mudar(document);
  const evidenceHash = await sha256Hex(jcs(document));
  const data = encodeFunctionData({ abi: ABI_REOPEN, functionName: 'reopen', args: [
    ('0x' + document.mandateId) as `0x${string}`, BigInt(document.agreementId), BigInt(document.periodId), ('0x' + document.auditHash) as `0x${string}`,
    ('0x' + document.reasonHash) as `0x${string}`, ('0x' + evidenceHash) as `0x${string}`] });
  return { to: GATE as `0x${string}`, data, evidenceHash, reasonHash: document.reasonHash, document };
}

describe('reason hash convention (CoorRe adapter, docs/hedera/SPEC.md)', () => {
  it('is the SHA-256 of the UTF-8 bytes of the reason text, as in the known vector', async () => {
    // Computed outside this code: printf '%s' "<text>" | sha256sum
    expect(await sha256Hex(MOTIVO)).toBe('fd6adf29415bda94779734e9ac1729f8194f0fde2d9c3a428ea505b84876bf8e');
    expect((await chamadaReabertura()).reasonHash).toBe('fd6adf29415bda94779734e9ac1729f8194f0fde2d9c3a428ea505b84876bf8e');
  });

  it('uses the gate reopen selector of escrow v3.2 (0x364d24af)', async () => {
    expect(toFunctionSelector(ABI_REOPEN[0])).toBe('0x364d24af');
    expect((await chamadaReabertura()).data.slice(0, 10)).toBe('0x364d24af');
  });
});

describe('verificarReabertura', () => {
  const escolha = (motivo = MOTIVO) => ({ item: REABRIVEL, delegado: DELEGADO, motivo });

  it('accepts a call that reopens exactly the score the manager saw, for the reason the manager wrote', async () => {
    expect(await verificarReabertura(await chamadaReabertura(), escolha())).toBeNull();
    // Spaces around the text do not change what is hashed
    expect(await verificarReabertura(await chamadaReabertura(), escolha(`  ${MOTIVO}\n`))).toBeNull();
  });

  it('refuses a document that is not a reopening of this agreement and period', async () => {
    expect(await verificarReabertura(await chamadaReabertura(d => { d.periodId = '4'; }), escolha())).toBe('escolha');
    expect(await verificarReabertura(await chamadaReabertura(d => { d.agreementId = '1'; }), escolha())).toBe('escolha');
    expect(await verificarReabertura(await chamadaReabertura(d => { d.verdict = 'approve' as never; }), escolha())).toBe('escolha');
    expect(await verificarReabertura(await chamadaReabertura(d => { d.decisionPoint = 'approve-or-reject-period' as never; }), escolha())).toBe('escolha');
  });

  it('refuses a reopening of another score than the one shown (the period was scored again meanwhile)', async () => {
    expect(await verificarReabertura(await chamadaReabertura(d => { d.auditHash = 'cd'.repeat(32); }), escolha())).toBe('escolha');
  });

  it('refuses a reason hash that is not the hash of the text written', async () => {
    expect(await verificarReabertura(await chamadaReabertura(), escolha('Outro motivo qualquer, escrito depois.'))).toBe('motivo');
  });

  it('refuses a call whose data differs from the document, and evidence that is not its fingerprint', async () => {
    const c = await chamadaReabertura();
    const outra = await chamadaReabertura(d => { d.periodId = '9'; });
    expect(await verificarReabertura({ ...c, data: outra.data }, escolha())).toBe('chamada');
    expect(await verificarReabertura({ ...c, document: { ...c.document, score: '99' } }, escolha())).toBe('evidencia');
  });

  it('refuses a reopening prepared for another delegate, and malformed answers', async () => {
    expect(await verificarReabertura(await chamadaReabertura(d => { d.delegate = '0x' + '11'.repeat(20); }), escolha())).toBe('delegado');
    for (const ruim of [null, {}, { ...(await chamadaReabertura()), to: 'x' }]) expect(await verificarReabertura(ruim, escolha())).toBe('formato');
  });
});

describe('clienteDecisao.reabrir and the reopening error codes', () => {
  it('posts the written reason to the reopen route of the period', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValueOnce({ data: { data: { ok: 1 } } } as never);
    await expect(clienteDecisao.reabrir(17, 3, MOTIVO)).resolves.toEqual({ ok: 1 });
    expect(post).toHaveBeenCalledWith('/decisions/reopen/17/3', { reason: MOTIVO });
    post.mockRestore();
  });

  it.each(['INVALID_REASON', 'PERIOD_NOT_BELOW_THRESHOLD', 'SUBMITTER_CANNOT_REOPEN', 'REOPEN_LIMIT_REACHED', 'AGREEMENT_INACTIVE', 'CONTRACT_PAUSED'])('knows %s', (code) => {
    expect(codigoDaFalha({ response: { status: 409, data: { code } } }).codigo).toBe(code);
  });
});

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

describe('listarPeriodosGestor, reopening', () => {
  const agora = Date.parse('2026-11-01T12:00:00Z');
  const ler = (periodos: unknown[]) => ({
    acordos: async () => [{ id: 1, producer_name: 'A', blockchain_id: 0, is_active: true, score_threshold: 70 }],
    periodos: async () => periodos as never
  });

  it('offers a below-threshold period for reopening until the contract limit, and follows a reopened one to its new score', async () => {
    const r = await listarPeriodosGestor(agora, ler([
      { periodId: 1, state: 'BelowThreshold', score: 40, auditHash: 'x', approvalDeadline: null, reopenings: 0 },
      { periodId: 2, state: 'BelowThreshold', score: 41, auditHash: 'y', approvalDeadline: null, reopenings: 1 },
      { periodId: 3, state: 'BelowThreshold', score: 42, auditHash: 'z', approvalDeadline: null, reopenings: 2 },
      { periodId: 4, state: 'Reopened', score: 43, auditHash: 'w', approvalDeadline: null, reopenings: 1, batch: { id: 9, periodStart: '2024-01-01T00:00:00.000Z', periodEnd: '2024-12-31T23:59:59.000Z' } },
      { periodId: 5, state: 'Released', score: 90, auditHash: 'v', approvalDeadline: null, reopenings: null }
    ]));
    expect(r.reabriveis.map(p => [p.periodId, p.reopenings, p.scoreThreshold])).toEqual([[1, 0, 70], [2, 1, 70]]);
    expect(r.reabertos.map(p => [p.periodId, p.de, p.ate])).toEqual([[4, '2024-01-01', '2024-12-31']]);
    expect(r.aEncerrar).toEqual([]);
    expect(r.pendentes).toEqual([]);
  });

  it('keeps a below-threshold period reopenable when an older backend sends no count (the server enforces the limit)', async () => {
    const r = await listarPeriodosGestor(agora, ler([{ periodId: 1, state: 'BelowThreshold', score: 40, auditHash: 'x', approvalDeadline: null }]));
    expect(r.reabriveis.map(p => p.periodId)).toEqual([1]);
  });

  it('gives no dates for a reopened period whose batch is unknown, so the score form asks for them', async () => {
    const r = await listarPeriodosGestor(agora, ler([{ periodId: 4, state: 'Reopened', score: 43, auditHash: 'w', approvalDeadline: null, reopenings: 1 }]));
    expect(r.reabertos[0]).toMatchObject({ periodId: 4, de: null, ate: null });
  });
});
