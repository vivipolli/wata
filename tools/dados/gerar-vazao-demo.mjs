#!/usr/bin/env node
/* Builds frontend/src/v2/demo/dadosVazao.ts: a fixed snapshot of
 *  - the monthly mean discharge (m3/s) of ANA station 59125000 GALDINOPOLIS (Rio Macae), read from the ANA public
 *    web service (HidroSerieHistorica, tipoDados=3), consistency level as published, and
 *  - the INEA measurements of station MC0010 (Rio Macae) for the two parameters the demo shows, read from the
 *    normalised CSV derived from the INEA public spreadsheet (same spreadsheet the backend importer uses).
 * Every value is read from its source, never typed. The snapshot records the URL, the access date and the file hash.
 *
 * Usage: node tools/dados/gerar-vazao-demo.mjs --inea-csv <medicoes_longo.csv> --inea-xlsx <dados-brutos-RH-2012-2025.xlsx> --inea-estacoes <estacoes_candidatas.csv>
 * Needs network access to telemetriaws1.ana.gov.br (public, no login). Plain Node, no dependencies. */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ANA = 'http://telemetriaws1.ana.gov.br/ServiceANA.asmx';
const ESTACAO = '59125000';
const DE = '01/01/2015'; const ATE = '31/12/2020';
const SAIDA = resolve(dirname(fileURLToPath(import.meta.url)), '../../frontend/src/v2/demo/dadosVazao.ts');
const PARAMETROS_INEA = new Map([['Oxigênio dissolvido', 'OD'], ['Turbidez', 'TURBIDEZ']]);

const arg = n => { const i = process.argv.indexOf(`--${n}`); if (i < 0 || !process.argv[i + 1]) { console.error(`missing --${n}`); process.exit(2); } return process.argv[i + 1]; };
const tag = (bloco, nome) => { const m = new RegExp(`<${nome}>([^<]*)</${nome}>`).exec(bloco); return m ? m[1].trim() : null; };
const blocos = (xml, nome) => [...xml.matchAll(new RegExp(`<${nome}[ >][\\s\\S]*?</${nome}>`, 'g'))].map(m => m[0]);
const get = async url => { const r = await fetch(url, { signal: AbortSignal.timeout(60000) }); if (!r.ok) throw new Error(`ANA answered ${r.status}`); return r.text(); };

const urlSerie = `${ANA}/HidroSerieHistorica?codEstacao=${ESTACAO}&dataInicio=${DE}&dataFim=${ATE}&tipoDados=3&nivelConsistencia=`;
const urlInventario = `${ANA}/HidroInventario?codEstDE=${ESTACAO}&codEstATE=${ESTACAO}&tpEst=&nmEst=&nmRio=&codSubBacia=&codBacia=&nmMunicipio=&nmEstado=&sgResp=&sgOper=&telemetrica=`;
const [serieXml, invXml] = [await get(urlSerie), await get(urlInventario)];

const inv = blocos(invXml, 'Table')[0];
if (!inv || tag(inv, 'Codigo') !== ESTACAO) throw new Error('station not found in the ANA inventory');
const num = s => { const n = Number(s); if (s === null || !Number.isFinite(n)) throw new Error(`not a number: ${s}`); return n; };
const vazao = blocos(serieXml, 'SerieHistorica').map(b => {
  if (tag(b, 'EstacaoCodigo') !== ESTACAO) throw new Error('record of another station');
  return { mes: tag(b, 'DataHora').slice(0, 7), media: num(tag(b, 'Media')), maxima: num(tag(b, 'Maxima')), minima: num(tag(b, 'Minima')),
    status: num(tag(b, 'MediaStatus')), consistencia: num(tag(b, 'NivelConsistencia')) };
}).sort((a, b) => a.mes.localeCompare(b.mes));
if (new Set(vazao.map(v => v.mes)).size !== vazao.length) throw new Error('duplicate month in the ANA answer');
if (vazao.length === 0) throw new Error('the ANA answer has no records');

// INEA MC0010: both codes in the INEA catalogue (00RJ04MC0010, 00RJ24MC0010) name the same coordinates, Rio Macae
const linhas = readFileSync(arg('inea-csv'), 'utf8').split('\n').slice(1).filter(Boolean).map(l => l.split(','));
const qualidade = linhas.filter(c => /MC0010$/.test(c[0]) && PARAMETROS_INEA.has(c[3]) && c[1] >= '2015-01-01' && c[1] <= '2020-12-31')
  .map(c => ({ estacao: c[0], data: c[1], parametro: PARAMETROS_INEA.get(c[3]), unidade: c[4] === 'UNT' || c[4] === 'uT' || c[4] === 'NTU' ? 'UNT' : c[4], qualificador: c[5] || null, bruto: c[6], valor: c[7] === '' ? null : Number(c[7]) }))
  .sort((a, b) => a.data.localeCompare(b.data) || a.parametro.localeCompare(b.parametro) || a.estacao.localeCompare(b.estacao));
// Coordinates of MC0010 read from the INEA station catalogue, never typed
const catalogo = readFileSync(arg('inea-estacoes'), 'utf8').split('\n').map(l => l.split(',')).find(c => c[1] === '00RJ04MC0010');
if (!catalogo) throw new Error('MC0010 not in the INEA station catalogue');
const linhasEst = { lat: catalogo[2], lon: catalogo[3] };
const rad = x => x * Math.PI / 180;
const estLat = Number(tag(inv, 'Latitude')); const estLon = Number(tag(inv, 'Longitude'));
const a = Math.sin(rad(Number(linhasEst.lat) - estLat) / 2) ** 2 + Math.cos(rad(estLat)) * Math.cos(rad(Number(linhasEst.lat))) * Math.sin(rad(Number(linhasEst.lon) - estLon) / 2) ** 2;
const distKm = Math.round(2 * 6371 * Math.asin(Math.sqrt(a)) * 10) / 10;
const shaXlsx = createHash('sha256').update(readFileSync(arg('inea-xlsx'))).digest('hex');
const acessadoEm = new Date().toISOString().slice(0, 10);

const MC = { lat: Number(linhasEst.lat), lon: Number(linhasEst.lon) };
const j = o => JSON.stringify(o);
const saida = `/* Fixed snapshot for the demo's hydrological context. Generated by tools/dados/gerar-vazao-demo.mjs; do not edit by hand.
 * Discharge: ANA (Agencia Nacional de Aguas e Saneamento Basico), station ${ESTACAO}, public web service, no login.
 * Quality: INEA station MC0010, the same public spreadsheet the score measurements come from.
 * The discharge is context only: it is not an input of the score rule and is not linked to station IM0010. */

export const FONTE_VAZAO = {
  orgao: 'ANA', servico: 'HidroWeb telemetria (HidroSerieHistorica, tipoDados=3, vazoes)', urlSerie: ${j(urlSerie)}, urlInventario: ${j(urlInventario)},
  acessadoEm: ${j(acessadoEm)}, periodo: '2015-01 a 2020-12', unidade: 'm3/s', grandeza: 'vazao media mensal',
  // Status code as published by the ANA for each monthly mean; kept as is, not interpreted here
  estacao: { codigo: ${j(tag(inv, 'Codigo'))}, nome: ${j(tag(inv, 'Nome'))}, rio: ${j(tag(inv, 'RioNome'))}, municipio: ${j(tag(inv, 'nmMunicipio'))}, lat: ${tag(inv, 'Latitude')}, lon: ${tag(inv, 'Longitude')}, areaDrenagemKm2: ${tag(inv, 'AreaDrenagem')}, operadora: ${j(tag(inv, 'OperadoraSigla'))} },
} as const;

/** INEA quality point shown beside the ANA discharge; distanciaAnaKm is the straight-line distance between the two catalogue coordinates. */
export const FONTE_QUALIDADE_MC0010 = {
  orgao: 'INEA', planilha: 'Dados brutos RH 2012-2025', xlsxSha256: ${j(shaXlsx)},
  normalizacao: 'medicoes_longo.csv (inea_normalize.py), columns estacao, data, parametro, unidade, qualificador, valor_bruto, valor_num',
  estacao: { codigo: 'MC0010', codigosInea: ['00RJ04MC0010', '00RJ24MC0010'], rio: 'Rio Macaé', lat: ${MC.lat}, lon: ${MC.lon}, distanciaAnaKm: ${distKm} },
} as const;

export interface VazaoMensal { mes: string; media: number; maxima: number; minima: number; status: number; consistencia: number }
export interface QualidadeMc0010 { estacao: string; data: string; parametro: 'OD' | 'TURBIDEZ'; unidade: string; qualificador: string | null; bruto: string; valor: number | null }

export const VAZAO_GALDINOPOLIS: readonly VazaoMensal[] = [
${vazao.map(v => `  ${j(v)},`).join('\n')}
];

export const QUALIDADE_MC0010: readonly QualidadeMc0010[] = [
${qualidade.map(q => `  ${j(q)},`).join('\n')}
];
`;
writeFileSync(SAIDA, saida);
console.log(`wrote ${SAIDA}: ${vazao.length} monthly discharges, ${qualidade.length} INEA measurements, accessed ${acessadoEm}`);
