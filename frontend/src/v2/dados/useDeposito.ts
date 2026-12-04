/* Deposit flow state for the screen: prepare on the backend, sign and send in the wallet (wagmi on
 * Hedera testnet), follow the receipt and record on the backend. The steps themselves live in
 * deposito.ts; this hook only wires them to wagmi and to React state. */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useConfig, useSendTransaction } from 'wagmi';
import { getGasPrice, waitForTransactionReceipt } from 'wagmi/actions';
import { enviarPeloRelay } from '../app/relay';
import { APP_CHAIN } from '../../config/rede';
import {
  clienteDeposito, executarDeposito, falhaDoPreparo, pendentes, registrar,
  type ChamadaDeposito, type Dependencias, type FalhaPreparo, type Fase, type Pendente, type PedidoDeposito, type Recibo,
} from './deposito';

// Hedera reaches consensus in seconds; after this the receipt wait gives way to the ledger read.
export const ESPERA_RECIBO_MS = 120_000;

export type EstadoDeposito =
  | { fase: 'editar' }
  | { fase: 'preparando'; pedido: PedidoDeposito }
  | { fase: 'falhaPreparo'; pedido: PedidoDeposito; motivo: FalhaPreparo }
  | { fase: 'revisar'; pedido: PedidoDeposito; chamada: ChamadaDeposito }
  | (Fase & { pedido?: PedidoDeposito; chamada?: ChamadaDeposito });

export function useDependenciasCarteira(): Dependencias {
  const config = useConfig();
  const { sendTransactionAsync } = useSendTransaction();
  return useMemo(() => ({
    enviar: tx => enviarPeloRelay({
      precoDoGas: () => getGasPrice(config, { chainId: APP_CHAIN.id }),
      enviar: t => sendTransactionAsync({ ...t, chainId: APP_CHAIN.id }),
    }, tx),
    aguardarRecibo: async (hash): Promise<Recibo> => {
      try {
        const r = await waitForTransactionReceipt(config, { hash, chainId: APP_CHAIN.id, timeout: ESPERA_RECIBO_MS });
        return r.status === 'success' ? 'sucesso' : 'revertida';
      } catch (e) {
        if ((e as { name?: string })?.name === 'WaitForTransactionReceiptTimeoutError') return 'tempo';
        throw e;
      }
    },
    confirmar: clienteDeposito.confirmar,
    esperar: ms => new Promise(r => window.setTimeout(r, ms)),
    guardarPendente: pendentes.guardar,
    removerPendente: pendentes.remover,
  }), [config, sendTransactionAsync]);
}

export function useDeposito(usuario: string, deps: Dependencias) {
  const [estado, setEstado] = useState<EstadoDeposito>({ fase: 'editar' });
  // One flow at a time: a second click never sends a second transaction.
  const ocupado = useRef(false);

  const preparar = useCallback(async (pedido: PedidoDeposito) => {
    if (ocupado.current) return;
    ocupado.current = true;
    setEstado({ fase: 'preparando', pedido });
    try {
      const chamada = await clienteDeposito.preparar(pedido);
      setEstado({ fase: 'revisar', pedido, chamada });
    } catch (e) {
      console.error('Preparing the deposit failed:', e);
      setEstado({ fase: 'falhaPreparo', pedido, motivo: falhaDoPreparo(e) });
    } finally {
      ocupado.current = false;
    }
  }, []);

  const assinar = useCallback(async () => {
    if (ocupado.current || estado.fase !== 'revisar') return;
    ocupado.current = true;
    const { pedido, chamada } = estado;
    try {
      await executarDeposito(deps, chamada, pedido, usuario, f => setEstado({ ...f, pedido, chamada }));
    } finally {
      ocupado.current = false;
    }
  }, [deps, estado, usuario]);

  // Asks the backend again for a deposit whose outcome is still unknown.
  const reconciliar = useCallback(async (p: Pendente) => {
    if (ocupado.current) return;
    ocupado.current = true;
    try {
      await registrar(deps, p, true, f => setEstado({ ...f }));
    } finally {
      ocupado.current = false;
    }
  }, [deps]);

  const voltar = useCallback(() => { if (!ocupado.current) setEstado({ fase: 'editar' }); }, []);

  return { estado, preparar, assinar, reconciliar, voltar };
}
