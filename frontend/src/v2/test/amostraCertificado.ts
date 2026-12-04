/* Test data of the NFT certificate screens (never imported by the app): a scheduled and a minted certificate
 * in the exact shape of GET /certificates/payment/:id (backend certificateView), with HIP-412 metadata as
 * CertificateService.buildMetadata writes it. Values are fictional testnet ids. */
const METADADOS = {
  name: 'W.A.T.A. PSA certificate - agreement 5, period 3', creator: 'W.A.T.A.',
  description: 'Payment for water environmental services released by the PESEscrowV3 escrow after a validated dMRV score.',
  image: 'ipfs://bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', type: 'image/svg+xml', format: 'HIP412@2.0.0',
  properties: {
    agreementId: 5, onchainAgreementId: 3, periodId: 3, producerAddress: '0x1111111111111111111111111111111111111111', amountTinybar: '250000000',
    score: 0.81, auditHash: 'ab'.repeat(32), releaseTransactionId: '0.0.10943240@1793600000.000000001', releaseTransactionHash: '0x' + 'cd'.repeat(48),
    hcsTransactionId: '0.0.10943240@1793600005.000000002', releasedAt: '2026-11-02T10:00:00.000Z',
  },
  attributes: [{ trait_type: 'period', value: 3 }, { trait_type: 'outcome', value: 'completed' }],
};

const BASE = {
  paymentId: 22, agreementId: 5, metadata: METADADOS, metadataSha256: 'ef'.repeat(32),
  metadataUri: 'ipfs://bafkreidivzimqfqtoqxkrpge6bjyhlvxqs3rhe73owtmdulaxr5do5in7u', createdAt: '2026-11-02T10:05:00.000Z',
  stationCode: 'MC0010', scoreThreshold: 70, periodStart: '2025-01-01T00:00:00.000Z', periodEnd: '2025-03-31T23:59:59.000Z',
};

export const CERTIFICADO_AGENDADO = { ...BASE, id: 8, status: 'scheduled', tokenId: '0.0.5001', serialNumber: null, scheduleId: '0.0.5005', mintTransactionHash: null, mintedAt: null };
export const CERTIFICADO_EMITIDO = { ...BASE, id: 8, status: 'minted', tokenId: '0.0.5001', serialNumber: 1, scheduleId: '0.0.5005', mintTransactionHash: '0x' + '9a'.repeat(48), mintedAt: '2026-11-02T11:00:00.000Z' };
