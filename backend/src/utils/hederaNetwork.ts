import { AccountId, Client } from '@hashgraph/sdk'

export type HederaNetwork = 'testnet' | 'mainnet' | 'local'

const NETWORKS: readonly HederaNetwork[] = ['testnet', 'mainnet', 'local']
const PUBLIC_CHAIN_IDS: Record<'testnet' | 'mainnet', number> = { testnet: 296, mainnet: 295 }
const LOOPBACK_NODE = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/

/**
 * Reads HEDERA_NETWORK and fails fast on a missing or unknown value, so the service can never
 * silently write to a different ledger than the one it was configured for. 'local' is a Solo
 * network on this machine, used to rehearse the same code before any testnet transaction.
 */
export function resolveHederaNetwork(value: string | undefined = process.env.HEDERA_NETWORK): HederaNetwork {
  if (!NETWORKS.includes(value as HederaNetwork)) {
    throw new Error(`HEDERA_NETWORK must be one of: ${NETWORKS.join(', ')}`)
  }
  return value as HederaNetwork
}

/**
 * EVM chain id of the configured network, written into CoorRe decision documents. A local network
 * declares its own (HEDERA_CHAIN_ID, the eth_chainId of its relay) and may not reuse a public one.
 */
export function resolveChainId(env: NodeJS.ProcessEnv = process.env): number {
  const network = resolveHederaNetwork(env.HEDERA_NETWORK)
  if (network !== 'local') return PUBLIC_CHAIN_IDS[network]
  const chainId = Number(env.HEDERA_CHAIN_ID)
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error('HEDERA_CHAIN_ID is required for the local network')
  if ([295, 296, 297].includes(chainId)) throw new Error('HEDERA_CHAIN_ID of the local network must not be a public Hedera chain id')
  return chainId
}

/**
 * Creates an SDK client for the configured network (no operator set). The local network needs an
 * explicit loopback consensus address: there is no default, so a wrong port stops here.
 */
export function createHederaClient(network: HederaNetwork = resolveHederaNetwork(), env: NodeJS.ProcessEnv = process.env): Client {
  if (network === 'mainnet') return Client.forMainnet()
  if (network === 'testnet') return Client.forTestnet()
  const address = env.LOCAL_NODE_ADDRESS ?? ''
  if (!LOOPBACK_NODE.test(address)) throw new Error('LOCAL_NODE_ADDRESS must be the loopback address of the local consensus node')
  return Client.forNetwork({ [address]: AccountId.fromString(env.LOCAL_NODE_ACCOUNT ?? '0.0.3') })
}
