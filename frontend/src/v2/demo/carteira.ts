/* Simulated wallet of the demo: a wagmi connector and transport backed by an in-memory EIP-1193 provider.
 * It is connected from the start with the demo user's (fictitious) address on the app's chain. It answers the
 * few reads the screens make before signing (chain id, gas price) and, when a screen asks it to send a
 * transaction, announces what would have been signed (acoes.ts) and never answers: nothing is signed, nothing
 * reaches the relay. Any other method is refused. Nothing is stored in the browser (storage: null). */
import { createConfig, createConnector, type Config } from 'wagmi';
import { custom, decodeFunctionData, fromHex, numberToHex, parseAbi, type EIP1193RequestFn } from 'viem';
import { APP_CHAIN } from '../../config/rede';
import { ABI_DECIDE, ABI_REOPEN, CODIGO_VEREDITO } from '../dados/gestor';
import { anunciar, nuncaResponde, type AcaoDemo } from './acoes';

// Relay price of 122 tinybar per gas (Mirror Node, 2026-11-03), in weibar (1 tinybar = 10^10 weibar)
const PRECO_GAS_WEIBAR = 122n * 10n ** 10n;
const ABI_ESCROW = parseAbi(['function deposit(uint256 agreementId) payable', 'function withdrawPending()']);

class RecusadoNaDemo extends Error {
  code = 4200;
  constructor(metodo: string) { super(`Demo wallet: ${metodo} is not available`); this.name = 'RecusadoNaDemo'; }
}

/** What a transaction would have done, from its call data. */
export function acaoDaTransacao(tx: { data?: string; value?: string }): AcaoDemo {
  const data = (tx.data ?? '0x') as `0x${string}`;
  const tinybar = tx.value ? (fromHex(tx.value as `0x${string}`, 'bigint') / 10n ** 10n).toString() : '0';
  try {
    const d = decodeFunctionData({ abi: ABI_ESCROW, data });
    if (d.functionName === 'deposit') return { tipo: 'deposito', detalhe: { tinybar } };
    return { tipo: 'saque' };
  } catch (naoEscrow) {
    // Not an escrow call: the decision gate is the only other contract a demo screen signs for
    try {
      const d = decodeFunctionData({ abi: ABI_DECIDE, data });
      return { tipo: d.args[4] === CODIGO_VEREDITO.approve ? 'decisaoAprovar' : 'decisaoRejeitar' };
    } catch (naoDecisao) {
      try {
        decodeFunctionData({ abi: ABI_REOPEN, data });
        return { tipo: 'reabertura' };
      } catch (naoReabertura) {
        console.error('Demo wallet: transaction of an unknown contract', naoEscrow, naoDecisao, naoReabertura);
        return { tipo: 'carteira' };
      }
    }
  }
}

export function criarProvedor(endereco: `0x${string}`) {
  let rede: number = APP_CHAIN.id;
  const request = (async ({ method, params }: { method: string; params?: unknown }) => {
    const p = (params ?? []) as unknown[];
    switch (method) {
      case 'eth_chainId': return numberToHex(rede);
      case 'net_version': return String(rede);
      case 'eth_accounts': case 'eth_requestAccounts': return [endereco];
      case 'wallet_switchEthereumChain': rede = fromHex((p[0] as { chainId: `0x${string}` }).chainId, 'number'); return null;
      case 'eth_gasPrice': return numberToHex(PRECO_GAS_WEIBAR);
      case 'eth_blockNumber': return '0x1';
      case 'eth_sendTransaction': {
        anunciar(acaoDaTransacao(p[0] as { data?: string; value?: string }));
        return nuncaResponde();
      }
      default: throw new RecusadoNaDemo(method);
    }
  }) as EIP1193RequestFn;
  return { request, on: () => undefined, removeListener: () => undefined };
}

function conectorDemo(endereco: `0x${string}`) {
  const provedor = criarProvedor(endereco);
  let conectado = true;
  return createConnector(config => ({
    id: 'demo', name: 'Carteira simulada', type: 'demo',
    async connect(parametros?: { chainId?: number; isReconnecting?: boolean; withCapabilities?: boolean }) {
      conectado = true;
      const chainId = parametros?.chainId ?? APP_CHAIN.id;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { accounts: [endereco], chainId } as any;
    },
    async disconnect() { conectado = false; },
    async getAccounts() { return conectado ? [endereco] : []; },
    async getChainId() { return APP_CHAIN.id; },
    async getProvider() { return provedor; },
    async isAuthorized() { return conectado; },
    async switchChain({ chainId }) {
      const chain = config.chains.find(c => c.id === chainId);
      if (!chain) throw new RecusadoNaDemo('wallet_switchEthereumChain');
      return chain;
    },
    onAccountsChanged() { /* the simulated account never changes */ },
    onChainChanged() { /* the simulated chain never changes */ },
    onDisconnect() { conectado = false; },
  }));
}

/** wagmi configuration of the demo: the app's chain, the simulated wallet, an in-memory transport, no storage. */
export function configDemo(endereco: `0x${string}`): Config {
  return createConfig({
    chains: [APP_CHAIN],
    connectors: [conectorDemo(endereco)],
    transports: { [APP_CHAIN.id]: custom(criarProvedor(endereco)) },
    multiInjectedProviderDiscovery: false,
    storage: null,
  }) as unknown as Config;
}
