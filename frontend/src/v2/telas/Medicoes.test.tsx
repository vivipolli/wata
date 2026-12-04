import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const ok = (data: unknown, status = 200) => ({ status, data: { success: true, data } });
const falha = (status: number, data: Record<string, unknown>) => Object.assign(new Error(String(status)), { response: { status, data: { success: false, error: 'x', data } } });
const post = vi.fn(); const get = vi.fn();
vi.mock('../../services/api', () => ({ default: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a) } }));
const { Medicoes, lerValorMedido } = await import('./Medicoes');
const { usePrefs } = await import('../ds');

const SHA = 'ab'.repeat(32);
const REL = { rowsRead: 10, outOfScope: 4, inScope: 6, imported: 5, malformedStations: {}, skipped: { parameter_not_in_rule: 1, no_value: 0 },
  rejected: { unparsable_value: 0, invalidRows: 0, invalid: {} }, normalized: {}, ambiguousSuffixes: {} };
const montar = () => render(<MemoryRouter><Medicoes /></MemoryRouter>);
function escolherCsv(texto = 'estacao,data\n') {
  const arquivo = new File([texto], 'canonico.csv', { type: 'text/csv' });
  fireEvent.change(screen.getByLabelText('CSV canônico do INEA'), { target: { files: [arquivo] } });
}

describe('Medicoes', () => {
  beforeEach(() => { vi.clearAllMocks(); usePrefs.getState().setIdioma('pt'); });

  it('checks the INEA file without storing, shows the report, then imports on request', async () => {
    post.mockResolvedValueOnce(ok({ dryRun: true, report: REL, blockers: [], toImport: 5 }));
    montar(); escolherCsv('estacao,data,parametro_id\n');
    fireEvent.change(screen.getByLabelText('SHA-256 da planilha original'), { target: { value: SHA } });
    fireEvent.change(screen.getByLabelText('Estações a importar'), { target: { value: '00rj04mc0010' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conferir sem gravar' }));
    expect(await screen.findByText('Relatório da conferência')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith(`/measurements/import-inea?sha256=${SHA}&stations=00RJ04MC0010&dryRun=1`, 'estacao,data,parametro_id\n', expect.objectContaining({ headers: { 'Content-Type': 'text/csv' } }));
    post.mockResolvedValueOnce(ok({ dryRun: false, report: REL, inserted: 5, duplicates: 0 }, 201));
    fireEvent.click(screen.getByRole('button', { name: 'Importar 5 medições' }));
    expect(await screen.findByText('5 medições gravadas')).toBeInTheDocument();
    expect(post).toHaveBeenLastCalledWith(`/measurements/import-inea?sha256=${SHA}&stations=00RJ04MC0010&dryRun=0`, 'estacao,data,parametro_id\n', expect.anything());
  });

  it('offers no import while the check lists blockers', async () => {
    post.mockResolvedValueOnce(ok({ dryRun: true, report: REL, blockers: ['2 requested rows with a value that is not a number'], toImport: 5 }));
    montar(); escolherCsv();
    fireEvent.change(screen.getByLabelText('SHA-256 da planilha original'), { target: { value: SHA } });
    fireEvent.change(screen.getByLabelText('Estações a importar'), { target: { value: '00RJ04MC0010' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conferir sem gravar' }));
    expect(await screen.findByText('2 requested rows with a value that is not a number')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Importar/ })).toBeNull();
  });

  it('sends nothing with a bad fingerprint or station code', () => {
    montar(); escolherCsv();
    fireEvent.change(screen.getByLabelText('SHA-256 da planilha original'), { target: { value: 'abc' } });
    fireEvent.change(screen.getByLabelText('Estações a importar'), { target: { value: 'MC0010' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conferir sem gravar' }));
    expect(screen.getByText(/64 caracteres hexadecimais/)).toBeInTheDocument();
    expect(screen.getByText('Códigos fora do formato de 12 caracteres: MC0010.')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('says when the server has no import route yet', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('404'), { response: { status: 404, data: { success: false, error: 'Route not found' } } }));
    montar(); escolherCsv();
    fireEvent.change(screen.getByLabelText('SHA-256 da planilha original'), { target: { value: SHA } });
    fireEvent.change(screen.getByLabelText('Estações a importar'), { target: { value: '00RJ04MC0010' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conferir sem gravar' }));
    expect(await screen.findByText('Este servidor ainda não tem a importação pela tela. Nada foi gravado.')).toBeInTheDocument();
  });

  it('stores a manual batch and lists the rows the server refused', async () => {
    montar();
    fireEvent.click(screen.getByRole('tab', { name: 'Lançar medição' }));
    fireEvent.change(screen.getByLabelText('Estação'), { target: { value: 'mc0010' } });
    fireEvent.change(screen.getByLabelText('Data da coleta'), { target: { value: '2025-03-10' } });
    fireEvent.change(screen.getByLabelText('Valor'), { target: { value: '7,2' } });
    fireEvent.change(screen.getByLabelText('Referência da origem'), { target: { value: 'laudo 42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar à lista' }));
    expect(within(screen.getByRole('table', { name: 'Medições a gravar' })).getByText('MC0010')).toBeInTheDocument();
    post.mockRejectedValueOnce(falha(400, { invalid: [{ index: 0, errors: ['unit x is not accepted for OD_mg_L_O2'] }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Gravar 1 medições' }));
    expect(await screen.findByText('Linha 1: unit x is not accepted for OD_mg_L_O2')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/measurements', { measurements: [{ stationCode: 'MC0010', sampledAt: '2025-03-10', parameter: 'OD_mg_L_O2', value: 7.2, unit: 'mg/L O2', qualifier: null, source: 'MANUAL', sourceRef: 'laudo 42' }] });
  });

  it('refuses a thousands-grouped value in PT-BR instead of storing it as a small number', () => {
    montar();
    fireEvent.click(screen.getByRole('tab', { name: 'Lançar medição' }));
    fireEvent.change(screen.getByLabelText('Estação'), { target: { value: 'mc0010' } });
    fireEvent.change(screen.getByLabelText('Data da coleta'), { target: { value: '2025-03-10' } });
    fireEvent.change(screen.getByLabelText('Valor'), { target: { value: '1.000' } });
    fireEvent.change(screen.getByLabelText('Referência da origem'), { target: { value: 'laudo 42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar à lista' }));
    expect(screen.getByText(/sem separador de milhar/)).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Medições a gravar' })).toBeNull();
  });
});

describe('lerValorMedido', () => {
  it('reads only the decimal separator of the language', () => {
    expect(lerValorMedido('7,2', 'pt')).toBe(7.2);
    expect(lerValorMedido('-0,5', 'pt')).toBe(-0.5);
    expect(lerValorMedido('1200', 'pt')).toBe(1200);
    expect(lerValorMedido('7.2', 'en')).toBe(7.2);
    expect(lerValorMedido('1.000', 'pt')).toBeNull();
    expect(lerValorMedido('1.000,5', 'pt')).toBeNull();
    expect(lerValorMedido('7,2', 'en')).toBeNull();
    expect(lerValorMedido('1,000', 'en')).toBeNull();
    expect(lerValorMedido('', 'pt')).toBeNull();
  });
});
