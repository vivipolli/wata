/* Sending a transaction through the Hedera JSON-RPC relay from the browser wallet. The relay refuses a gas
 * price below its own minimum (proven on Solo: a library-estimated price was rejected), so the price is
 * always read from the relay itself (eth_gasPrice) right before sending, never estimated locally. */
export interface TxRelay { to: `0x${string}`; data: `0x${string}`; value?: bigint; account: `0x${string}` }

export interface DepsRelay {
  precoDoGas: () => Promise<bigint>;
  enviar: (tx: TxRelay & { gasPrice: bigint }) => Promise<`0x${string}`>;
}

export async function enviarPeloRelay(deps: DepsRelay, tx: TxRelay): Promise<`0x${string}`> {
  const gasPrice = await deps.precoDoGas();
  if (typeof gasPrice !== 'bigint' || gasPrice <= 0n) throw new Error('The relay returned no usable gas price');
  return deps.enviar({ ...tx, gasPrice });
}
