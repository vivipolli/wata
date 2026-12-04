/* Deposit flow of the funder. The backend prepares the call after checking the chain (this account
 * is the funder, the agreement is active); the wallet signs and sends it; the backend records it
 * only after reading the ledger record. Nothing here holds or asks for a key, and success is never
 * claimed before the backend has read the deposit from the ledger. */
import { encodeFunctionData, parseAbi } from 'viem';
import apiClient from '../../services/api';
import { statusHttp } from './detalhe';
import { tinybarParaWeibar } from './unidades';

const ABI_DEPOSITO = parseAbi(['function deposit(uint256 agreementId) payable']);
const ENDERECO = /^0x[0-9a-fA-F]{40}$/;
const HASH_TX = /^0x[0-9a-fA-F]{64}$/;

// Answer of POST /payments/deposit-call/:agreementId
export interface ChamadaDeposito {
  contract: `0x${string}`;
  function: 'deposit';
  args: { agreementId: number };
  payableTinybar: string;
  callData: `0x${string}`;
  signer: `0x${string}`;
}

// What the screen asked for; the prepared call must match it exactly.
export interface PedidoDeposito { acordoId: number; onchainId: number; tinybar: string; conta: string }

// Checks the prepared call against the request and against an independent encoding of
// deposit(onchainId). Any difference stops the flow before the wallet is opened.
export function validarChamada(dados: unknown, pedido: PedidoDeposito): ChamadaDeposito | null {
  const c = dados as Partial<ChamadaDeposito> | null;
  if (!c || typeof c !== 'object') return null;
  if (typeof c.contract !== 'string' || !ENDERECO.test(c.contract)) return null;
  if (c.function !== 'deposit') return null;
  if (c.args?.agreementId !== pedido.onchainId) return null;
  if (c.payableTinybar !== pedido.tinybar) return null;
  // The signer must equal the screen's account, itself a checked 0x address
  if (typeof c.signer !== 'string' || c.signer.toLowerCase() !== pedido.conta.toLowerCase()) return null;
  const esperado = encodeFunctionData({ abi: ABI_DEPOSITO, functionName: 'deposit', args: [BigInt(pedido.onchainId)] });
  if (typeof c.callData !== 'string' || c.callData.toLowerCase() !== esperado.toLowerCase()) return null;
  return c as ChamadaDeposito;
}

export type FalhaPreparo = 'naoFinanciador' | 'inativo' | 'semEndereco' | 'naoVinculado' | 'naoEncontrado' | 'valorInvalido' | 'respostaInvalida' | 'erro';

const motivo = (e: unknown): string | undefined => {
  const r = (e as { response?: { data?: { data?: { reason?: unknown } } } })?.response?.data?.data?.reason;
  return typeof r === 'string' ? r : undefined;
};

const MOTIVO_PREPARO: Record<string, FalhaPreparo> = {
  not_funder: 'naoFinanciador', inactive: 'inativo', no_wallet: 'semEndereco',
  not_linked: 'naoVinculado', not_found: 'naoEncontrado', invalid_amount: 'valorInvalido',
};

// Maps the refusals of deposit-call (payments.ts) to explicit states, by the named reason.
export function falhaDoPreparo(e: unknown): FalhaPreparo {
  if ((e as { respostaInvalida?: boolean })?.respostaInvalida) return 'respostaInvalida';
  const r = motivo(e);
  return (r && Object.prototype.hasOwnProperty.call(MOTIVO_PREPARO, r)) ? MOTIVO_PREPARO[r] : 'erro';
}

export type Confirmacao =
  | { tipo: 'registrado'; investmentId: number; amount: string; transactionId: string; transactionHash: string }
  | { tipo: 'jaRegistrado'; transactionId?: string }
  | { tipo: 'aindaNao' }            // ledger has no record yet (404) or could not be read (502, network)
  | { tipo: 'falhou'; ledgerStatus?: string }
  | { tipo: 'naoDeposito' }
  | { tipo: 'outraConta' }
  | { tipo: 'erro' };

// Maps the answers of deposits/confirm (payments.ts) to explicit outcomes, by the named reason.
export function lerConfirmacao(e: unknown): Confirmacao {
  const r = motivo(e); const s = statusHttp(e);
  if (r === 'already_recorded') {
    const id = (e as { response?: { data?: { data?: { transactionId?: unknown } } } }).response?.data?.data?.transactionId;
    return { tipo: 'jaRegistrado', transactionId: typeof id === 'string' ? id : undefined };
  }
  if (r === 'ledger_failed') {
    const ls = (e as { response?: { data?: { data?: { ledgerStatus?: unknown } } } }).response?.data?.data?.ledgerStatus;
    return { tipo: 'falhou', ledgerStatus: typeof ls === 'string' ? ls : undefined };
  }
  if (r === 'not_a_deposit') return { tipo: 'naoDeposito' };
  if (r === 'other_funder') return { tipo: 'outraConta' };
  if (r === 'not_found' || r === 'ledger_unavailable' || s === undefined || s === 502 || s === 503 || s === 504) return { tipo: 'aindaNao' };
  return { tipo: 'erro' };
}

export const clienteDeposito = {
  async preparar(pedido: PedidoDeposito): Promise<ChamadaDeposito> {
    const r = await apiClient.post(`/payments/deposit-call/${pedido.acordoId}`, { amountTinybar: pedido.tinybar });
    const c = r.data?.success ? validarChamada(r.data.data, pedido) : null;
    if (!c) throw Object.assign(new Error('The prepared deposit call does not match the request'), { respostaInvalida: true });
    return c;
  },
  async confirmar(acordoId: number, hash: string): Promise<Confirmacao> {
    try {
      const r = await apiClient.post('/payments/deposits/confirm', { agreementId: acordoId, transactionId: hash });
      const d = r.data?.data;
      const valido = r.data?.success && d && typeof d.amount === 'string' && /^\d+$/.test(d.amount) && typeof d.transactionId === 'string' && Number.isSafeInteger(d.investmentId);
      if (valido) {
        return { tipo: 'registrado', investmentId: d.investmentId, amount: d.amount, transactionId: d.transactionId, transactionHash: String(d.transactionHash ?? '') };
      }
      return { tipo: 'erro' };
    } catch (e) {
      return lerConfirmacao(e);
    }
  },
};

export type FalhaCarteira = 'recusada' | 'redeErrada' | 'semSaldo' | 'contaDiferente' | 'incerta';

// Wallet and viem errors carry their cause chain; the first recognised link decides.
export function falhaDaCarteira(e: unknown): FalhaCarteira {
  const vistos = new Set<unknown>();
  for (let x: unknown = e; x && typeof x === 'object' && !vistos.has(x); x = (x as { cause?: unknown }).cause) {
    vistos.add(x);
    const { name, code, message } = x as { name?: string; code?: number; message?: string };
    if (code === 4001 || name === 'UserRejectedRequestError') return 'recusada';
    if (name === 'ChainMismatchError' || name === 'ConnectorChainMismatchError' || code === 4901) return 'redeErrada';
    if (name === 'InsufficientFundsError' || /insufficient funds/i.test(message ?? '')) return 'semSaldo';
    if (name === 'ConnectorAccountNotFoundError') return 'contaDiferente';
  }
  // Anything else: the wallet may or may not have broadcast the transaction.
  return 'incerta';
}

// Deposits sent but not yet recorded survive a reload, so they can be reconciled later. Only public
// data is kept (agreement, hash, amount); never a key or a session token.
export interface Pendente { usuario: string; acordoId: number; onchainId: number; hash: string; tinybar: string; enviadoEm: string }
const CHAVE_PENDENTES = 'wata.v2.depositosPendentes';

const ehPendente = (p: unknown): p is Pendente => {
  const x = p as Pendente;
  return !!x && typeof x.usuario === 'string' && Number.isSafeInteger(x.acordoId) && Number.isSafeInteger(x.onchainId)
    && typeof x.hash === 'string' && HASH_TX.test(x.hash) && typeof x.tinybar === 'string' && /^\d+$/.test(x.tinybar) && typeof x.enviadoEm === 'string';
};

function lerTodos(): Pendente[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(CHAVE_PENDENTES) ?? '[]');
    return Array.isArray(v) ? v.filter(ehPendente) : [];
  } catch (error) {
    // Blocked or corrupted storage: no pending deposits can be read; the screen still reconciles from the server.
    console.warn('Pending deposits could not be read from browser storage', error);
    return [];
  }
}

// false when the browser refused to store it; the screen then says so instead of implying it is kept.
function gravarTodos(lista: Pendente[]): boolean {
  try { window.localStorage.setItem(CHAVE_PENDENTES, JSON.stringify(lista)); return true; } catch (error) { console.warn('Pending deposits could not be stored in the browser', error); return false; }
}

export const pendentes = {
  listar: (usuario: string) => lerTodos().filter(p => p.usuario === usuario),
  guardar: (p: Pendente) => gravarTodos([...lerTodos().filter(x => x.hash !== p.hash), p]),
  remover: (hash: string) => { gravarTodos(lerTodos().filter(x => x.hash !== hash)); },
};

export type Recibo = 'sucesso' | 'revertida' | 'tempo';

export interface Dependencias {
  // account pins the sender: the wallet refuses (ConnectorAccountNotFoundError) instead of sending
  // from whatever account it has selected at that moment.
  enviar: (tx: { to: `0x${string}`; data: `0x${string}`; value: bigint; account: `0x${string}` }) => Promise<`0x${string}`>;
  aguardarRecibo: (hash: `0x${string}`) => Promise<Recibo>;
  confirmar: (acordoId: number, hash: string) => Promise<Confirmacao>;
  esperar: (ms: number) => Promise<void>;
  guardarPendente: (p: Pendente) => boolean;
  removerPendente: (hash: string) => void;
}

export type Fase =
  | { fase: 'assinando' }
  | { fase: 'falhaCarteira'; motivo: FalhaCarteira }
  | { fase: 'aguardandoRede'; hash: string; guardado: boolean }
  | { fase: 'registrando'; hash: string; guardado: boolean; tentativa: number }
  // esperadoTinybar: what was sent, so the screen can flag a recorded amount that differs from it
  | { fase: 'registrado'; hash: string; resultado: Extract<Confirmacao, { tipo: 'registrado' }>; esperadoTinybar: string }
  | { fase: 'jaRegistrado'; hash: string; transactionId?: string }
  | { fase: 'revertida'; hash: string; ledgerStatus?: string }
  | { fase: 'indefinido'; hash: string; guardado: boolean; porque: 'semRegistro' }
  | { fase: 'recusadaServidor'; hash: string; guardado: boolean; porque: 'naoDeposito' | 'outraConta' | 'erro' };

// The Mirror Node trails consensus by a few seconds; the record is retried this many times.
export const TENTATIVAS_REGISTRO = 6;
export const INTERVALO_REGISTRO_MS = 4000;

// Asks the backend to record a sent deposit, retrying while the ledger has no record yet. Final
// outcomes clear the pending entry; an unknown outcome keeps it for a later reconciliation.
export async function registrar(deps: Dependencias, p: Pendente, guardado: boolean, aoMudar: (f: Fase) => void): Promise<Fase> {
  let fim: Fase | null = null;
  for (let i = 1; i <= TENTATIVAS_REGISTRO && !fim; i++) {
    aoMudar({ fase: 'registrando', hash: p.hash, guardado, tentativa: i });
    const c = await deps.confirmar(p.acordoId, p.hash);
    if (c.tipo === 'registrado') fim = { fase: 'registrado', hash: p.hash, resultado: c, esperadoTinybar: p.tinybar };
    else if (c.tipo === 'jaRegistrado') fim = { fase: 'jaRegistrado', hash: p.hash, transactionId: c.transactionId };
    else if (c.tipo === 'falhou') fim = { fase: 'revertida', hash: p.hash, ledgerStatus: c.ledgerStatus };
    else if (c.tipo === 'naoDeposito' || c.tipo === 'outraConta' || c.tipo === 'erro') fim = { fase: 'recusadaServidor', hash: p.hash, guardado, porque: c.tipo };
    else if (i < TENTATIVAS_REGISTRO) await deps.esperar(INTERVALO_REGISTRO_MS);
  }
  if (!fim) {
    const f: Fase = { fase: 'indefinido', hash: p.hash, guardado, porque: 'semRegistro' };
    aoMudar(f); return f;
  }
  // A refusal for an unknown reason ('erro') keeps the entry: the deposit may still be real.
  if (!(fim.fase === 'recusadaServidor' && fim.porque === 'erro')) deps.removerPendente(p.hash);
  aoMudar(fim); return fim;
}

// Signs and sends the prepared call, then follows it until the backend has recorded it.
export async function executarDeposito(deps: Dependencias, chamada: ChamadaDeposito, pedido: PedidoDeposito, usuario: string, aoMudar: (f: Fase) => void): Promise<Fase> {
  aoMudar({ fase: 'assinando' });
  let hash: `0x${string}`;
  try {
    hash = await deps.enviar({ to: chamada.contract, data: chamada.callData, value: tinybarParaWeibar(chamada.payableTinybar), account: chamada.signer });
  } catch (e) {
    console.error('The wallet did not send the deposit:', e);
    const f: Fase = { fase: 'falhaCarteira', motivo: falhaDaCarteira(e) };
    aoMudar(f); return f;
  }
  if (!HASH_TX.test(hash)) {
    // A wallet that answers without a valid hash leaves the outcome unknown.
    const f: Fase = { fase: 'falhaCarteira', motivo: 'incerta' };
    aoMudar(f); return f;
  }
  const p: Pendente = { usuario, acordoId: pedido.acordoId, onchainId: pedido.onchainId, hash, tinybar: chamada.payableTinybar, enviadoEm: new Date().toISOString() };
  const guardado = deps.guardarPendente(p);
  aoMudar({ fase: 'aguardandoRede', hash, guardado });
  let recibo: Recibo;
  try {
    recibo = await deps.aguardarRecibo(hash);
  } catch (e) {
    console.error(`Waiting for the receipt of ${hash} failed:`, e);
    recibo = 'tempo';
  }
  if (recibo === 'revertida') {
    deps.removerPendente(hash);
    const f: Fase = { fase: 'revertida', hash };
    aoMudar(f); return f;
  }
  // A receipt timeout is not a failure: the backend reads the ledger itself.
  return registrar(deps, p, guardado, aoMudar);
}
