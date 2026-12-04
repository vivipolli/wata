/* Estimated network cost of the paid actions the manager confirms on screen. One table, each value with
 * its source (no number without a base). Gas: measured in the local rehearsal of escrow v3.1
 * (solo-rehearsal-escrow-v3-1-2026-11-01.json) x the testnet gas price read from the Mirror Node on
 * 2026-11-03 (122 tinybar/gas; only used gas is charged). HCS messages and scheduled-transaction fees:
 * official fee schedule (docs.hedera.com, networks/mainnet/fees) at the Mirror Node exchange rate of
 * 2026-11-03 (US$ 1 = 14.340 HBAR), not measured. The exchange rate moves hourly, hence the range.
 * expire was not part of the Solo rehearsal: its gas (33,073) was measured on the Hardhat network, where
 * closeNoPay and refund measure within 0.1% of their Solo values (32,847 vs 32,830; 75,760 vs 75,736). */

export interface Custo {
  /** Central estimate and range, in HBAR. */
  estimado: number; min: number; max: number;
  /** Who pays: the server's operator account, or the wallet that signs. */
  pagador: 'operadora' | 'carteira';
}

export const CUSTOS = {
  // submitBatch (160,018 gas measured) + one HCS audit message
  nota: { estimado: 0.21, min: 0.2, max: 0.3, pagador: 'operadora' },
  // release (76,942 gas measured) + one HCS audit message
  liberacao: { estimado: 0.11, min: 0.1, max: 0.15, pagador: 'operadora' },
  // ScheduleCreate of the TokenMint (US$ 0.01, fee schedule; metadata storage not included)
  nftPreparar: { estimado: 0.14, min: 0.14, max: 0.2, pagador: 'operadora' },
  // ScheduleSign (US$ 0.001, fee schedule), paid by each signer
  nftAssinatura: { estimado: 0.014, min: 0.014, max: 0.02, pagador: 'carteira' },
  // TokenMint of one NFT (US$ 0.02, fee schedule), charged to the schedule payer when the 2nd signature lands
  nftCunhagem: { estimado: 0.29, min: 0.29, max: 0.35, pagador: 'operadora' },
  // expire (33,073 gas measured on Hardhat) x 122 tinybar/gas; no HCS message
  expirar: { estimado: 0.04, min: 0.04, max: 0.06, pagador: 'operadora' },
  // TokenAssociate (US$ 0.05, fee schedule) = 0.717 HBAR; called through HIP-719 associate() from the wallet it is
  // charged as gas, and the schedule's EVM surcharge for HTS calls is not stated, hence the upper bound (not measured)
  nftAssociar: { estimado: 0.72, min: 0.72, max: 0.9, pagador: 'carteira' },
  // CryptoTransfer of one NFT (US$ 0.001, fee schedule)
  nftEntrega: { estimado: 0.014, min: 0.014, max: 0.02, pagador: 'operadora' },
  // Same transfer when the producer has a free automatic association slot (HIP-904): + TokenAssociate US$ 0.05
  nftEntregaAuto: { estimado: 0.73, min: 0.73, max: 0.75, pagador: 'operadora' },
} as const satisfies Record<string, Custo>;

export type AcaoPaga = keyof typeof CUSTOS;
