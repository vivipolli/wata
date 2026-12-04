/* Hydrological context of the demo: the monthly mean discharge of ANA station 59125000 (Rio Macaé) beside the
 * INEA quality measurements of point MC0010 (same river, about 7 km downstream). Read from the fixed snapshot
 * (dadosVazao.ts); nothing is requested. It is context only: it is not an input of the score and it is not
 * linked to station IM0010. The real app never renders it (it reaches the measurements screen through SlotMedicoes). */
import { useMemo, useState } from 'react';
import { Cartao, Seletor, Tabela, fmtNum, useT, type Chave } from '../ds';
import { FONTE_QUALIDADE_MC0010, FONTE_VAZAO, QUALIDADE_MC0010, VAZAO_GALDINOPOLIS } from './dadosVazao';
import type { ChaveDemo } from './textos';

const ANOS = [...new Set(VAZAO_GALDINOPOLIS.map(v => v.mes.slice(0, 4)))];
const ANO_INICIAL = ANOS.includes('2019') ? '2019' : ANOS[ANOS.length - 1];
// The catalogue spells the names in capitals; shown as proper names
const nomeProprio = (s: string) => s.toLocaleLowerCase('pt-BR').replace(/(^|\s)\S/g, c => c.toLocaleUpperCase('pt-BR'));

interface Linha { mes: string; vazao: number; turbidez: string[]; od: string[] }

export function ContextoVazao() {
  const t = useT(); const td = (k: ChaveDemo, v?: Record<string, string>) => t(k as Chave, v);
  const [ano, setAno] = useState(ANO_INICIAL);
  const linhas = useMemo<Linha[]>(() => VAZAO_GALDINOPOLIS.filter(v => v.mes.startsWith(ano)).map(v => {
    const doMes = (p: 'TURBIDEZ' | 'OD') => QUALIDADE_MC0010.filter(q => q.parametro === p && q.data.startsWith(v.mes) && q.valor !== null)
      .map(q => `${q.qualificador ?? ''}${fmtNum(q.valor as number, t.idioma, 3)} (${q.data.slice(8)})`);
    return { mes: v.mes, vazao: v.media, turbidez: doMes('TURBIDEZ'), od: doMes('OD') };
  }), [ano, t.idioma]);
  const e = FONTE_VAZAO.estacao;
  const [a, m, d] = FONTE_VAZAO.acessadoEm.split('-');
  const rotulo = td('demo.vazao.rotulo', { codigo: e.codigo, nome: nomeProprio(e.nome), rio: nomeProprio(e.rio),
    km: fmtNum(FONTE_QUALIDADE_MC0010.estacao.distanciaAnaKm, t.idioma, 0), inea: FONTE_QUALIDADE_MC0010.estacao.codigo });
  return (
    <Cartao className="c-12" titulo={td('demo.vazao.titulo')} aria-label={td('demo.vazao.titulo')}>
      <div className="pilha">
        <p>{rotulo}</p>
        <Seletor rotulo={td('demo.vazao.ano')} valor={ano} aoMudar={setAno} opcoes={ANOS.map(x => ({ valor: x, rotulo: x }))} />
        <Tabela<Linha> legenda={td('demo.vazao.tabela')} chaveLinha={l => l.mes} linhas={linhas}
          colunas={[
            { chave: 'm', titulo: td('demo.vazao.mes'), celula: l => l.mes },
            { chave: 'q', titulo: td('demo.vazao.vazao'), celula: l => fmtNum(l.vazao, t.idioma, 4), alinhar: 'fim' },
            { chave: 't', titulo: td('demo.vazao.turbidez'), celula: l => l.turbidez.join(' · ') || '—', alinhar: 'fim' },
            { chave: 'o', titulo: td('demo.vazao.od'), celula: l => l.od.join(' · ') || '—', alinhar: 'fim' },
          ]} />
        <p className="pequeno secundario">{td('demo.vazao.nota', { data: t.idioma === 'en' ? FONTE_VAZAO.acessadoEm : `${d}/${m}/${a}`, area: fmtNum(e.areaDrenagemKm2, t.idioma, 0) })}</p>
      </div>
    </Cartao>
  );
}
