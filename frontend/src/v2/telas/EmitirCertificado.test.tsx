import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { CERTIFICADO_EMITIDO, CERTIFICADO_AGENDADO } from '../test/amostraCertificado';

const ok = (data: unknown, status = 200) => ({ status, data: { success: true, data } });
const falha = (status: number, data: Record<string, unknown>) => Object.assign(new Error(String(status)), { response: { status, data: { success: false, error: 'x', data } } });
const get = vi.fn(); const post = vi.fn();
vi.mock('../../services/api', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } }));
const { EmitirCertificado } = await import('./EmitirCertificado');
const { usePrefs } = await import('../ds');
const montar = (id = '22') => render(<MemoryRouter initialEntries={[`/v2/emitir/${id}`]}><Routes><Route path="/v2/emitir/:paymentId" element={<EmitirCertificado />} /></Routes></MemoryRouter>);

describe('EmitirCertificado', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => undefined); usePrefs.getState().setIdioma('pt'); get.mockImplementation(async () => { throw falha(404, { code: 'NOT_FOUND' }); }); });

  it('prepares only from the confirmation that states the cost, then waits for the signatures', async () => {
    get.mockRejectedValueOnce(falha(404, { code: 'NOT_ISSUED' }));
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Preparar emissão' }));
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByText('Custo estimado: cerca de 0,14 HBAR (de 0,14 a 0,2).')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    post.mockResolvedValueOnce(ok({ certificateId: 8, metadataUri: CERTIFICADO_AGENDADO.metadataUri, scheduleId: '0.0.5005', scheduledTransactionId: '0.0.9@1.2' }, 201));
    get.mockResolvedValueOnce(ok(CERTIFICADO_AGENDADO));
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Preparar e pagar a taxa' }));
    expect(await screen.findByRole('heading', { name: 'Assinaturas da chave de suprimento' })).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/certificates/payment/22/prepare', {});
    expect(screen.getByRole('link', { name: /Ver no HashScan/ })).toHaveAttribute('href', 'https://hashscan.io/testnet/schedule/0.0.5005');
  });

  it('says plainly when issuance is not enabled on the server, with nothing sent or charged', async () => {
    get.mockRejectedValueOnce(falha(404, { code: 'NOT_ISSUED' }));
    post.mockRejectedValueOnce(falha(503, { code: 'NOT_CONFIGURED' }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Preparar emissão' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Preparar e pagar a taxa' }));
    expect(await screen.findByText('Emissão ainda não ligada neste ambiente')).toBeInTheDocument();
  });

  it('checks the schedule for free and keeps waiting while signatures are missing', async () => {
    get.mockResolvedValueOnce(ok(CERTIFICADO_AGENDADO));
    post.mockResolvedValueOnce(ok({ status: 'awaiting_signatures', expiresAt: null }));
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Conferir na rede' }));
    expect(await screen.findByText('Ainda aguardando assinaturas')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/certificates/8/confirm', {});
  });

  it('shows the plate and the links once minted', async () => {
    get.mockResolvedValueOnce(ok(CERTIFICADO_EMITIDO));
    montar();
    expect(await screen.findByText('NFT emitido, serial 1')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ver o certificado' })).toHaveAttribute('href', '/v2/certificado/22');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('titles a missing payment with an h1', async () => {
    get.mockRejectedValueOnce(falha(404, { code: 'NOT_FOUND' }));
    montar();
    expect(await screen.findByRole('heading', { level: 1, name: 'Pagamento não encontrado' })).toBeInTheDocument();
  });
});

// Signature counter, expired schedule and delivery to the producer (lacunas 2, 4 and 5)
describe('EmitirCertificado: signatures, expiry and delivery', () => {
  const TOKEN_EVM = '0x' + '00'.repeat(16) + '004c4b41';
  const ENTREGA = {
    certificateId: 8, tokenId: '0.0.5001', serialNumber: 1, tokenEvmAddress: TOKEN_EVM, producerAddress: '0x' + '11'.repeat(20),
    producerAccountId: '0.0.7001', autoAssociation: false, associated: true, owner: '0.0.10943240', delivered: false, treasuryAccountId: '0.0.10943240',
    associateCall: { to: TOKEN_EVM, data: '0x0a754de6' }, deliveryTransactionId: null,
  };
  let rotas: Record<string, () => unknown>;
  beforeEach(() => {
    vi.clearAllMocks(); usePrefs.getState().setIdioma('pt');
    get.mockImplementation(async (url: string) => { const r = rotas[url]; if (!r) throw new Error('unexpected url ' + url); return r(); });
  });

  it('counts the supply-key signatures for free and shows the schedule deadline', async () => {
    rotas = {
      '/certificates/payment/22': () => ok({ ...CERTIFICADO_AGENDADO, scheduleExpiresAt: '2026-11-10T10:05:00.000Z' }),
      '/certificates/8/signatures': () => ok({ scheduleId: '0.0.5005', collected: 1, required: 2, executed: false, deleted: false, expiresAt: 1794304700, expired: false }),
    };
    montar();
    expect((await screen.findAllByText('1 de 2 assinaturas')).length).toBeGreaterThan(0);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1');
    expect(screen.getByText(/A agenda vence em/)).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('offers a new preparation, through the paid confirmation, once the schedule expired', async () => {
    rotas = {
      '/certificates/payment/22': () => ok(CERTIFICADO_AGENDADO),
      '/certificates/8/signatures': () => ok({ scheduleId: '0.0.5005', collected: 1, required: 2, executed: false, deleted: false, expiresAt: 1700000000, expired: true }),
    };
    montar();
    expect(await screen.findByText('A agenda venceu sem as assinaturas')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Preparar de novo' }));
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByText(/Custo estimado: cerca de 0,14 HBAR/)).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    post.mockResolvedValueOnce(ok({ certificateId: 8, metadataUri: CERTIFICADO_AGENDADO.metadataUri, scheduleId: '0.0.5009', scheduledTransactionId: '0.0.9@1.2', expiresAt: 1794304700 }, 201));
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Preparar e pagar a taxa' }));
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/certificates/payment/22/prepare', {}));
  });

  it('explains a refused preparation while a schedule is still pending', async () => {
    rotas = { '/certificates/payment/22': () => { throw falha(404, { code: 'NOT_ISSUED' }); } };
    post.mockRejectedValueOnce(falha(409, { code: 'ALREADY_EXISTS', scheduleId: '0.0.5005', expiresAt: 1794304700 }));
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Preparar emissão' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Preparar e pagar a taxa' }));
    expect(await screen.findByText(/Já existe uma agenda pendente para este pagamento, que vence em/)).toBeInTheDocument();
  });

  it('delivers to an associated producer only from the confirmation, and never resends an unknown outcome blindly', async () => {
    rotas = { '/certificates/payment/22': () => ok(CERTIFICADO_EMITIDO), '/certificates/8/delivery': () => ok(ENTREGA) };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();
    expect(await screen.findByText('Associada')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Entregar ao produtor' }));
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByText('Custo estimado: cerca de 0,014 HBAR (de 0,014 a 0,02).')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    post.mockResolvedValueOnce(ok({ outcome: 'unknown', transactionId: '0.0.10943240@1793600000.000000001' }, 202));
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Transferir e pagar a taxa' }));
    expect(await screen.findByText('Transferência enviada, resultado ainda não confirmado')).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/certificates/8/deliver', {});
  });

  it('keeps delivery closed until the producer associates the token', async () => {
    rotas = { '/certificates/payment/22': () => ok(CERTIFICADO_EMITIDO), '/certificates/8/delivery': () => ok({ ...ENTREGA, associated: false }) };
    montar();
    expect(await screen.findByText('Falta o produtor associar na carteira dele')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Entregar ao produtor' })).toBeDisabled();
  });

  it('charges the automatic-association fee estimate when the account has a free slot', async () => {
    rotas = { '/certificates/payment/22': () => ok(CERTIFICADO_EMITIDO), '/certificates/8/delivery': () => ok({ ...ENTREGA, associated: false, autoAssociation: true }) };
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Entregar ao produtor' }));
    expect(within(await screen.findByRole('dialog')).getByText('Custo estimado: cerca de 0,73 HBAR (de 0,73 a 0,75).')).toBeInTheDocument();
  });

  it('refuses a delivery answer whose association call is not associate() on the token', async () => {
    rotas = { '/certificates/payment/22': () => ok(CERTIFICADO_EMITIDO), '/certificates/8/delivery': () => ok({ ...ENTREGA, associateCall: { to: TOKEN_EVM, data: '0xa9059cbb' } }) };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();
    expect(await screen.findByText('Não deu para ler a situação da entrega. Nada foi alterado.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Entregar ao produtor' })).toBeNull();
  });
});
