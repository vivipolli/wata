/* Real wallet state for the v2 shell, read from wagmi. Signing always happens in the wallet:
 * nothing here asks for or stores a key. */
import { useAccount, useConnect, useDisconnect, useSwitchChain } from 'wagmi';
import { APP_CHAIN } from '../../config/rede';
import type { EstadoCarteira } from '../ds';

interface Leitura { isConnected: boolean; isConnecting: boolean; isReconnecting: boolean; chainId?: number }

// Pure mapping, kept apart from the hook so it can be tested without a wallet.
export function estadoCarteira(a: Leitura, chainEsperada: number = APP_CHAIN.id): EstadoCarteira {
  if (a.isConnecting || a.isReconnecting) return 'conectando';
  if (!a.isConnected) return 'desconectada';
  return a.chainId === chainEsperada ? 'conectada' : 'redeErrada';
}

export function useCarteira() {
  const conta = useAccount();
  const { connect, connectors, isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();
  const estado = isPending ? 'conectando' : estadoCarteira(conta);
  return {
    estado,
    endereco: conta.address,
    conectar: () => {
      const mm = connectors.find(c => c.type === 'metaMask') ?? connectors[0];
      if (mm) connect({ connector: mm, chainId: APP_CHAIN.id });
    },
    desconectar: () => disconnect(),
    trocarRede: () => switchChain({ chainId: APP_CHAIN.id }),
  };
}
