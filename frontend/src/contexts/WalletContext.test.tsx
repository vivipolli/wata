import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, waitFor, act } from '@testing-library/react';
import { StrictMode } from 'react';
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';

const CARTEIRA = '0x00000000000000000000000000000000000a1b2c';
const conta = { address: CARTEIRA as string | undefined, isConnected: true, chain: { name: 'Hedera Testnet' } };
const signMessageAsync = vi.fn();
vi.mock('wagmi', () => ({
  useAccount: () => conta,
  useSignMessage: () => ({ signMessageAsync }),
}));
const requestAddressChallenge = vi.fn();
vi.mock('../services/auth', () => ({ authService: { requestAddressChallenge: () => requestAddressChallenge() } }));

const updateUserAddress = vi.fn();
let usuario: { id: string; address?: string } | null = { id: '1' };
vi.mock('./AuthContext', () => ({ useAuth: () => ({ user: usuario ? { ...usuario } : null, updateUserAddress }) }));

const { WalletProvider, useWallet } = await import('./WalletContext');

let ctx: ReturnType<typeof useWallet>;
function Sonda() { ctx = useWallet(); return null; }
const arvore = () => <StrictMode><WalletProvider><Sonda /></WalletProvider></StrictMode>;
const DESAFIO = { nonce: 'n-1', message: 'W.A.T.A. wants you to prove you own ' + CARTEIRA + '\nNonce: n-1', expiresAt: '2026-10-31T23:00:00Z' };
const http = (status: number) => {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, undefined, { status, statusText: '', headers: {}, config, data: {} });
};

describe('WalletProvider wallet linking', () => {
  beforeEach(() => {
    vi.clearAllMocks(); usuario = { id: '1' }; conta.address = CARTEIRA; conta.isConnected = true;
    requestAddressChallenge.mockResolvedValue(DESAFIO); signMessageAsync.mockResolvedValue('0xsig'); updateUserAddress.mockResolvedValue(undefined);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('never writes the address on page load or re-renders', async () => {
    const r = render(arvore());
    for (let i = 0; i < 4; i++) r.rerender(arvore());
    await act(async () => {});
    expect(ctx.addressStatus).toBe('semEndereco');
    expect(requestAddressChallenge).not.toHaveBeenCalled();
    expect(updateUserAddress).not.toHaveBeenCalled();
  });

  it('links on an explicit action: challenge, signature of the exact message, then update', async () => {
    render(arvore());
    await act(async () => { await ctx.linkWalletToAccount(); });
    expect(signMessageAsync).toHaveBeenCalledWith({ message: DESAFIO.message });
    expect(updateUserAddress).toHaveBeenCalledWith(CARTEIRA, 'n-1', '0xsig');
    expect(ctx.linkState).toEqual({ tipo: 'vinculado' });
  });

  it('makes one attempt per action even when clicked twice', async () => {
    render(arvore());
    await act(async () => { await Promise.all([ctx.linkWalletToAccount(), ctx.linkWalletToAccount()]); });
    expect(requestAddressChallenge).toHaveBeenCalledTimes(1);
    expect(updateUserAddress).toHaveBeenCalledTimes(1);
  });

  it('reports a signature cancelled in the wallet and stores nothing', async () => {
    signMessageAsync.mockRejectedValue({ name: 'UserRejectedRequestError', code: 4001 });
    render(arvore());
    await act(async () => { await ctx.linkWalletToAccount(); });
    expect(ctx.linkState).toEqual({ tipo: 'erro', codigo: 'cancelado' });
    expect(updateUserAddress).not.toHaveBeenCalled();
  });

  it.each([[409, 'emUso'], [403, 'bloqueado'], [429, 'limite'], [410, 'expirado']] as const)('reports HTTP %i as %s', async (status, codigo) => {
    updateUserAddress.mockRejectedValue(http(status));
    render(arvore());
    await act(async () => { await ctx.linkWalletToAccount(); });
    expect(ctx.linkState).toEqual({ tipo: 'erro', codigo });
  });

  it('gets a new challenge on retry after an expired one', async () => {
    updateUserAddress.mockRejectedValueOnce(http(410)).mockResolvedValueOnce(undefined);
    requestAddressChallenge.mockResolvedValueOnce(DESAFIO).mockResolvedValueOnce({ ...DESAFIO, nonce: 'n-2' });
    render(arvore());
    await act(async () => { await ctx.linkWalletToAccount(); });
    await act(async () => { await ctx.linkWalletToAccount(); });
    expect(requestAddressChallenge).toHaveBeenCalledTimes(2);
    expect(updateUserAddress).toHaveBeenLastCalledWith(CARTEIRA, 'n-2', '0xsig');
    expect(ctx.linkState).toEqual({ tipo: 'vinculado' });
  });

  it('shows a different stored address as a mismatch without touching it', async () => {
    usuario = { id: '1', address: '0x00000000000000000000000000000000000d3e4f' };
    render(arvore());
    await waitFor(() => expect(ctx.addressStatus).toBe('diferente'));
    expect(updateUserAddress).not.toHaveBeenCalled();
  });
});
