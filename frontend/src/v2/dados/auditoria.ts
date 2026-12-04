/* The audit document of a scored period: the canonical JSON the oracle stored (rule, every measurement used and
 * the result), read through GET /oracle/batch/:id/audit-document. Its SHA-256 is the audit hash the escrow
 * holds; the browser recomputes it, so anyone with access can check the period without trusting the screen. */
import apiClient from '../../services/api';
import { sha256Hex } from './gestor';

export type Conferencia = { tipo: 'confere' | 'diverge'; documento: string; calculado: string; registrado: string };

export async function conferirDocumento(batchId: number): Promise<Conferencia> {
  const d = (await apiClient.get(`/oracle/batch/${batchId}/audit-document`)).data?.data;
  if (typeof d?.document !== 'string' || typeof d?.auditHash !== 'string') throw new Error('Unexpected answer from the audit document route');
  const calculado = await sha256Hex(d.document);
  const registrado = d.auditHash.replace(/^0x/i, '').toLowerCase();
  return { tipo: calculado === registrado ? 'confere' : 'diverge', documento: d.document, calculado, registrado };
}

/** Readable form of the canonical JSON; the fingerprint is always computed on the exact stored text. */
export function legivel(documento: string): string {
  try { return JSON.stringify(JSON.parse(documento), null, 2); } catch { return documento; }
}
