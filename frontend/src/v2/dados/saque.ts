/* Withdrawal of payouts the escrow kept for the producer (withdrawPending), signed by the producer's own
 * wallet. The backend prepares the call after reading the pending amount on the ledger; before anything
 * reaches the wallet, the browser checks the call is exactly withdrawPending() on the escrow, for the
 * connected wallet. Success is said only after the receipt; a timeout is an unknown outcome, never a
 * failure to retry: the pending amount read from the ledger settles it. */
import { useCallback, useMemo, useRef, useState } from 'react';
import { encodeFunctionData, parseAbi } from 'viem';
import { useConfig, useSendTransaction } from 'wagmi';
import { getGasPrice, waitForTransactionReceipt } from 'wagmi/actions';
import apiClient from '../../services/api';
import { APP_CHAIN } from '../../config/rede';
import { enviarPeloRelay } from '../app/relay';
import { falhaDaCarteira, type FalhaCarteira } from './deposito';
import { lerFalha, type Falha } from './gestao';
import { ESPERA_RECIBO_MS } from './useDeposito';

const ABI_SAQUE = parseAbi(['function withdrawPending()']);
export const DADOS_SAQUE = encodeFunctionData({ abi: ABI_SAQUE, functionName: 'withdrawPending' });
const EVM = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

export interface ChamadaSaque { contract: `0x${string}`; callData: `0x${string}`; signer: `0x${string}`; amountTinybar: string }

/** The prepared call must be withdrawPending() for this wallet; anything else never reaches the wallet. */
export function chamadaValida(c: unknown, carteira: string): c is ChamadaSaque {
  const x = c as Partial<ChamadaSaque & { function: string }> | null;
  return !!x && x.function === 'withdrawPending' && EVM.test(String(x.contract)) && String(x.callData).toLowerCase() === DADOS_SAQUE.toLowerCase()
    && String(x.signer).toLowerCase() === carteira.toLowerCase() && /^[1-9]\d*$/.test(String(x.amountTinybar));
}

export interface DepsSaque {
  preparar: () => Promise<unknown>;
  enviar: (tx: { to: `0x${string}`; data: `0x${string}`; account: `0x${string}` }) => Promise<`0x${string}`>;
  aguardarRecibo: (hash: `0x${string}`) => Promise<'sucesso' | 'revertida' | 'tempo'>;
}

export type EstadoSaque =
  | { fase: 'parado' } | { fase: 'preparando' }
  | { fase: 'revisar' | 'assinando'; chamada: ChamadaSaque }
  | { fase: 'aguardando'; chamada: ChamadaSaque; hash: `0x${string}` }
  | { fase: 'sacado' | 'revertida' | 'tempo'; chamada: ChamadaSaque; hash: `0x${string}` }
  | { fase: 'falhaPreparo'; falha: Falha } | { fase: 'invalida' }
  | { fase: 'carteira'; motivo: FalhaCarteira };

export function useDependenciasSaque(): DepsSaque {
  const config = useConfig();
  const { sendTransactionAsync } = useSendTransaction();
  return useMemo(() => ({
    preparar: async () => (await apiClient.post('/payments/withdraw-call', {})).data?.data,
    enviar: tx => enviarPeloRelay({
      precoDoGas: () => getGasPrice(config, { chainId: APP_CHAIN.id }),
      enviar: t => sendTransactionAsync({ ...t, chainId: APP_CHAIN.id }),
    }, tx),
    aguardarRecibo: async hash => {
      try {
        const r = await waitForTransactionReceipt(config, { hash, chainId: APP_CHAIN.id, timeout: ESPERA_RECIBO_MS });
        return r.status === 'success' ? 'sucesso' : 'revertida';
      } catch (e) {
        if ((e as { name?: string })?.name === 'WaitForTransactionReceiptTimeoutError') return 'tempo';
        throw e;
      }
    },
  }), [config, sendTransactionAsync]);
}

export function useSaque(deps: DepsSaque, carteira: string | undefined, aoTerminar: () => void) {
  const [estado, setEstado] = useState<EstadoSaque>({ fase: 'parado' });
  const ocupado = useRef(false);

  const preparar = useCallback(async () => {
    if (ocupado.current || !carteira) return;
    ocupado.current = true; setEstado({ fase: 'preparando' });
    try {
      const c = await deps.preparar();
      setEstado(chamadaValida(c, carteira) ? { fase: 'revisar', chamada: c } : { fase: 'invalida' });
    } catch (e) {
      const f = lerFalha(e);
      if (f.status === undefined || f.status >= 500) console.error('Preparing the withdrawal failed:', e);
      setEstado({ fase: 'falhaPreparo', falha: f });
    } finally { ocupado.current = false; }
  }, [deps, carteira]);

  const assinar = useCallback(async () => {
    if (ocupado.current || estado.fase !== 'revisar' || !carteira) return;
    ocupado.current = true; const { chamada } = estado; setEstado({ fase: 'assinando', chamada });
    let hash: `0x${string}`;
    try {
      const h = await deps.enviar({ to: chamada.contract, data: chamada.callData, account: carteira as `0x${string}` });
      if (!HASH.test(h)) throw new Error('The wallet returned no transaction hash');
      hash = h;
    } catch (e) {
      const motivo = falhaDaCarteira(e);
      if (motivo !== 'recusada') console.error('Sending the withdrawal failed:', e);
      setEstado({ fase: 'carteira', motivo }); ocupado.current = false; return;
    }
    setEstado({ fase: 'aguardando', chamada, hash });
    try {
      const r = await deps.aguardarRecibo(hash);
      setEstado({ fase: r === 'sucesso' ? 'sacado' : r === 'revertida' ? 'revertida' : 'tempo', chamada, hash });
      if (r !== 'revertida') aoTerminar();
    } catch (e) {
      // The transaction was sent: its outcome is unknown, not failed
      console.error('Reading the withdrawal receipt failed:', e);
      setEstado({ fase: 'tempo', chamada, hash }); aoTerminar();
    } finally { ocupado.current = false; }
  }, [deps, carteira, estado, aoTerminar]);

  const fechar = useCallback(() => { if (!ocupado.current) setEstado({ fase: 'parado' }); }, []);
  return { estado, preparar, assinar, fechar };
}
