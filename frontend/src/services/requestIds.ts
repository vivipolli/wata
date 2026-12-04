/* The request id of the last failed API call that carried one. The backend logs the full error under this id
 * and answers a generic message, so support needs the id to find the real cause. Kept in memory only. */
import { create } from 'zustand';

interface UltimoErro { requestId: string | null; em: number; registrar: (requestId: unknown, em: number) => void; }

export const useUltimoErro = create<UltimoErro>((set) => ({
  requestId: null,
  em: 0,
  registrar: (requestId, em) => {
    if (typeof requestId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(requestId)) set({ requestId, em });
  },
}));

// Called by the API client for every failed response.
export function registrarFalhaDaApi(body: unknown, agora: number): void {
  const id = body && typeof body === 'object' ? (body as { requestId?: unknown }).requestId : undefined;
  useUltimoErro.getState().registrar(id, agora);
}

// An id older than this belongs to some other failure and is not shown next to the current one.
export const VALIDADE_MS = 60_000;
export function codigoRecente(estado: { requestId: string | null; em: number }, agora: number): string | null {
  return estado.requestId && agora - estado.em <= VALIDADE_MS ? estado.requestId : null;
}
