import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const post = vi.fn();
vi.mock('../../services/api', () => ({ default: { post: (...a: unknown[]) => post(...a) } }));
const { NovoAcordoTela } = await import('./NovoAcordo');
const { usePrefs } = await import('../ds');

const P = '0x' + '11'.repeat(20), F = '0x' + '22'.repeat(20);
const montar = () => render(<MemoryRouter><NovoAcordoTela /></MemoryRouter>);
const preencher = (over: Record<string, string> = {}) => {
  const v: Record<string, string> = { 'Nome do produtor': 'Sítio Boa Água', 'Endereço do produtor (0x)': P, 'Endereço do financiador (0x)': F,
    'Estação de monitoramento': 'MC0010', Hectares: '12', 'Valor de referência': '100', 'Valor por período': '2,5', 'Limiar do score (1 a 100)': '70', 'Número de períodos (1 a 1000)': '12', ...over };
  for (const [rotulo, valor] of Object.entries(v)) fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });
};
const criado = { id: 9, agreementHash: 'ab'.repeat(32), escrowCall: { function: 'createAgreement', args: { producer: P, funder: F, periodAmount: '250000000', scoreThreshold: 70, mode: 'HYBRID', periodCount: 12 } } };

describe('NovoAcordo', () => {
  beforeEach(() => { post.mockReset(); usePrefs.getState().setIdioma('pt'); });

  it('sends the agreement with exact tinybar terms and shows the call the admin account must sign', async () => {
    post.mockResolvedValueOnce({ status: 201, data: { success: true, data: criado } });
    montar(); preencher();
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar acordo' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Acordo 9 cadastrado' })).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/agreements', {
      producerName: 'Sítio Boa Água', producerAddress: P, funderAddress: F, stationCode: 'MC0010', hectares: 12, baseValue: 100,
      periodAmount: '250000000', scoreThreshold: 70, periodCount: 12, governanceMode: 'HYBRID',
    });
    expect(screen.getByText('250000000 tinybar (2,5 HBAR)')).toBeInTheDocument();
    expect(screen.getByText('Períodos permitidos')).toBeInTheDocument();
    expect(screen.getByText('Períodos permitidos').nextElementSibling).toHaveTextContent('12');
    expect(screen.getByRole('link', { name: 'Ir para a operação do acordo' })).toHaveAttribute('href', '/v2/operar/9');
  });

  it('sends nothing while a field is invalid, and says which', async () => {
    montar(); preencher({ 'Endereço do financiador (0x)': P, 'Valor por período': '1.000', 'Limiar do score (1 a 100)': '101' });
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar acordo' }));
    expect(screen.getByText('O financiador precisa ser outra conta, diferente da do produtor.')).toBeInTheDocument();
    expect(screen.getByText(/sem separar milhares/)).toBeInTheDocument();
    expect(screen.getByText('Use um número inteiro de 1 a 100.')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it.each(['', '0', '1001', '1,5', 'doze'])('sends nothing when the number of periods is "%s"', (valor) => {
    montar(); preencher({ 'Número de períodos (1 a 1000)': valor });
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar acordo' }));
    expect(screen.getByText('Use um número inteiro de 1 a 1000.')).toBeInTheDocument();
    expect(screen.getByLabelText('Número de períodos (1 a 1000)')).toHaveAttribute('aria-invalid', 'true');
    expect(post).not.toHaveBeenCalled();
  });

  it('accepts the limits 1 and 1000 and sends the count as a number', async () => {
    post.mockResolvedValue({ status: 201, data: { success: true, data: criado } });
    for (const n of ['1', '1000']) {
      post.mockClear();
      const { unmount } = montar(); preencher({ 'Número de períodos (1 a 1000)': n });
      fireEvent.click(screen.getByRole('button', { name: 'Cadastrar acordo' }));
      await screen.findByRole('heading', { level: 1, name: 'Acordo 9 cadastrado' });
      expect(post.mock.calls[0][1].periodCount).toBe(Number(n));
      unmount();
    }
  });

  it('shows the field in English too', () => {
    usePrefs.getState().setIdioma('en');
    montar();
    expect(screen.getByLabelText('Number of periods (1 to 1000)')).toBeInTheDocument();
  });

  it('puts a field the server refused next to that field', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('400'), { response: { status: 400, data: { success: false, error: 'x', data: { code: 'INVALID_INPUT', field: 'hectares' } } } }));
    montar(); preencher();
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar acordo' }));
    expect(await screen.findByText('O servidor recusou um dos valores. Nada foi gravado.')).toBeInTheDocument();
    expect(screen.getByLabelText('Hectares')).toHaveAttribute('aria-invalid', 'true');
  });

  it('refuses an answer whose escrow call carries no period count', async () => {
    post.mockResolvedValueOnce({ status: 201, data: { success: true, data: { ...criado, escrowCall: { ...criado.escrowCall, args: { ...criado.escrowCall.args, periodCount: undefined } } } } });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar(); preencher();
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar acordo' }));
    expect(await screen.findByText('Não deu para cadastrar o acordo. Nada foi gravado; tente de novo.')).toBeInTheDocument();
  });

  it('refuses an answer without the escrow call instead of showing a half result', async () => {
    post.mockResolvedValueOnce({ status: 201, data: { success: true, data: { ...criado, escrowCall: undefined } } });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar(); preencher();
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar acordo' }));
    expect(await screen.findByText('Não deu para cadastrar o acordo. Nada foi gravado; tente de novo.')).toBeInTheDocument();
  });
});
