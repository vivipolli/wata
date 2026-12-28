/* Illustrative scenario of the demo. Real data: the INEA measurements of station IM0010 (Rio Imboassica)
 * and the scores the backend engine computes from them (dadosInea.ts); the hydrological context (ContextoVazao) is real but outside the score. Everything else is illustrative and
 * says so: the producer, the amounts, the dates of the operations and every ledger reference. Ledger
 * references are deliberately impossible values (account 0.0.0, addresses made of zeros ending in "de0…",
 * hashes of zeros), so none of them can be mistaken for, or looked up as, a real testnet entity. */
import type { User } from '../../contexts/AuthContext';
import type { AcordoApi } from '../dados/acordos';
import type { LoteApi, PagamentoApi, SaldoApi } from '../dados/detalhe';
import type { DepositoApi } from '../dados/financiador';
import { jcs, sha256Hex } from '../dados/gestor';
import { ANOS_IM0010, FONTE_INEA } from './dadosInea';

import type { PapelDemo } from './caminho';
export type { PapelDemo };

// Impossible ledger values, recognisable as fictitious at a glance
const endereco = (n: string) => `0x${'0'.repeat(36)}${n}` as `0x${string}`;
export const ENDERECOS = {
  produtor: endereco('de01'),
  financiador: endereco('de02'),
  comite: endereco('de03'),
  escrow: endereco('de0e'),
  portao: endereco('de0c'),
  token: endereco('de0d'),
} as const;
export const ID_TRANSACAO = (n: number) => `0.0.0@1767225600.${String(n).padStart(9, '0')}`;
export const HASH_REGISTRO = (n: number) => `0x${'0'.repeat(92)}${(0xde00 + n).toString(16)}`;
export const ID_TOKEN = '0.0.0';
export const ID_MANDATO = `0x${'0'.repeat(60)}de0a` as `0x${string}`;
const CID_FICTICIO = `bafkrei${'a'.repeat(52)}`;

const PAPEL_USUARIO: Record<PapelDemo, string> = { produtor: 'PRODUCER', financiador: 'INVESTOR', comite: 'MANAGER' };
const NOME: Record<PapelDemo, string> = { produtor: 'Produtora ilustrativa', financiador: 'Financiador ilustrativo', comite: 'Comitê ilustrativo (CoorRe)' };

export function usuarioDemo(papel: PapelDemo): User {
  return {
    id: `demo-${papel}`, email: `${papel}@demo.invalid`, name: NOME[papel], role: PAPEL_USUARIO[papel],
    address: ENDERECOS[papel], addressVerified: true, isAuthenticated: true,
  };
}

const TINYBAR_HBAR = 100_000_000n;
const hbar = (n: bigint) => (n * TINYBAR_HBAR).toString();
export const VALOR_PERIODO = hbar(50n);
const DIA = 24 * 3600 * 1000;

export interface Cenario {
  acordos: (AcordoApi & { investor_address?: string | null })[];
  lotes: Record<number, LoteApi[]>;
  pagamentos: Record<number, PagamentoApi[]>;
  depositos: Record<number, DepositoApi[]>;
  saldo: Record<number, Omit<SaldoApi, 'readAt'>>;
  documentos: Record<number, { document: string; auditHash: string }>;
  // Period id and on-chain state of each batch, with the decision deadline of a pending one
  periodos: Record<number, { batchId: number; periodId: number; state: string; score: number; approvalDeadline: string | null; reopenings?: number | null }[]>;
  medicoes: { id: number; station_code: string; parameter: string; value: number | null; unit: string; qualifier: string | null; sampled_at: string; source: string; source_ref: string }[];
  certificados: Record<number, Record<string, unknown>>;
  fonte: string;
}

/** Canonical audit document of a period, built like the backend's (services/scorePeriod.ts): its SHA-256 is the
 * audit hash the screens show, so the browser check of the document really matches. */
async function documentoAuditoria(acordoId: number, ano: string, periodoId: number, onchainId = 0) {
  const dados = ANOS_IM0010[ano];
  const document = jcs({
    type: 'wata-score-period', demo: 'illustrative agreement; real INEA measurements', agreementId: acordoId, onchainAgreementId: onchainId, periodId: periodoId,
    station: 'IM0010', period: { from: `${ano}-01-01T00:00:00.000Z`, to: `${ano}-12-31T23:59:59.000Z` }, rule: { version: dados.relatorio.ruleVersion },
    measurements: dados.medicoes.map(m => ({ ref: `${m.source}:${m.source_ref}`, parameter: m.parameter, value: m.value, unit: m.unit, qualifier: m.qualifier, sampledAt: m.sampled_at }))
      .sort((a, b) => (a.ref + a.parameter).localeCompare(b.ref + b.parameter)),
    result: dados.relatorio,
  });
  return { document, auditHash: await sha256Hex(document) };
}

/** The scenario, built once per page. Dates of pending items are relative to now, so the demo always has an open decision. */
export async function montarCenario(agora = Date.now()): Promise<Cenario> {
  const d2019 = await documentoAuditoria(1, '2019', 0);
  const d2025 = await documentoAuditoria(1, '2025', 1);
  // Agreement 2 (threshold 75): the 2019 score (73) fell below it, and the manager reopened the 2025 one (72)
  const d2019b = await documentoAuditoria(2, '2019', 0, 1);
  const d2025b = await documentoAuditoria(2, '2025', 1, 1);
  const criado = '2026-10-01T12:00:00.000Z';
  const acordos: Cenario['acordos'] = [
    {
      id: 1, agreement_hash: `0x${'0'.repeat(60)}de1a`, producer_name: 'Sítio Imboassica (ilustrativo)', producer_address: ENDERECOS.produtor,
      base_value: 1200, hectares: 12, location_lat: -22.36, location_lng: -41.84, duration_days: 1825, created_at: criado, is_active: true,
      blockchain_id: 0, station_code: 'IM0010', governance_mode: 'HYBRID', score_threshold: 70, period_amount: VALOR_PERIODO,
      investor_address: ENDERECOS.financiador,
    },
    {
      id: 2, agreement_hash: `0x${'0'.repeat(60)}de2a`, producer_name: 'Chácara Lagoa (ilustrativo)', producer_address: endereco('de04'),
      base_value: 800, hectares: 7, duration_days: 1825, created_at: '2026-10-20T12:00:00.000Z', is_active: true,
      blockchain_id: 1, station_code: 'IM0010', governance_mode: 'HYBRID', score_threshold: 75, period_amount: hbar(30n),
      investor_address: ENDERECOS.financiador,
    },
  ];
  const lotes: Cenario['lotes'] = {
    1: [
      { id: 1, agreement_id: 1, audit_hash: d2019.auditHash, score: ANOS_IM0010['2019'].relatorio.score as number, validation_status: 'submitted', created_at: '2026-10-10T12:00:00.000Z',
        period_id: 0, period_start: '2019-01-01T00:00:00.000Z', period_end: '2019-12-31T23:59:59.000Z', score_version: 1, transaction_hash: HASH_REGISTRO(1) },
      { id: 2, agreement_id: 1, audit_hash: d2025.auditHash, score: ANOS_IM0010['2025'].relatorio.score as number, validation_status: 'submitted', created_at: new Date(agora - 2 * DIA).toISOString(),
        period_id: 1, period_start: '2025-01-01T00:00:00.000Z', period_end: '2025-12-31T23:59:59.000Z', score_version: 1, transaction_hash: HASH_REGISTRO(2) },
    ],
    2: [
      { id: 3, agreement_id: 2, audit_hash: d2019b.auditHash, score: ANOS_IM0010['2019'].relatorio.score as number, validation_status: 'submitted', created_at: '2026-10-22T12:00:00.000Z',
        period_id: 0, period_start: '2019-01-01T00:00:00.000Z', period_end: '2019-12-31T23:59:59.000Z', score_version: 1, transaction_hash: HASH_REGISTRO(7) },
      { id: 4, agreement_id: 2, audit_hash: d2025b.auditHash, score: ANOS_IM0010['2025'].relatorio.score as number, validation_status: 'submitted', created_at: '2026-10-23T12:00:00.000Z',
        period_id: 1, period_start: '2025-01-01T00:00:00.000Z', period_end: '2025-12-31T23:59:59.000Z', score_version: 1, transaction_hash: HASH_REGISTRO(8) },
    ],
  };
  const pagamentos: Cenario['pagamentos'] = {
    1: [{
      id: 1, agreement_id: 1, batch_id: 1, amount: VALOR_PERIODO, status: 'completed', created_at: '2026-10-12T12:00:00.000Z', processed_at: '2026-10-12T12:01:00.000Z',
      transaction_hash: HASH_REGISTRO(3), transaction_id: ID_TRANSACAO(3), audit_hash: d2019.auditHash, period_id: 0, onchain_state: 'Released',
    }],
    2: [],
  };
  const depositos: Cenario['depositos'] = {
    1: [
      { id: 1, agreement_id: 1, investor_address: ENDERECOS.financiador, amount: hbar(100n), transaction_id: ID_TRANSACAO(4), transaction_hash: HASH_REGISTRO(4), status: 'confirmed', created_at: '2026-10-05T12:00:00.000Z' },
      { id: 2, agreement_id: 1, investor_address: ENDERECOS.financiador, amount: hbar(50n), transaction_id: ID_TRANSACAO(5), transaction_hash: HASH_REGISTRO(5), status: 'confirmed', created_at: '2026-10-25T12:00:00.000Z' },
    ],
    2: [],
  };
  const saldo: Cenario['saldo'] = {
    1: { agreementId: 1, onchainId: 0, unit: 'tinybar', funder: ENDERECOS.financiador, deposited: hbar(150n), released: hbar(50n), refunded: '0', committed: '0', free: hbar(100n),
      periodAmount: VALOR_PERIODO, scoreThreshold: 70, mode: 'HYBRID', active: true, periodCount: 12, periodsOpened: 2, source: 'mirror-node' },
    2: { agreementId: 2, onchainId: 1, unit: 'tinybar', funder: ENDERECOS.financiador, deposited: hbar(60n), released: '0', refunded: '0', committed: '0', free: hbar(60n),
      periodAmount: hbar(30n), scoreThreshold: 75, mode: 'HYBRID', active: true, periodCount: 12, periodsOpened: 2, source: 'mirror-node' },
  };
  const periodos: Cenario['periodos'] = {
    1: [
      { batchId: 1, periodId: 0, state: 'Released', score: ANOS_IM0010['2019'].relatorio.onchainScore as number, approvalDeadline: null },
      { batchId: 2, periodId: 1, state: 'PendingApproval', score: ANOS_IM0010['2025'].relatorio.onchainScore as number, approvalDeadline: new Date(agora + 5 * DIA).toISOString() },
    ],
    2: [
      { batchId: 3, periodId: 0, state: 'BelowThreshold', score: ANOS_IM0010['2019'].relatorio.onchainScore as number, approvalDeadline: null, reopenings: 0 },
      { batchId: 4, periodId: 1, state: 'Reopened', score: ANOS_IM0010['2025'].relatorio.onchainScore as number, approvalDeadline: null, reopenings: 1 },
    ],
  };
  const medicoes = Object.values(ANOS_IM0010).flatMap(a => a.medicoes).map((m, i) => ({ id: i + 1, ...m }));
  const metadata = {
    name: 'W.A.T.A. PSA certificate - agreement 1, period 0', creator: 'W.A.T.A.',
    description: 'Payment for water environmental services released by the PESEscrowV3 escrow after a validated dMRV score.',
    image: `ipfs://${CID_FICTICIO}`, type: 'image/png', format: 'HIP412@2.0.0',
    properties: {
      agreementId: 1, onchainAgreementId: 0, periodId: 0, producerAddress: ENDERECOS.produtor, amountTinybar: VALOR_PERIODO,
      score: ANOS_IM0010['2019'].relatorio.score, auditHash: d2019.auditHash, releaseTransactionId: ID_TRANSACAO(3), releaseTransactionHash: HASH_REGISTRO(3),
      hcsTransactionId: ID_TRANSACAO(6), releasedAt: '2026-10-12T12:01:00.000Z',
    },
    attributes: [{ trait_type: 'period', value: 0 }, { trait_type: 'outcome', value: 'completed' }],
  };
  const metaJson = jcs(metadata);
  const certificados: Cenario['certificados'] = {
    1: {
      id: 1, paymentId: 1, agreementId: 1, status: 'minted', metadata, metadataSha256: await sha256Hex(metaJson), metadataUri: `ipfs://${CID_FICTICIO}`,
      tokenId: ID_TOKEN, serialNumber: 1, scheduleId: '0.0.0', mintTransactionHash: HASH_REGISTRO(7), createdAt: '2026-10-13T12:00:00.000Z', mintedAt: '2026-10-14T12:00:00.000Z',
      stationCode: 'IM0010', scoreThreshold: 70, periodStart: '2019-01-01T00:00:00.000Z', periodEnd: '2019-12-31T23:59:59.000Z',
    },
  };
  return {
    acordos, lotes, pagamentos, depositos, saldo, periodos, medicoes, certificados, fonte: FONTE_INEA,
    documentos: { 1: d2019, 2: d2025 },
  };
}
