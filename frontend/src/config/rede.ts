import { hederaTestnet } from 'wagmi/chains'

// Hedera testnet only (chain id 296, Hashio JSON-RPC relay). Mainnet stays out until there is an explicit decision.
// Kept apart from the wallet configuration (config/wagmi.ts): naming the chain must not create the MetaMask
// connector, whose setup loads and starts the MetaMask SDK as soon as that module is evaluated.
export const APP_CHAIN = hederaTestnet
