/* Issuance of the NFT certificate of a released payment (MANAGER), through the backend routes:
 *  prepare (POST /certificates/payment/:id/prepare): stores the HIP-412 metadata and schedules the mint;
 *    the server's account pays the schedule.
 *  signatures: 2 of the 3 holders of the token supply key sign the schedule in their Hedera wallets
 *    (ScheduleSign, outside this app); the second signature executes the mint.
 *  confirm (POST /certificates/:id/confirm): reads the schedule on the ledger and records the serial
 *    only when it checks out. Free: Mirror Node only.
 * Where issuance is not configured on the server, both routes answer 503 NOT_CONFIGURED and nothing is sent. */
import apiClient from '../../services/api';
import { statusHttp } from './detalhe';
import { lerFalha, type Falha } from './gestao';
import type { CertificadoApi } from './certificados';

const ENTIDADE = /^\d+\.\d+\.\d+$/;

export interface Preparado { certificateId: number; metadataUri: string; scheduleId: string; scheduledTransactionId: string }
export type Conferencia =
  | { status: 'awaiting_signatures'; expiresAt: number | null }
  | { status: 'failed'; reason: string }
  | { status: 'minted'; tokenId: string; serialNumber: number; metadataUri: string };

export async function prepararCertificado(paymentId: number): Promise<Preparado> {
  const d = (await apiClient.post(`/certificates/payment/${paymentId}/prepare`, {})).data?.data;
  if (!Number.isSafeInteger(d?.certificateId) || typeof d?.metadataUri !== 'string' || !ENTIDADE.test(String(d?.scheduleId)) || typeof d?.scheduledTransactionId !== 'string') {
    throw new Error('Unexpected answer from certificate prepare');
  }
  return d;
}

export async function conferirCertificado(certificateId: number): Promise<Conferencia> {
  const d = (await apiClient.post(`/certificates/${certificateId}/confirm`, {})).data?.data;
  if (d?.status === 'awaiting_signatures' && (d.expiresAt === null || d.expiresAt === undefined || Number.isFinite(d.expiresAt))) return { status: d.status, expiresAt: d.expiresAt ?? null };
  if (d?.status === 'failed' && typeof d.reason === 'string') return d;
  if (d?.status === 'minted' && ENTIDADE.test(String(d.tokenId)) && Number.isSafeInteger(d.serialNumber) && typeof d.metadataUri === 'string') return d;
  throw new Error('Unexpected answer from certificate confirm');
}

/** Where the issuance of one payment stands, read from the certificate the backend holds for it. */
export type Etapa =
  | { tipo: 'carregando' }
  | { tipo: 'preparar' }
  | { tipo: 'assinaturas'; certificado: CertificadoApi }
  | { tipo: 'emitido'; certificado: CertificadoApi }
  | { tipo: 'falhou'; certificado: CertificadoApi }
  | { tipo: 'pagamentoNaoEncontrado' }
  | { tipo: 'integridade' }
  | { tipo: 'erro'; falha: Falha };

export async function etapaDoPagamento(paymentId: number): Promise<Etapa> {
  try {
    const d = (await apiClient.get(`/certificates/payment/${paymentId}`)).data?.data as CertificadoApi | undefined;
    if (!d || !Number.isSafeInteger(d.id) || typeof d.status !== 'string') throw new Error('Unexpected answer from GET /certificates/payment/:id');
    if (d.status === 'minted') return { tipo: 'emitido', certificado: d };
    if (d.status === 'scheduled') return { tipo: 'assinaturas', certificado: d };
    if (d.status === 'failed') return { tipo: 'falhou', certificado: d };
    // 'prepared': metadata stored but the schedule was not created yet; prepare resumes with the same bytes
    return { tipo: 'preparar' };
  } catch (e) {
    const f = lerFalha(e);
    if (statusHttp(e) === 404 && f.codigo === 'NOT_ISSUED') return { tipo: 'preparar' };
    if (statusHttp(e) === 404) return { tipo: 'pagamentoNaoEncontrado' };
    if (f.codigo === 'INTEGRITY_FAILED') return { tipo: 'integridade' };
    if (f.status === undefined || f.status >= 500) console.error('Reading the certificate of the payment failed:', e);
    return { tipo: 'erro', falha: f };
  }
}

/** HashScan page of a schedule, only for an id in the ledger's format. */
export const linkAgenda = (scheduleId: unknown): string | null => (typeof scheduleId === 'string' && ENTIDADE.test(scheduleId) ? `https://hashscan.io/testnet/schedule/${scheduleId}` : null);
