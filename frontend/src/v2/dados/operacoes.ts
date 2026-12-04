/* Operations that had no screen: closing an expired approval window (expire, sent and paid by the server's
 * account), the admin-only escrow calls (closeNoPay, refund, setFunder, deactivateAgreement: the server only
 * prepares the exact call for the 2-of-3 admin account to sign), the signature counter of a scheduled NFT mint
 * and the delivery of a minted NFT to the producer. Answers are checked before use; a malformed one is an
 * error, never a guessed value. Routes: backend/src/routes/agreementOperations.ts and certificates.ts. */
import { decodeFunctionData, parseAbi } from 'viem';
import apiClient from '../../services/api';

const EVM = /^0x[0-9a-fA-F]{40}$/;
const HEX = /^0x[0-9a-fA-F]*$/;
const ENTIDADE = /^\d+\.\d+\.\d+$/;
const UINT = /^\d+$/;

// ------------------------------------------------------------------ expire (paid by the server's account)

export type ResultadoExpirar =
  | { tipo: 'expirado'; transactionId: string; transactionHash: string | null }
  | { tipo: 'ja'; transactionId: string | null }
  | { tipo: 'desconhecido'; transactionId: string };

export function lerExpirar(status: number, d: Record<string, unknown> | undefined): ResultadoExpirar {
  if (status === 202 && d?.outcome === 'unknown' && typeof d.transactionId === 'string') return { tipo: 'desconhecido', transactionId: d.transactionId };
  if (d?.outcome === 'already' && d.state === 'InReview') return { tipo: 'ja', transactionId: typeof d.transactionId === 'string' ? d.transactionId : null };
  if (d?.outcome === 'expired' && d.state === 'InReview' && typeof d.transactionId === 'string') {
    return { tipo: 'expirado', transactionId: d.transactionId, transactionHash: typeof d.transactionHash === 'string' ? d.transactionHash : null };
  }
  throw new Error('Unexpected answer from the expire route');
}

/** Moves a period whose approval window passed without a decision to review. A call after an unknown outcome
 * makes the server read the earlier transaction and the period first; it never resends blindly. */
export async function expirarPeriodo(agreementId: number, periodId: number): Promise<ResultadoExpirar> {
  const r = await apiClient.post(`/agreements/${agreementId}/periods/${periodId}/expire`, {});
  return lerExpirar(r.status, r.data?.data);
}

// ------------------------------------------------------------------ admin calls (prepared, never sent)

export const FUNCOES_ADMIN = ['closeNoPay', 'refund', 'setFunder', 'deactivateAgreement'] as const;
export type FuncaoAdmin = typeof FUNCOES_ADMIN[number];
export type PedidoAdmin =
  | { function: 'closeNoPay'; periodId: number }
  | { function: 'refund'; amount: string }
  | { function: 'setFunder'; newFunder: string }
  | { function: 'deactivateAgreement' };

export interface ChamadaAdmin {
  function: FuncaoAdmin; args: Record<string, string | number>; to: `0x${string}`; callData: `0x${string}`; signer: `0x${string}`;
  checks: Record<string, unknown>;
}

// Same signatures as contracts/contracts/PESEscrowV3.sol; the browser decodes the call itself before showing it
export const ABI_ADMIN = parseAbi([
  'function closeNoPay(uint256 agreementId, uint256 periodId)',
  'function refund(uint256 agreementId, uint256 amount)',
  'function setFunder(uint256 agreementId, address newFunder)',
  'function deactivateAgreement(uint256 agreementId)',
]);

/** The prepared call must encode exactly what the manager asked for, on this agreement; null when it does. */
export function conferirChamadaAdmin(c: unknown, pedido: PedidoAdmin, onchainId: number): string | null {
  const x = c as Partial<ChamadaAdmin> | null;
  if (!x || x.function !== pedido.function || !EVM.test(String(x.to)) || !EVM.test(String(x.signer)) || typeof x.callData !== 'string' || !HEX.test(x.callData)) return 'formato';
  let dec: { functionName: string; args?: readonly unknown[] };
  try { dec = decodeFunctionData({ abi: ABI_ADMIN, data: x.callData as `0x${string}` }); } catch { return 'chamada'; }
  const a = dec.args ?? [];
  if (dec.functionName !== pedido.function || a[0] !== BigInt(onchainId)) return 'chamada';
  if (pedido.function === 'closeNoPay' && a[1] !== BigInt(pedido.periodId)) return 'chamada';
  if (pedido.function === 'refund' && a[1] !== BigInt(pedido.amount)) return 'chamada';
  if (pedido.function === 'setFunder' && String(a[1]).toLowerCase() !== pedido.newFunder.toLowerCase()) return 'chamada';
  return null;
}

export class ChamadaDivergente extends Error {
  constructor(public readonly motivo: string) { super(`The prepared admin call does not match the request (${motivo})`); this.name = 'ChamadaDivergente'; }
}

export async function prepararChamadaAdmin(agreementId: number, onchainId: number, pedido: PedidoAdmin): Promise<ChamadaAdmin> {
  const d = (await apiClient.post(`/agreements/${agreementId}/admin-call`, pedido)).data?.data;
  const motivo = conferirChamadaAdmin(d, pedido, onchainId);
  if (motivo) throw new ChamadaDivergente(motivo);
  return { ...d, checks: d.checks && typeof d.checks === 'object' ? d.checks : {} } as ChamadaAdmin;
}

/** After the admin's setFunder is on-chain: copies the funder from the chain into the agreement record. */
export async function sincronizarFinanciador(agreementId: number): Promise<{ funder: string; changed: boolean }> {
  const d = (await apiClient.post(`/agreements/${agreementId}/sync-funder`, {})).data?.data;
  if (!EVM.test(String(d?.funder)) || typeof d?.changed !== 'boolean') throw new Error('Unexpected answer from sync-funder');
  return d;
}

// ------------------------------------------------------------------ periods of one agreement (free read)

export interface PeriodoContrato {
  periodId: number; state: string; score: number | null; auditHash: string | null; approvalDeadline: string | null; expired: boolean;
}

export async function periodosDoContrato(agreementId: number, signal?: AbortSignal): Promise<PeriodoContrato[]> {
  const d = (await apiClient.get(`/periods/agreement/${agreementId}`, { signal })).data?.data;
  if (!Array.isArray(d?.periods)) throw new Error('Unexpected answer from periods');
  return (d.periods as unknown[]).flatMap((p) => {
    const x = p as Partial<PeriodoContrato> | null;
    if (!x || !Number.isSafeInteger(x.periodId) || typeof x.state !== 'string') return [];
    return [{
      periodId: x.periodId as number, state: x.state, score: typeof x.score === 'number' ? x.score : null,
      auditHash: typeof x.auditHash === 'string' ? x.auditHash : null,
      approvalDeadline: typeof x.approvalDeadline === 'string' ? x.approvalDeadline : null, expired: x.expired === true,
    }];
  });
}

/** Closing without payment needs a rejected or in-review period; an expired window must be expired first. */
export const podeEncerrarSemPagamento = (p: PeriodoContrato) => p.state === 'Rejected' || p.state === 'InReview';

// ------------------------------------------------------------------ NFT: signatures and delivery

export interface Assinaturas { scheduleId: string; collected: number; required: number; executed: boolean; deleted: boolean; expiresAt: number | null; expired: boolean }

export async function lerAssinaturas(certificateId: number, signal?: AbortSignal): Promise<Assinaturas> {
  const d = (await apiClient.get(`/certificates/${certificateId}/signatures`, { signal })).data?.data;
  if (!ENTIDADE.test(String(d?.scheduleId)) || !Number.isInteger(d?.collected) || !Number.isInteger(d?.required) || d.required < 1
    || typeof d.executed !== 'boolean' || typeof d.deleted !== 'boolean' || typeof d.expired !== 'boolean'
    || !(d.expiresAt === null || Number.isFinite(d.expiresAt))) throw new Error('Unexpected answer from certificate signatures');
  return { ...d, collected: Math.min(d.collected, d.required) };
}

export interface Entrega {
  certificateId: number; tokenId: string; serialNumber: number; tokenEvmAddress: `0x${string}`; producerAddress: string;
  producerAccountId: string | null; autoAssociation: boolean; associated: boolean; owner: string | null; delivered: boolean;
  treasuryAccountId: string; associateCall: { to: `0x${string}`; data: `0x${string}` }; deliveryTransactionId: string | null;
}

// HIP-719 (hips.hedera.com/hip/hip-719): associate() called on the token's EVM address associates the caller
export const SELETOR_ASSOCIAR = '0x0a754de6';

export function lerEntrega(d: unknown): Entrega {
  const x = d as Partial<Entrega> | null;
  if (!x || !ENTIDADE.test(String(x.tokenId)) || !Number.isSafeInteger(x.serialNumber) || !EVM.test(String(x.tokenEvmAddress))
    || !EVM.test(String(x.producerAddress)) || typeof x.associated !== 'boolean' || typeof x.delivered !== 'boolean' || typeof x.autoAssociation !== 'boolean'
    || !ENTIDADE.test(String(x.treasuryAccountId)) || !x.associateCall
    // The wallet may only ever be asked to call associate() on this very token
    || String(x.associateCall.to).toLowerCase() !== String(x.tokenEvmAddress).toLowerCase() || String(x.associateCall.data).toLowerCase() !== SELETOR_ASSOCIAR) {
    throw new Error('Unexpected answer from certificate delivery');
  }
  return x as Entrega;
}

export async function lerEntregaDoCertificado(certificateId: number, signal?: AbortSignal): Promise<Entrega> {
  return lerEntrega((await apiClient.get(`/certificates/${certificateId}/delivery`, { signal })).data?.data);
}

export type ResultadoEntrega =
  | { tipo: 'entregue'; transactionId: string; transactionHash: string | null }
  | { tipo: 'ja'; transactionId: string | null }
  | { tipo: 'desconhecido'; transactionId: string };

export function lerResultadoEntrega(status: number, d: Record<string, unknown> | undefined): ResultadoEntrega {
  if (status === 202 && d?.outcome === 'unknown' && typeof d.transactionId === 'string') return { tipo: 'desconhecido', transactionId: d.transactionId };
  if (d?.outcome === 'already') return { tipo: 'ja', transactionId: typeof d.transactionId === 'string' ? d.transactionId : null };
  if (d?.outcome === 'delivered' && typeof d.transactionId === 'string') return { tipo: 'entregue', transactionId: d.transactionId, transactionHash: typeof d.transactionHash === 'string' ? d.transactionHash : null };
  throw new Error('Unexpected answer from certificate deliver');
}

/** Transfers the serial from the treasury to the producer (the server's account pays). */
export async function entregarCertificado(certificateId: number): Promise<ResultadoEntrega> {
  const r = await apiClient.post(`/certificates/${certificateId}/deliver`, {});
  return lerResultadoEntrega(r.status, r.data?.data);
}

export const ehTinybar = (v: unknown): v is string => typeof v === 'string' && UINT.test(v);
