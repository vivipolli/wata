import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { chamadaValida, chamadaReabertura, DELEGADO, ITEM, MOTIVO } from '../dados/gestor.test';
import { usePrefs } from '../ds';

let usuario: Record<string, unknown> = { role: 'MANAGER', address: DELEGADO, addressVerified: true };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: usuario }) }));
let carteira = { estado: 'conectada', endereco: DELEGADO };
vi.mock('../app/carteira', () => ({ useCarteira: () => carteira }));
const get = vi.fn();
vi.mock('../../services/api', () => ({ default: { get: (...a: unknown[]) => get(...a), post: vi.fn() } }));

const { PainelGestorCom } = await import('./PainelGestor');

const AGORA = Date.parse('2026-11-01T12:00:00Z');
const respostas = () => get.mockImplementation(async (url: string) => {
  if (url === '/agreements') return { data: { success: true, data: [{ id: 17, producer_name: 'Produtor A', station_code: '00RJ24MC0010', blockchain_id: 0, is_active: true, score_threshold: 70 }] } };
  return { data: { success: true, data: { periods: [{ periodId: 2, state: 'PendingApproval', score: 82, auditHash: ITEM.auditHash, approvalDeadline: '2026-11-01T12:15:00Z' }] } } };
});
const falha = (code: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(code), { response: { status: 409, data: { success: false, code, error: code, ...extra } } });

function deps(over: Partial<Record<'preparar' | 'reabrir' | 'enviar' | 'confirmar' | 'esperar', unknown>> = {}) {
  return {
    reabrir: vi.fn(async () => chamadaReabertura()),
    preparar: vi.fn(async () => chamadaValida('approve')),
    enviar: vi.fn(async () => ('0x' + 'cc'.repeat(32)) as `0x${string}`),
    confirmar: vi.fn(async () => ({ status: 'anchored', executedOnEscrow: true })),
    esperar: vi.fn(async () => undefined),
    ...over,
  } as never;
}
const montar = (d = deps()) => { render(<PainelGestorCom deps={d} agora={() => AGORA} />); return d as unknown as Record<string, ReturnType<typeof vi.fn>>; };

describe('PainelGestor', () => {
  beforeEach(() => {
    vi.clearAllMocks(); respostas();
    usuario = { role: 'MANAGER', address: DELEGADO, addressVerified: true };
    carteira = { estado: 'conectada', endereco: DELEGADO };
  });

  it('lists the period awaiting a decision and approves it end to end, showing the document first', async () => {
    const d = montar();
    expect(await screen.findByText('Acordo #0 · período 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar' }));
    const assinar = await screen.findByRole('button', { name: 'Assinar na carteira' });
    const dialogo = screen.getByRole('dialog');
    expect(within(dialogo).getByText('Aprovar', { selector: 'strong' })).toBeInTheDocument();
    expect(within(dialogo).getByText('#0')).toBeInTheDocument();
    // Nothing is sent before the explicit signature
    expect(d.enviar).not.toHaveBeenCalled();
    fireEvent.click(assinar);
    expect(await screen.findByText('Decisão ancorada e aplicada no contrato de garantia.')).toBeInTheDocument();
    expect(d.preparar).toHaveBeenCalledWith(17, 2, 'approve');
    const c = await chamadaValida('approve');
    expect(d.enviar).toHaveBeenCalledWith({ to: c.to, data: c.data, account: DELEGADO });
    expect(d.confirmar).toHaveBeenCalledWith(c.evidenceHash, '0x' + 'cc'.repeat(32));
  });

  it('never hands the wallet a call that does not match the document', async () => {
    const outra = await chamadaValida('reject');
    const d = montar(deps({ preparar: vi.fn(async () => ({ ...(await chamadaValida('approve')), data: outra.data })) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Aprovar' }));
    expect(await screen.findByText('A transação preparada não corresponde ao documento de decisão. Nada foi enviado à carteira.')).toBeInTheDocument();
    expect(d.enviar).not.toHaveBeenCalled();
  });

  it('retries the confirmation while the Mirror Node has not seen it, then offers a manual retry', async () => {
    const naoVisivel = falha('NOT_VISIBLE_YET', { retryAfterSeconds: 5 });
    const d = montar(deps({ confirmar: vi.fn(async () => { throw naoVisivel; }) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Aprovar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText(/ainda não aparece no Mirror Node/)).toBeInTheDocument();
    expect(d.confirmar).toHaveBeenCalledTimes(6);
    expect(d.esperar).toHaveBeenCalledWith(5000);
    d.confirmar.mockResolvedValueOnce({ status: 'anchored', executedOnEscrow: false });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar de novo' }));
    expect(await screen.findByText(/O quórum ainda não foi atingido/)).toBeInTheDocument();
    expect(d.enviar).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['NOT_A_DELEGATE', 'A carteira vinculada não é delegada do mandato ativo.'],
    ['OUT_OF_SCOPE', 'Este acordo está fora do escopo do mandato.'],
    ['DEADLINE_PASSED', 'O prazo de aprovação deste período terminou.'],
    ['MANDATE_NOT_ACTIVE', 'O mandato não está ativo (vencido, revogado ou ainda não válido).'],
    ['PERIOD_NOT_PENDING', 'Este período já não aguarda decisão. Atualize a lista.'],
  ])('explains %s from the preparation without touching the wallet', async (codigo, texto) => {
    const d = montar(deps({ preparar: vi.fn(async () => { throw falha(codigo); }) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rejeitar' }));
    expect(await screen.findByText(texto)).toBeInTheDocument();
    expect(d.enviar).not.toHaveBeenCalled();
  });

  it('shows the contract reason when the free simulation says it would revert', async () => {
    montar(deps({ preparar: vi.fn(async () => { throw falha('WOULD_REVERT', { reason: 'MandateExpired' }); }) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Aprovar' }));
    expect(await screen.findByText('MandateExpired')).toBeInTheDocument();
  });

  it('tells a declined signature apart and records nothing', async () => {
    const recusa = Object.assign(new Error('User rejected the request.'), { name: 'UserRejectedRequestError' });
    const d = montar(deps({ enviar: vi.fn(async () => { throw recusa; }) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Aprovar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Assinar na carteira' }));
    expect(await screen.findByText('A assinatura foi recusada na carteira. Nada foi enviado.')).toBeInTheDocument();
    expect(d.confirmar).not.toHaveBeenCalled();
  });

  it('blocks deciding without a verified wallet or with another wallet connected', async () => {
    // The wallet warning renders at once; the list arrives later. A slow API must not change the outcome.
    const rapido = get.getMockImplementation()!;
    get.mockImplementation(async (...a: unknown[]) => { await new Promise(r => setTimeout(r, 50)); return rapido(...a); });
    usuario = { role: 'MANAGER', address: undefined, addressVerified: false };
    const { unmount } = render(<PainelGestorCom deps={deps()} agora={() => AGORA} />);
    expect(await screen.findByText(/Vincule a carteira do delegado/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Aprovar' })).toBeDisabled();
    unmount();
    usuario = { role: 'MANAGER', address: DELEGADO, addressVerified: true };
    carteira = { estado: 'conectada', endereco: '0x' + '99'.repeat(20) };
    render(<PainelGestorCom deps={deps()} agora={() => AGORA} />);
    expect(await screen.findByText(/A carteira conectada não é a vinculada/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Aprovar' })).toBeDisabled();
  });

  it('is only for managers', () => {
    usuario = { role: 'PRODUCER', address: DELEGADO, addressVerified: true };
    render(<MemoryRouter><PainelGestorCom deps={deps()} agora={() => AGORA} /></MemoryRouter>);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Esta tela não é do seu papel');
    expect(get).not.toHaveBeenCalled();
  });

  it('shows an empty state when nothing awaits a decision', async () => {
    get.mockImplementation(async (url: string) => url === '/agreements' ? { data: { data: [] } } : { data: { data: { periods: [] } } });
    montar();
    expect(await screen.findByText('Nenhum período aguardando decisão')).toBeInTheDocument();
  });
});

describe('PainelGestor: periods waiting to be closed', () => {
  it('signals an expired window and sends the manager to close it', async () => {
    get.mockImplementation(async (url: string) => {
      if (url === '/agreements') return { data: { success: true, data: [{ id: 17, producer_name: 'Produtor A', station_code: '00RJ24MC0010', blockchain_id: 0, is_active: true, score_threshold: 70 }] } };
      return { data: { success: true, data: { periods: [{ periodId: 2, state: 'PendingApproval', score: 82, auditHash: ITEM.auditHash, approvalDeadline: '2026-11-01T11:00:00Z', expired: true }] } } };
    });
    render(<MemoryRouter><PainelGestorCom deps={deps()} agora={() => AGORA} /></MemoryRouter>);
    expect(await screen.findByText('Aguardando encerramento (1)')).toBeInTheDocument();
    expect(screen.getByText('Prazo vencido sem decisão')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Encerrar o prazo' })).toHaveAttribute('href', '/v2/administrar/17');
    expect(screen.getByText('Nenhum período aguardando decisão')).toBeInTheDocument();
  });
});

describe('PainelGestor: reopening a score below the threshold', () => {
  const periodos = (extra: unknown[] = []) => get.mockImplementation(async (url: string) => {
    if (url === '/agreements') return { data: { success: true, data: [{ id: 17, producer_name: 'Produtor A', station_code: '00RJ24MC0010', blockchain_id: 0, is_active: true, score_threshold: 70 }] } };
    return { data: { success: true, data: { periods: [
      { periodId: 3, state: 'BelowThreshold', score: 40, auditHash: 'a1'.repeat(32), approvalDeadline: null, reopenings: 0, batch: { id: 5, periodStart: '2024-01-01T00:00:00.000Z', periodEnd: '2024-12-31T23:59:59.000Z' } },
      ...extra
    ] } } };
  });
  const motivoCampo = () => screen.getByLabelText('Motivo da reabertura') as HTMLTextAreaElement;

  beforeEach(() => {
    vi.clearAllMocks(); usePrefs.getState().setIdioma('pt');
    usuario = { role: 'MANAGER', address: DELEGADO, addressVerified: true };
    carteira = { estado: 'conectada', endereco: DELEGADO };
    periodos();
  });

  it('lists the period as reopenable, asks for the reason, shows the document and the reason before signing, and reopens it end to end', async () => {
    const d = montar();
    expect(await screen.findByText('Pode ser reaberto (1)')).toBeInTheDocument();
    expect(screen.getByText('Acordo #0 · período 3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reabrir' }));
    fireEvent.change(motivoCampo(), { target: { value: 'curto' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preparar reabertura' }));
    expect(screen.getByText('Escreva o motivo com 10 a 2000 caracteres.')).toBeInTheDocument();
    expect(d.reabrir).not.toHaveBeenCalled();
    fireEvent.change(motivoCampo(), { target: { value: `  ${MOTIVO}  ` } });
    fireEvent.click(screen.getByRole('button', { name: 'Preparar reabertura' }));
    const assinar = await screen.findByRole('button', { name: 'Assinar na carteira' });
    const dialogo = screen.getByRole('dialog');
    expect(d.reabrir).toHaveBeenCalledWith(17, 3, MOTIVO);
    expect(within(dialogo).getByText('Reabrir', { selector: 'strong' })).toBeInTheDocument();
    expect(within(dialogo).getByText(MOTIVO)).toBeInTheDocument();
    expect(d.enviar).not.toHaveBeenCalled();
    fireEvent.click(assinar);
    expect(await screen.findByText('Reabertura ancorada e aplicada no contrato de garantia.')).toBeInTheDocument();
    const c = await chamadaReabertura();
    expect(d.enviar).toHaveBeenCalledWith({ to: c.to, data: c.data, account: DELEGADO });
    expect(d.confirmar).toHaveBeenCalledWith(c.evidenceHash, '0x' + 'cc'.repeat(32));
  });

  it('never hands the wallet a reopening for a reason other than the one written', async () => {
    const d = montar(deps({ reabrir: vi.fn(async () => chamadaReabertura(() => undefined, 'Um motivo diferente do que foi escrito.')) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reabrir' }));
    fireEvent.change(motivoCampo(), { target: { value: MOTIVO } });
    fireEvent.click(screen.getByRole('button', { name: 'Preparar reabertura' }));
    expect(await screen.findByText('O motivo da transação preparada não é o que você escreveu. Nada foi enviado à carteira.')).toBeInTheDocument();
    expect(d.enviar).not.toHaveBeenCalled();
  });

  it.each([
    ['SUBMITTER_CANNOT_REOPEN', 'A conta que enviou este score não pode reabri-lo.'],
    ['REOPEN_LIMIT_REACHED', 'Este período já foi reaberto o máximo de vezes que o contrato permite.'],
    ['PERIOD_NOT_BELOW_THRESHOLD', 'Este período já não está abaixo do limiar. Atualize a lista.'],
    ['CONTRACT_PAUSED', 'O contrato está pausado: nada pode ser reaberto agora.'],
    ['AGREEMENT_INACTIVE', 'O acordo está inativo no contrato.'],
    ['VERDICT_NOT_ALLOWED', 'O mandato não permite esta decisão.']
  ])('explains %s from the preparation without touching the wallet', async (codigo, texto) => {
    const d = montar(deps({ reabrir: vi.fn(async () => { throw falha(codigo); }) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reabrir' }));
    fireEvent.change(motivoCampo(), { target: { value: MOTIVO } });
    fireEvent.click(screen.getByRole('button', { name: 'Preparar reabertura' }));
    expect(await screen.findByText(texto)).toBeInTheDocument();
    expect(d.enviar).not.toHaveBeenCalled();
  });

  it('never writes the reason in the browser console, even when the preparation fails in an unexpected way', async () => {
    const registro: string[] = [];
    const espia = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { registro.push(a.map(x => { try { return typeof x === 'string' ? x : JSON.stringify(x, Object.getOwnPropertyNames(x as object)); } catch { return String(x); } }).join(' ')); });
    // An HTTP error object carries the request body, which holds the reason
    const erro = Object.assign(new Error('Request failed with status code 500'), { config: { data: JSON.stringify({ reason: MOTIVO }) }, response: { status: 500, data: { code: 'INTERNAL' } } });
    montar(deps({ reabrir: vi.fn(async () => { throw erro; }) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reabrir' }));
    fireEvent.change(motivoCampo(), { target: { value: MOTIVO } });
    fireEvent.click(screen.getByRole('button', { name: 'Preparar reabertura' }));
    await screen.findByText('Erro inesperado no servidor. Nada foi alterado.');
    expect(registro.length).toBeGreaterThan(0);
    expect(registro.join('\n')).not.toContain('laboratório');
    espia.mockRestore();
  });

  it('does not offer a period already reopened as many times as the contract allows', async () => {
    periodos([{ periodId: 6, state: 'BelowThreshold', score: 41, auditHash: 'b2'.repeat(32), approvalDeadline: null, reopenings: 2 }]);
    montar();
    expect(await screen.findByText('Pode ser reaberto (1)')).toBeInTheDocument();
    expect(screen.queryByText('Acordo #0 · período 6')).toBeNull();
  });

  it('follows a reopened period to its new score, with the same dates ready in the score form', async () => {
    periodos([{ periodId: 4, state: 'Reopened', score: 38, auditHash: 'c3'.repeat(32), approvalDeadline: null, reopenings: 1, batch: { id: 6, periodStart: '2023-01-01T00:00:00.000Z', periodEnd: '2023-12-31T23:59:59.000Z' } }]);
    render(<MemoryRouter><PainelGestorCom deps={deps()} agora={() => AGORA} /></MemoryRouter>);
    expect(await screen.findByText('Aguardando novo score (1)')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Calcular o novo score' });
    expect(link).toHaveAttribute('href', '/v2/operar/17?reabrir=4&de=2023-01-01&ate=2023-12-31');
    expect(screen.getByText('Reaberto 1 de 2 vezes.')).toBeInTheDocument();
  });

  it('blocks reopening without a verified wallet, like the other decisions', async () => {
    usuario = { role: 'MANAGER', address: null, addressVerified: false };
    montar();
    expect(await screen.findByText('Acordo #0 · período 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reabrir' })).toBeDisabled();
  });

  it('says the same in English', async () => {
    usePrefs.getState().setIdioma('en');
    montar();
    expect(await screen.findByText('Can be reopened (1)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    expect(screen.getByLabelText('Reason for reopening')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Prepare reopening' })).toBeInTheDocument();
  });
});
