/* Fictional sample values for the component gallery only. Nothing here is a real station,
 * account, hash or reading; real screens read from the API. */
import type { EstadoPeriodo, EstacaoMapa } from '../ds';

export interface Periodo {
  estacao: string; ano: number; idPeriodo: number; score: number; estado: EstadoPeriodo;
  auditHash: string; txHcs: string; txLiberacao: string | null; coletas: number | null;
}

export const ESTACOES = ['EXEMPLO-1', 'EXEMPLO-2', 'EXEMPLO-3', 'EXEMPLO-4'] as const;
export const ACORDOS = ESTACOES.map((estacao, i) => ({ estacao, idOnchain: i }));
export const COR_ESTACAO: Record<string, string> = {
  'EXEMPLO-1': 'var(--wata-serie-1)', 'EXEMPLO-2': 'var(--wata-serie-2)',
  'EXEMPLO-3': 'var(--wata-serie-3)', 'EXEMPLO-4': 'var(--wata-serie-4)',
};
export const FONTE = { produtor: '0.0.1000001', financiador: '0.0.1000002' };

const hex = (n: number) => Array.from({ length: 64 }, (_, i) => ((n * 7 + i * 5) % 16).toString(16)).join('');
const ANOS = [2015, 2016, 2017, 2018, 2019, 2020];
export const PERIODOS: Periodo[] = ESTACOES.flatMap((estacao, e) => ANOS.map((ano, k) => ({
  estacao, ano, idPeriodo: e * 10 + k, score: 78 + ((e * 5 + k * 3) % 18),
  estado: 'Released' as EstadoPeriodo, auditHash: hex(e * 10 + k),
  txHcs: `0.0.2000001@${1700000000 + k}.000000001`, txLiberacao: `0.0.1000001@${1700000100 + k}.000000001`, coletas: 2 + (k % 3),
})));
export const periodosDe = (estacao: string) => PERIODOS.filter(p => p.estacao === estacao);

export const JANELA_REPLAY: [number, number] = [Date.UTC(2015, 0, 1), Date.UTC(2020, 11, 31, 23, 59)];
export const turbidez = (estacao: string) => {
  const e = ESTACOES.indexOf(estacao as typeof ESTACOES[number]) + 1;
  return Array.from({ length: 24 }, (_, i) => ({ t: Date.UTC(2015, 0, 1) + i * 90 * 86400000, v: 8 + ((i * 7 * e) % 31) }));
};

export const estacoesMapa = (en: boolean): EstacaoMapa[] => ESTACOES.map((codigo, i) => ({
  codigo, x: [0.22, 0.44, 0.62, 0.8][i], y: [0.6, 0.3, 0.55, 0.35][i], estado: i === 3 ? 'alerta' : 'ok',
  resumo: en ? 'Sample point, not a real station' : 'Ponto de exemplo, não é uma estação real',
}));
