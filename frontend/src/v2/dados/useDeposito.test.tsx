import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const sendTransactionAsync = vi.fn();
const waitForTransactionReceipt = vi.fn();
const config = { id: 'config' };
vi.mock('wagmi', () => ({ useConfig: () => config, useSendTransaction: () => ({ sendTransactionAsync }) }));
const getGasPrice = vi.fn();
vi.mock('wagmi/actions', () => ({ waitForTransactionReceipt: (...a: unknown[]) => waitForTransactionReceipt(...a), getGasPrice: (...a: unknown[]) => getGasPrice(...a) }));
vi.mock('../../config/wagmi', () => ({ APP_CHAIN: { id: 296 } }));
const post = vi.fn();
vi.mock('../../services/api', () => ({ default: { post, get: vi.fn() } }));

const { useDependenciasCarteira, useDeposito, ESPERA_RECIBO_MS } = await import('./useDeposito');
const { encodeFunctionData, parseAbi } = await import('viem');
const HASH = ('0x' + 'ab'.repeat(32)) as `0x${string}`;

describe('wallet wiring of the deposit', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sends on Hedera testnet (chain 296) with the given value, untouched, at the relay gas price', async () => {
    sendTransactionAsync.mockResolvedValue(HASH);
    getGasPrice.mockResolvedValue(710_000_000_000n);
    const { result } = renderHook(() => useDependenciasCarteira());
    const account = ('0x' + '22'.repeat(20)) as `0x${string}`;
    await expect(result.current.enviar({ to: '0x' + '04'.repeat(20) as `0x${string}`, data: '0xb6b55f25', value: 12_500_000_000_000_000_000n, account })).resolves.toBe(HASH);
    // wagmi only checks the sender against the connected accounts when account is given
    // (@wagmi/core getConnectorClient: ConnectorAccountNotFoundError); without it, accounts[0] sends.
    expect(sendTransactionAsync).toHaveBeenCalledWith({ to: '0x' + '04'.repeat(20), data: '0xb6b55f25', value: 12_500_000_000_000_000_000n, account, chainId: 296, gasPrice: 710_000_000_000n });
    // The price comes from the relay of the app chain, not from a local estimate
    expect(getGasPrice).toHaveBeenCalledWith(config, { chainId: 296 });
  });

  it('reads the receipt on chain 296 and maps success, revert and timeout', async () => {
    const { result } = renderHook(() => useDependenciasCarteira());
    waitForTransactionReceipt.mockResolvedValueOnce({ status: 'success' });
    await expect(result.current.aguardarRecibo(HASH)).resolves.toBe('sucesso');
    expect(waitForTransactionReceipt).toHaveBeenCalledWith(config, { hash: HASH, chainId: 296, timeout: ESPERA_RECIBO_MS });
    waitForTransactionReceipt.mockResolvedValueOnce({ status: 'reverted' });
    await expect(result.current.aguardarRecibo(HASH)).resolves.toBe('revertida');
    waitForTransactionReceipt.mockRejectedValueOnce({ name: 'WaitForTransactionReceiptTimeoutError' });
    await expect(result.current.aguardarRecibo(HASH)).resolves.toBe('tempo');
  });

  it('passes on any other receipt error instead of calling it a timeout', async () => {
    const { result } = renderHook(() => useDependenciasCarteira());
    waitForTransactionReceipt.mockRejectedValueOnce(new Error('rpc down'));
    await expect(result.current.aguardarRecibo(HASH)).rejects.toThrow('rpc down');
  });
});

describe('useDeposito', () => {
  it('sends one transaction even when signing is asked twice at once', async () => {
    const conta = '0x' + '22'.repeat(20);
    const callData = encodeFunctionData({ abi: parseAbi(['function deposit(uint256 agreementId) payable']), functionName: 'deposit', args: [3n] });
    post.mockResolvedValue({ data: { success: true, data: { contract: '0x' + '04'.repeat(20), function: 'deposit', args: { agreementId: 3 }, payableTinybar: '5', callData, signer: conta } } });
    let soltar: (h: `0x${string}`) => void = () => undefined;
    const enviar = vi.fn(() => new Promise<`0x${string}`>(r => { soltar = r; }));
    const deps = { enviar, aguardarRecibo: vi.fn(async () => 'revertida' as const), confirmar: vi.fn(), esperar: vi.fn(), guardarPendente: vi.fn(() => true), removerPendente: vi.fn() };
    const { result } = renderHook(() => useDeposito('2', deps));
    await act(async () => { await result.current.preparar({ acordoId: 7, onchainId: 3, tinybar: '5', conta }); });
    expect(result.current.estado.fase).toBe('revisar');
    const assinar = result.current.assinar;
    await act(async () => { void assinar(); void assinar(); });
    await act(async () => { soltar(HASH); });
    // The flow goes on after the hash (receipt, then state); the test ends only once it has settled,
    // so no state update lands after the test environment is gone.
    await waitFor(() => expect(result.current.estado.fase).toBe('revertida'));
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(deps.aguardarRecibo).toHaveBeenCalledTimes(1);
  });
});
