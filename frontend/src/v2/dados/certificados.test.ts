import { describe, expect, it } from 'vitest';
import { anoDoPeriodo, emitido, lerMetadados, linkNft, linkToken, linkTransacao, lerPagina, situacaoDoErroCertificado, situacaoDoErroLista, type CertificadoApi } from './certificados';

const HASH = 'ab'.repeat(48);

describe('HashScan links', () => {
  it('builds token, NFT and transaction links on testnet from valid ids', () => {
    expect(linkToken('0.0.5000')).toBe('https://hashscan.io/testnet/token/0.0.5000');
    expect(linkNft('0.0.5000', 12)).toBe('https://hashscan.io/testnet/token/0.0.5000/12');
    expect(linkTransacao('0.0.2@1700000000.123456789')).toBe('https://hashscan.io/testnet/transaction/0.0.2@1700000000.123456789');
    expect(linkTransacao(`0x${HASH.toUpperCase()}`)).toBe(`https://hashscan.io/testnet/transaction/${HASH}`);
  });

  it.each([
    ['token with a path', () => linkToken('0.0.5000/../../x')], ['token as a URL', () => linkToken('https://evil.example')],
    ['token missing', () => linkToken(null)], ['serial zero', () => linkNft('0.0.5000', 0)], ['serial fraction', () => linkNft('0.0.5000', 1.5)],
    ['serial string', () => linkNft('0.0.5000', '12')], ['bad token for NFT', () => linkNft('0.0', 1)],
    ['32-byte hash', () => linkTransacao('ab'.repeat(32))], ['tx with query', () => linkTransacao('0.0.2@1.2?x=1')],
    ['javascript url', () => linkTransacao('javascript:alert(1)')], ['number', () => linkTransacao(5)],
  ])('gives no link for %s', (_, f) => { expect(f()).toBeNull(); });
});

const base: CertificadoApi = {
  id: 5, paymentId: 41, agreementId: 17, status: 'minted', metadata: {}, metadataSha256: 'f'.repeat(64), metadataUri: 'ipfs://b',
  tokenId: '0.0.5000', serialNumber: 12, scheduleId: '0.0.6000', mintTransactionHash: HASH, createdAt: null, mintedAt: null,
  stationCode: null, scoreThreshold: null, periodStart: null, periodEnd: null,
};

describe('emitido', () => {
  it('needs status minted with a valid token and serial', () => {
    expect(emitido(base)).toBe(true);
    expect(emitido({ ...base, status: 'scheduled' })).toBe(false);
    expect(emitido({ ...base, serialNumber: null })).toBe(false);
    expect(emitido({ ...base, tokenId: 'abc' })).toBe(false);
  });
});

describe('lerMetadados', () => {
  it('reads typed fields and lists only plain values', () => {
    const m = lerMetadados({
      name: 'N', description: 'D', creator: 'W.A.T.A.', format: 'HIP412@2.0.0', image: 'ipfs://img', type: 'image/png',
      properties: { onchainAgreementId: 0, periodId: 2, producerAddress: '0xabc', amountTinybar: '200000001', score: 0.825,
        auditHash: '0xaudit', releaseTransactionId: '0.0.2@1.2', releaseTransactionHash: null, nested: { a: 1 } },
      attributes: [{ trait_type: 'period', value: 2 }, { trait_type: 'outcome', value: 'completed' }, { value: 'no trait' }, 'junk'],
    });
    expect(m).toMatchObject({ nome: 'N', formato: 'HIP412@2.0.0', idAcordoOnchain: 0, idPeriodo: 2, valorTinybar: '200000001', score: 83, txLiberacao: '0.0.2@1.2' });
    expect(m.propriedades.map(([k]) => k)).not.toContain('nested');
    expect(m.propriedades.map(([k]) => k)).not.toContain('releaseTransactionHash');
    expect(m.atributos).toEqual([['period', '2'], ['outcome', 'completed']]);
  });

  it('turns wrong types into nulls instead of guessing', () => {
    const m = lerMetadados({ name: 5, properties: { amountTinybar: '2.5', periodId: '2', onchainAgreementId: -1, score: '0.8' }, attributes: 'x' });
    expect(m).toMatchObject({ nome: null, valorTinybar: null, idPeriodo: null, idAcordoOnchain: null, score: null });
    expect(lerMetadados(null)).toMatchObject({ propriedades: [], atributos: [], nome: null });
    expect(lerMetadados([1, 2]).propriedades).toEqual([]);
  });
});

describe('anoDoPeriodo', () => {
  it('uses the UTC year of the period start', () => {
    expect(anoDoPeriodo('2026-01-01T00:00:00.000Z')).toBe(2026);
    expect(anoDoPeriodo('lixo')).toBeNull();
    expect(anoDoPeriodo(null)).toBeNull();
  });
});

describe('situacaoDoErroCertificado', () => {
  const erro = (status: number, data?: unknown) => Object.assign(new Error(String(status)), { response: { status, data } });
  it('tells a missing or hidden payment, a payment without certificate and a missing route apart', () => {
    expect(situacaoDoErroCertificado(erro(404, { success: false, data: { code: 'NOT_FOUND' } }))).toEqual({ tipo: 'naoEncontrado' });
    expect(situacaoDoErroCertificado(erro(404, { success: false, data: { code: 'NOT_ISSUED' } }))).toEqual({ tipo: 'naoEmitido' });
    expect(situacaoDoErroCertificado(erro(404, '<html>Cannot GET</html>'))).toEqual({ tipo: 'indisponivel' });
    expect(situacaoDoErroCertificado(erro(500, { success: false }))).toEqual({ tipo: 'erro' });
    expect(situacaoDoErroCertificado(new Error('network'))).toEqual({ tipo: 'erro' });
    expect(situacaoDoErroCertificado(erro(403, { success: false, data: { code: 'ADDRESS_NOT_VERIFIED' } }))).toEqual({ tipo: 'enderecoNaoVerificado' });
    expect(situacaoDoErroCertificado(erro(500, { success: false, data: { code: 'INTEGRITY_FAILED' } }))).toEqual({ tipo: 'integridade' });
    expect(situacaoDoErroCertificado(erro(500, { success: false }))).toEqual({ tipo: 'erro' });
  });
});

describe('lerPagina', () => {
  const C = { id: 5, paymentId: 41 };
  it('reads a valid page', () => {
    expect(lerPagina({ certificates: [C], unreadable: [{ id: 9, paymentId: 77, agreementId: 17, extra: 'x' }], nextBefore: 5 }))
      .toEqual({ certificados: [C], ilegiveis: [{ id: 9, paymentId: 77, agreementId: 17 }], proximo: 5 });
  });
  it.each([
    ['a bare array', [C]],
    ['no unreadable list', { certificates: [C], nextBefore: null }],
    ['a missing cursor', { certificates: [C], unreadable: [] }],
    ['a text cursor', { certificates: [C], unreadable: [], nextBefore: '5' }],
    ['a row without a payment id', { certificates: [{ id: 5 }], unreadable: [], nextBefore: null }],
    ['an unreadable row without ids', { certificates: [], unreadable: [{ id: 9 }], nextBefore: null }],
  ])('refuses %s', (_, corpo) => {
    expect(() => lerPagina(corpo)).toThrow();
  });
});

describe('situacaoDoErroLista', () => {
  const erro = (status: number, data?: unknown) => Object.assign(new Error(String(status)), { response: { status, data } });
  it('tells an unproven wallet, a missing route and a failure apart', () => {
    expect(situacaoDoErroLista(erro(403, { success: false, data: { code: 'ADDRESS_NOT_VERIFIED' } }))).toEqual({ tipo: 'enderecoNaoVerificado' });
    expect(situacaoDoErroLista(erro(403, { success: false }))).toEqual({ tipo: 'erro' });
    expect(situacaoDoErroLista(erro(404, '<html>Cannot GET</html>'))).toEqual({ tipo: 'indisponivel' });
    expect(situacaoDoErroLista(erro(500, { success: false, data: { code: 'INTEGRITY_FAILED' } }))).toEqual({ tipo: 'erro' });
  });
});
