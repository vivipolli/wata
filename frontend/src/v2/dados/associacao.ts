/* Token association by the producer, in their own wallet: the HIP-719 associate() call on the certificate
 * token's EVM address (selector 0x0a754de6) associates msg.sender. The producer pays it. Before anything reaches
 * the wallet, the call must be exactly associate() on this token and the connected wallet must be the producer
 * of the certificate. Success is said only after the receipt; a timeout is an unknown outcome, settled by
 * reading the association again from the Mirror Node, never by sending again. */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useConfig, useSendTransaction } from 'wagmi';
import { getGasPrice, waitForTransactionReceipt } from 'wagmi/actions';
import { APP_CHAIN } from '../../config/rede';
import { enviarPeloRelay } from '../app/relay';
import { falhaDaCarteira, type FalhaCarteira } from './deposito';
import { SELETOR_ASSOCIAR, type Entrega } from './operacoes';
import { ESPERA_RECIBO_MS } from './useDeposito';

const HASH = /^0x[0-9a-fA-F]{64}$/;

export interface DepsAssociar {
  enviar: (tx: { to: `0x${string}`; data: `0x${string}`; account: `0x${string}` }) => Promise<`0x${string}`>;
  aguardarRecibo: (hash: `0x${string}`) => Promise<'sucesso' | 'revertida' | 'tempo'>;
}

export type EstadoAssociar =
  | { fase: 'parado' } | { fase: 'revisar' | 'assinando' }
  | { fase: 'aguardando'; hash: `0x${string}` }
  | { fase: 'associado' | 'revertida' | 'tempo'; hash: `0x${string}` }
  | { fase: 'invalida' } | { fase: 'carteira'; motivo: FalhaCarteira };

/** The wallet may only be asked to call associate() on the certificate token, from the producer's own address. */
export function podeAssociar(e: Entrega, carteira: string | undefined): boolean {
  return !!carteira && carteira.toLowerCase() === e.producerAddress.toLowerCase()
    && e.associateCall.to.toLowerCase() === e.tokenEvmAddress.toLowerCase() && e.associateCall.data.toLowerCase() === SELETOR_ASSOCIAR;
}

export function useDependenciasAssociar(): DepsAssociar {
  const config = useConfig();
  const { sendTransactionAsync } = useSendTransaction();
  return useMemo(() => ({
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

export function useAssociar(deps: DepsAssociar, entrega: Entrega | null, carteira: string | undefined, aoTerminar: () => void) {
  const [estado, setEstado] = useState<EstadoAssociar>({ fase: 'parado' });
  const ocupado = useRef(false);
  const abrir = useCallback(() => {
    if (ocupado.current || !entrega) return;
    setEstado(podeAssociar(entrega, carteira) ? { fase: 'revisar' } : { fase: 'invalida' });
  }, [entrega, carteira]);
  const assinar = useCallback(async () => {
    if (ocupado.current || estado.fase !== 'revisar' || !entrega || !carteira || !podeAssociar(entrega, carteira)) return;
    ocupado.current = true; setEstado({ fase: 'assinando' });
    let hash: `0x${string}`;
    try {
      const h = await deps.enviar({ to: entrega.associateCall.to, data: entrega.associateCall.data, account: carteira as `0x${string}` });
      if (!HASH.test(h)) throw new Error('The wallet returned no transaction hash');
      hash = h;
    } catch (e) {
      const motivo = falhaDaCarteira(e);
      if (motivo !== 'recusada') console.error('Sending the token association failed:', e);
      setEstado({ fase: 'carteira', motivo }); ocupado.current = false; return;
    }
    setEstado({ fase: 'aguardando', hash });
    try {
      const r = await deps.aguardarRecibo(hash);
      setEstado({ fase: r === 'sucesso' ? 'associado' : r === 'revertida' ? 'revertida' : 'tempo', hash });
      if (r !== 'revertida') aoTerminar();
    } catch (e) {
      // Sent: the outcome is unknown, not failed; the association read from the Mirror Node settles it
      console.error('Reading the association receipt failed:', e);
      setEstado({ fase: 'tempo', hash }); aoTerminar();
    } finally { ocupado.current = false; }
  }, [deps, entrega, carteira, estado, aoTerminar]);
  const fechar = useCallback(() => { if (!ocupado.current) setEstado({ fase: 'parado' }); }, []);
  return { estado, abrir, assinar, fechar };
}
