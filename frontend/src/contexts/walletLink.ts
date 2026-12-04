/* Linking a wallet to the account. The backend only accepts an address with proof of ownership:
 * the user signs the exact challenge message it returns, in the wallet. Linking runs only on an
 * explicit user action, never on page load; these pure helpers keep the decisions testable. */
import axios from 'axios';

export type StatusEndereco = 'semCarteira' | 'vinculado' | 'semEndereco' | 'diferente';

export function statusEndereco(guardado: string | null | undefined, carteira: string | null | undefined): StatusEndereco {
  if (!carteira) return 'semCarteira';
  if (!guardado) return 'semEndereco';
  return guardado.toLowerCase() === carteira.toLowerCase() ? 'vinculado' : 'diferente';
}

// cancelado: the user declined in the wallet; expirado: the challenge expired, a retry gets a new one;
// emUso: the address belongs to another account; bloqueado: an agreement references the current
// address, so only a manager may change it; limite: rate limited; falha: anything else.
export type CodigoVinculo = 'cancelado' | 'expirado' | 'emUso' | 'bloqueado' | 'limite' | 'falha';

export type EstadoVinculo =
  | { tipo: 'ocioso' }
  | { tipo: 'preparando' }
  | { tipo: 'assinando' }
  | { tipo: 'enviando' }
  | { tipo: 'vinculado' }
  | { tipo: 'erro'; codigo: CodigoVinculo };

const EM_CURSO = new Set<EstadoVinculo['tipo']>(['preparando', 'assinando', 'enviando']);
export const vinculoEmCurso = (e: EstadoVinculo) => EM_CURSO.has(e.tipo);

// EIP-1193 user rejection (code 4001), as raised by the wallet or wrapped by viem/wagmi.
function rejeitadoNaCarteira(err: unknown): boolean {
  for (let e: any = err, i = 0; e && i < 6; e = e.cause, i++) {
    if (e.code === 4001 || e.name === 'UserRejectedRequestError') return true;
  }
  return false;
}

export function classificarErroVinculo(err: unknown): CodigoVinculo {
  if (rejeitadoNaCarteira(err)) return 'cancelado';
  if (!axios.isAxiosError(err) || !err.response) return 'falha';
  const { status, data } = err.response as { status: number; data?: { code?: string; error?: string } };
  if (status === 409) return 'emUso';
  if (status === 403) return 'bloqueado';
  if (status === 429) return 'limite';
  if (status === 410 || data?.code === 'NONCE_EXPIRED' || (status === 400 && /expir/i.test(data?.error ?? ''))) return 'expirado';
  return 'falha';
}
