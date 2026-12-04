import { http, createConfig, type Config } from 'wagmi'
import { metaMask } from 'wagmi/connectors'
import { APP_CHAIN } from './rede'

// The chain lives in config/rede.ts; this module creates the real wallet connector.
export { APP_CHAIN }

let config: Config | null = null

/** Wallet configuration of the real app, created on first use. Creating it sets up the MetaMask connector,
 * which loads and starts the MetaMask SDK; importing this module alone creates nothing, so a page that never
 * mounts the real provider (the demo, src/v2/demo) never starts the SDK. */
export function configReal(): Config {
  config ??= createConfig({
    chains: [APP_CHAIN],
    connectors: [
      // The MetaMask SDK sends usage analytics by default; this app does not share them.
      metaMask({ enableAnalytics: false }),
    ],
    transports: {
      [APP_CHAIN.id]: http(),
    },
  }) as unknown as Config
  return config
}
