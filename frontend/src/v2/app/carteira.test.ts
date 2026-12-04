import { describe, expect, it, vi } from 'vitest';

// Capture what the app passes to the MetaMask connector, without loading the SDK.
const metaMaskParams: unknown[] = [];
vi.mock('wagmi/connectors', () => ({
  metaMask: (params: unknown) => { metaMaskParams.push(params); return () => ({}); },
}));

const { APP_CHAIN, configReal } = await import('../../config/wagmi');
const { estadoCarteira } = await import('./carteira');
// Read before the first configReal() call below
const conectoresNaImportacao = metaMaskParams.length;

describe('wagmi config', () => {
  it('creates no connector when the module is only imported (the demo page imports it and never starts the SDK)', () => {
    expect(conectoresNaImportacao).toBe(0);
  });


  it('uses Hedera testnet (chain 296) as the only chain', () => {
    expect(APP_CHAIN.id).toBe(296);
    expect(configReal().chains.map(c => c.id)).toEqual([296]);
    expect(configReal()).toBe(configReal());
  });

  it('turns MetaMask SDK analytics off', () => {
    expect(metaMaskParams).toHaveLength(1);
    expect(metaMaskParams[0]).toMatchObject({ enableAnalytics: false });
  });
});

describe('estadoCarteira', () => {
  const base = { isConnected: false, isConnecting: false, isReconnecting: false };

  it('is disconnected when no wallet is connected', () => {
    expect(estadoCarteira(base)).toBe('desconectada');
  });

  it('is connecting while the wallet connects or reconnects', () => {
    expect(estadoCarteira({ ...base, isConnecting: true })).toBe('conectando');
    expect(estadoCarteira({ ...base, isReconnecting: true })).toBe('conectando');
  });

  it('flags any chain other than Hedera testnet as wrong network', () => {
    for (const chainId of [1, 295, 297, 11155111, undefined]) {
      expect(estadoCarteira({ ...base, isConnected: true, chainId })).toBe('redeErrada');
    }
  });

  it('is connected only on Hedera testnet', () => {
    expect(estadoCarteira({ ...base, isConnected: true, chainId: 296 })).toBe('conectada');
  });
});
