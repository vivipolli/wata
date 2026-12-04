import { describe, expect, it, vi } from 'vitest';
import { enviarPeloRelay } from './relay';

const TX = { to: '0x00000000000000000000000000000000000aa8f4' as const, data: '0xabcd' as const, value: 12n, account: '0x00000000000000000000000000000000000a1b2c' as const };

describe('enviarPeloRelay', () => {
  it('sends with the gas price the relay reports, read right before sending', async () => {
    const ordem: string[] = [];
    const precoDoGas = vi.fn(async () => { ordem.push('preco'); return 710_000_000_000n; });
    const enviar = vi.fn(async () => { ordem.push('enviar'); return '0xhash' as `0x${string}`; });
    await expect(enviarPeloRelay({ precoDoGas, enviar }, TX)).resolves.toBe('0xhash');
    expect(enviar).toHaveBeenCalledWith({ ...TX, gasPrice: 710_000_000_000n });
    expect(ordem).toEqual(['preco', 'enviar']);
  });

  it('never sends when the relay gives no usable price', async () => {
    for (const ruim of [0n, -1n]) {
      const enviar = vi.fn();
      await expect(enviarPeloRelay({ precoDoGas: async () => ruim, enviar }, TX)).rejects.toThrow('gas price');
      expect(enviar).not.toHaveBeenCalled();
    }
  });
});
