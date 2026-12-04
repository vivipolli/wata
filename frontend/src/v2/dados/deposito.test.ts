import { describe, expect, it, vi, beforeEach } from 'vitest';
import { encodeFunctionData, parseAbi } from 'viem';

const post = vi.fn();
vi.mock('../../services/api', () => ({ default: { post, get: vi.fn() } }));

const {
  validarChamada, falhaDoPreparo, lerConfirmacao, falhaDaCarteira, pendentes, executarDeposito, registrar, clienteDeposito,
  TENTATIVAS_REGISTRO, INTERVALO_REGISTRO_MS,
} = await import('./deposito');
type Deps = import('./deposito').Dependencias;

const CONTA = ('0x' + '22'.repeat(20)) as `0x${string}`;
const ESCROW = '0x00000000000000000000000000000000000004d2';
const HASH = ('0x' + 'ab'.repeat(32)) as `0x${string}`;
const PEDIDO = { acordoId: 7, onchainId: 3, tinybar: '1250000000', conta: CONTA };
const CALLDATA = encodeFunctionData({ abi: parseAbi(['function deposit(uint256 agreementId) payable']), functionName: 'deposit', args: [3n] });
const CHAMADA = { contract: ESCROW, function: 'deposit', args: { agreementId: 3 }, payableTinybar: '1250000000', callData: CALLDATA, signer: CONTA } as const;
const httpErro = (status: number, data?: unknown) => Object.assign(new Error(String(status)), { response: { status, data } });
const comMotivo = (status: number, reason: string, extra: object = {}) => httpErro(status, { success: false, error: 'x', data: { reason, ...extra } });
const REGISTRADO = { tipo: 'registrado', investmentId: 31, amount: '1250000000', transactionId: '0.0.902@1700000000.000000001', transactionHash: '0x' + 'cd'.repeat(48) } as const;

describe('validarChamada', () => {
  it('accepts the call that matches the request and an independent encoding', () => {
    expect(validarChamada(CHAMADA, PEDIDO)).toEqual(CHAMADA);
    expect(validarChamada({ ...CHAMADA, signer: CONTA.toUpperCase().replace('0X', '0x') }, PEDIDO)).not.toBeNull();
  });

  it.each([
    ['another amount', { payableTinybar: '1250000001' }],
    ['another agreement', { args: { agreementId: 4 } }],
    ['another signer', { signer: '0x' + '99'.repeat(20) }],
    ['another function', { function: 'release' }],
    ['a bad contract address', { contract: '0x1234' }],
    ['call data for another agreement', { callData: encodeFunctionData({ abi: parseAbi(['function deposit(uint256 agreementId) payable']), functionName: 'deposit', args: [4n] }) }],
    ['call data of another function', { callData: '0xdeadbeef' }],
  ])('refuses %s', (_, mudanca) => {
    expect(validarChamada({ ...CHAMADA, ...mudanca }, PEDIDO)).toBeNull();
  });

  it('refuses a missing body', () => {
    expect(validarChamada(null, PEDIDO)).toBeNull();
  });
});

describe('preparing on the backend', () => {
  beforeEach(() => post.mockReset());

  it('sends the exact tinybar string and returns the validated call', async () => {
    post.mockResolvedValue({ data: { success: true, data: CHAMADA } });
    await expect(clienteDeposito.preparar(PEDIDO)).resolves.toEqual(CHAMADA);
    expect(post).toHaveBeenCalledWith('/payments/deposit-call/7', { amountTinybar: '1250000000' });
  });

  it('turns a mismatching answer into respostaInvalida', async () => {
    post.mockResolvedValue({ data: { success: true, data: { ...CHAMADA, payableTinybar: '1' } } });
    const e = await clienteDeposito.preparar(PEDIDO).catch(x => x);
    expect(falhaDoPreparo(e)).toBe('respostaInvalida');
  });

  it('maps every named refusal and nothing else', () => {
    expect(falhaDoPreparo(comMotivo(403, 'not_funder'))).toBe('naoFinanciador');
    expect(falhaDoPreparo(comMotivo(409, 'inactive'))).toBe('inativo');
    expect(falhaDoPreparo(comMotivo(409, 'no_wallet'))).toBe('semEndereco');
    expect(falhaDoPreparo(comMotivo(409, 'not_linked'))).toBe('naoVinculado');
    expect(falhaDoPreparo(comMotivo(404, 'not_found'))).toBe('naoEncontrado');
    expect(falhaDoPreparo(comMotivo(400, 'invalid_amount'))).toBe('valorInvalido');
    expect(falhaDoPreparo(comMotivo(409, 'constructor'))).toBe('erro');
    expect(falhaDoPreparo(httpErro(500))).toBe('erro');
  });
});

describe('lerConfirmacao', () => {
  it('reads each named outcome of deposits/confirm', () => {
    expect(lerConfirmacao(comMotivo(409, 'already_recorded', { transactionId: '0.0.1@1.1' }))).toEqual({ tipo: 'jaRegistrado', transactionId: '0.0.1@1.1' });
    expect(lerConfirmacao(comMotivo(409, 'ledger_failed', { ledgerStatus: 'CONTRACT_REVERT_EXECUTED' }))).toEqual({ tipo: 'falhou', ledgerStatus: 'CONTRACT_REVERT_EXECUTED' });
    expect(lerConfirmacao(comMotivo(409, 'not_a_deposit'))).toEqual({ tipo: 'naoDeposito' });
    expect(lerConfirmacao(comMotivo(403, 'other_funder'))).toEqual({ tipo: 'outraConta' });
  });

  it('treats a missing record, an unreadable ledger and a network error as not known yet', () => {
    expect(lerConfirmacao(comMotivo(404, 'not_found'))).toEqual({ tipo: 'aindaNao' });
    expect(lerConfirmacao(comMotivo(502, 'ledger_unavailable'))).toEqual({ tipo: 'aindaNao' });
    expect(lerConfirmacao(new Error('Network Error'))).toEqual({ tipo: 'aindaNao' });
  });

  it('never reads an unnamed refusal as success or as not known yet', () => {
    expect(lerConfirmacao(httpErro(409, { success: false }))).toEqual({ tipo: 'erro' });
    expect(lerConfirmacao(httpErro(400))).toEqual({ tipo: 'erro' });
  });

  it('accepts a 201 only with an integer amount and a transaction id', async () => {
    post.mockResolvedValueOnce({ data: { success: true, data: { investmentId: 31, amount: '1250000000', transactionId: '0.0.902@1700000000.000000001', transactionHash: REGISTRADO.transactionHash } } });
    await expect(clienteDeposito.confirmar(7, HASH)).resolves.toEqual(REGISTRADO);
    expect(post).toHaveBeenLastCalledWith('/payments/deposits/confirm', { agreementId: 7, transactionId: HASH });
    post.mockResolvedValueOnce({ data: { success: true, data: { investmentId: 31, amount: 1250000000, transactionId: '0.0.902@1700000000.000000001' } } });
    await expect(clienteDeposito.confirmar(7, HASH)).resolves.toEqual({ tipo: 'erro' });
    post.mockResolvedValueOnce({ data: { success: true, data: { investmentId: 31, amount: '1250000000' } } });
    await expect(clienteDeposito.confirmar(7, HASH)).resolves.toEqual({ tipo: 'erro' });
    post.mockResolvedValueOnce({ data: { success: false, data: { investmentId: 31, amount: '1250000000', transactionId: '0.0.902@1700000000.000000001' } } });
    await expect(clienteDeposito.confirmar(7, HASH)).resolves.toEqual({ tipo: 'erro' });
  });
});

describe('falhaDaCarteira', () => {
  it('recognises rejection, wrong network, missing funds and missing account through the cause chain', () => {
    expect(falhaDaCarteira({ name: 'TransactionExecutionError', cause: { name: 'UserRejectedRequestError', code: 4001 } })).toBe('recusada');
    expect(falhaDaCarteira({ code: 4001 })).toBe('recusada');
    expect(falhaDaCarteira({ name: 'ConnectorChainMismatchError' })).toBe('redeErrada');
    expect(falhaDaCarteira({ name: 'X', cause: { name: 'ChainMismatchError' } })).toBe('redeErrada');
    expect(falhaDaCarteira({ name: 'X', cause: { name: 'InsufficientFundsError' } })).toBe('semSaldo');
    expect(falhaDaCarteira({ message: 'Insufficient funds for transfer' })).toBe('semSaldo');
    expect(falhaDaCarteira({ name: 'ConnectorAccountNotFoundError' })).toBe('contaDiferente');
  });

  it('calls anything else uncertain, never "nothing was sent"', () => {
    expect(falhaDaCarteira(new Error('request timed out'))).toBe('incerta');
    const ciclo: { name: string; cause?: unknown } = { name: 'Loop' }; ciclo.cause = ciclo;
    expect(falhaDaCarteira(ciclo)).toBe('incerta');
  });
});

describe('pending deposits', () => {
  beforeEach(() => window.localStorage.clear());
  const P = { usuario: '2', acordoId: 7, onchainId: 3, hash: HASH, tinybar: '1', enviadoEm: '2026-11-01T10:00:00Z' };

  it('keeps entries per user and removes them by hash', () => {
    expect(pendentes.guardar(P)).toBe(true);
    pendentes.guardar({ ...P, usuario: '9', hash: ('0x' + 'cd'.repeat(32)) as string });
    expect(pendentes.listar('2')).toEqual([P]);
    pendentes.remover(HASH);
    expect(pendentes.listar('2')).toEqual([]);
    expect(pendentes.listar('9')).toHaveLength(1);
  });

  it('ignores tampered or malformed entries', () => {
    window.localStorage.setItem('wata.v2.depositosPendentes', JSON.stringify([{ ...P, hash: 'nope' }, { ...P, tinybar: '1.5' }, P]));
    expect(pendentes.listar('2')).toEqual([P]);
    window.localStorage.setItem('wata.v2.depositosPendentes', '{bad json');
    expect(pendentes.listar('2')).toEqual([]);
  });

  it('reports a browser that refuses to store', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(pendentes.guardar(P)).toBe(false);
    set.mockRestore();
  });
});

function deps(over: Partial<Deps> = {}): Deps & { fases: string[] } {
  const fases: string[] = [];
  return {
    fases,
    enviar: vi.fn(async () => HASH),
    aguardarRecibo: vi.fn(async () => 'sucesso' as const),
    confirmar: vi.fn(async () => REGISTRADO),
    esperar: vi.fn(async () => undefined),
    guardarPendente: vi.fn(() => true),
    removerPendente: vi.fn(),
    ...over,
  };
}

describe('executarDeposito', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined));

  it('sends tinybar x 10^10 to the prepared contract, then records it', async () => {
    const d = deps();
    const fim = await executarDeposito(d, CHAMADA, PEDIDO, '2', f => d.fases.push(f.fase));
    // account pins the sender to the funder the backend checked: no other selected account can send
    expect(d.enviar).toHaveBeenCalledWith({ to: ESCROW, data: CALLDATA, value: 12_500_000_000_000_000_000n, account: CONTA });
    expect(fim).toEqual({ fase: 'registrado', hash: HASH, resultado: REGISTRADO, esperadoTinybar: '1250000000' });
    expect(d.fases).toEqual(['assinando', 'aguardandoRede', 'registrando', 'registrado']);
    expect(d.confirmar).toHaveBeenCalledWith(7, HASH);
    expect(d.removerPendente).toHaveBeenCalledWith(HASH);
  });

  it('keeps the sent hash before waiting for anything', async () => {
    const ordem: string[] = [];
    const d = deps({ guardarPendente: vi.fn(() => { ordem.push('guardar'); return true; }), aguardarRecibo: vi.fn(async () => { ordem.push('recibo'); return 'sucesso' as const; }) });
    await executarDeposito(d, CHAMADA, PEDIDO, '2', () => undefined);
    expect(ordem).toEqual(['guardar', 'recibo']);
    expect(d.guardarPendente).toHaveBeenCalledWith(expect.objectContaining({ usuario: '2', acordoId: 7, onchainId: 3, hash: HASH, tinybar: '1250000000' }));
  });

  it('stops at a wallet rejection without keeping or confirming anything', async () => {
    const d = deps({ enviar: vi.fn(async () => { throw { name: 'UserRejectedRequestError', code: 4001 }; }) });
    await expect(executarDeposito(d, CHAMADA, PEDIDO, '2', () => undefined)).resolves.toEqual({ fase: 'falhaCarteira', motivo: 'recusada' });
    expect(d.guardarPendente).not.toHaveBeenCalled();
    expect(d.confirmar).not.toHaveBeenCalled();
  });

  it('treats a wallet answer without a valid hash as uncertain', async () => {
    const d = deps({ enviar: vi.fn(async () => '0x1234' as `0x${string}`) });
    await expect(executarDeposito(d, CHAMADA, PEDIDO, '2', () => undefined)).resolves.toEqual({ fase: 'falhaCarteira', motivo: 'incerta' });
    expect(d.confirmar).not.toHaveBeenCalled();
  });

  it('reports a reverted receipt and drops the pending entry', async () => {
    const d = deps({ aguardarRecibo: vi.fn(async () => 'revertida' as const) });
    await expect(executarDeposito(d, CHAMADA, PEDIDO, '2', () => undefined)).resolves.toEqual({ fase: 'revertida', hash: HASH });
    expect(d.confirmar).not.toHaveBeenCalled();
    expect(d.removerPendente).toHaveBeenCalledWith(HASH);
  });

  it('still asks the ledger when the receipt wait times out or fails', async () => {
    for (const aguardarRecibo of [vi.fn(async () => 'tempo' as const), vi.fn(async () => { throw new Error('rpc down'); })]) {
      const d = deps({ aguardarRecibo });
      await expect(executarDeposito(d, CHAMADA, PEDIDO, '2', () => undefined)).resolves.toMatchObject({ fase: 'registrado' });
    }
  });

  it('carries whether the browser kept the sending', async () => {
    const d = deps({ guardarPendente: vi.fn(() => false) });
    const fases: unknown[] = [];
    await executarDeposito(d, CHAMADA, PEDIDO, '2', f => fases.push(f));
    expect(fases).toContainEqual({ fase: 'aguardandoRede', hash: HASH, guardado: false });
  });
});

describe('registrar', () => {
  const P = { usuario: '2', acordoId: 7, onchainId: 3, hash: HASH, tinybar: '1250000000', enviadoEm: '2026-11-01T10:00:00Z' };

  it('retries while the ledger has no record yet, waiting between attempts', async () => {
    const confirmar = vi.fn().mockResolvedValueOnce({ tipo: 'aindaNao' }).mockResolvedValueOnce({ tipo: 'aindaNao' }).mockResolvedValueOnce(REGISTRADO);
    const d = deps({ confirmar });
    await expect(registrar(d, P, true, () => undefined)).resolves.toMatchObject({ fase: 'registrado' });
    expect(confirmar).toHaveBeenCalledTimes(3);
    expect(d.esperar).toHaveBeenCalledTimes(2);
    expect(d.esperar).toHaveBeenCalledWith(INTERVALO_REGISTRO_MS);
  });

  it('ends unknown after the last attempt and keeps the entry for later', async () => {
    const d = deps({ confirmar: vi.fn(async () => ({ tipo: 'aindaNao' as const })) });
    await expect(registrar(d, P, true, () => undefined)).resolves.toEqual({ fase: 'indefinido', hash: HASH, guardado: true, porque: 'semRegistro' });
    expect(d.confirmar).toHaveBeenCalledTimes(TENTATIVAS_REGISTRO);
    expect(d.esperar).toHaveBeenCalledTimes(TENTATIVAS_REGISTRO - 1);
    expect(d.removerPendente).not.toHaveBeenCalled();
  });

  it('settles final outcomes and clears the entry', async () => {
    const casos = [
      [{ tipo: 'jaRegistrado', transactionId: '0.0.1@1.1' }, { fase: 'jaRegistrado', hash: HASH, transactionId: '0.0.1@1.1' }],
      [{ tipo: 'falhou', ledgerStatus: 'CONTRACT_REVERT_EXECUTED' }, { fase: 'revertida', hash: HASH, ledgerStatus: 'CONTRACT_REVERT_EXECUTED' }],
      [{ tipo: 'naoDeposito' }, { fase: 'recusadaServidor', hash: HASH, guardado: true, porque: 'naoDeposito' }],
      [{ tipo: 'outraConta' }, { fase: 'recusadaServidor', hash: HASH, guardado: true, porque: 'outraConta' }],
    ] as const;
    for (const [resposta, fase] of casos) {
      const d = deps({ confirmar: vi.fn(async () => resposta) });
      await expect(registrar(d, P, true, () => undefined)).resolves.toEqual(fase);
      expect(d.removerPendente).toHaveBeenCalledWith(HASH);
      expect(d.confirmar).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps the entry when the server answer is not recognised: the deposit may be real', async () => {
    const d = deps({ confirmar: vi.fn(async () => ({ tipo: 'erro' as const })) });
    await expect(registrar(d, P, true, () => undefined)).resolves.toEqual({ fase: 'recusadaServidor', hash: HASH, guardado: true, porque: 'erro' });
    expect(d.removerPendente).not.toHaveBeenCalled();
  });

  it('carries whether the sending is kept into a refusal, so the screen never claims it is kept when it is not', async () => {
    const d = deps({ confirmar: vi.fn(async () => ({ tipo: 'erro' as const })) });
    await expect(registrar(d, P, false, () => undefined)).resolves.toMatchObject({ fase: 'recusadaServidor', guardado: false });
  });

  it('records the amount that was sent next to the one the ledger shows, also when reconciling later', async () => {
    const d = deps({ confirmar: vi.fn(async () => ({ ...REGISTRADO, amount: '1' })) });
    await expect(registrar(d, P, true, () => undefined)).resolves.toMatchObject({ fase: 'registrado', esperadoTinybar: '1250000000', resultado: { amount: '1' } });
  });
});
