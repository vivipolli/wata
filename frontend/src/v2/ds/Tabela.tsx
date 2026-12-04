/* Table. Always solid (dense data never sits on glass). Personality: decanting. Rows settle into
 * place from the top on arrival; when the order changes, rows travel with the current to their new
 * place (FLIP, translateY only), the moved ones slightly softened as if seen through water.
 * Below 720 px each row becomes a labelled block, so nothing scrolls sideways. */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { animar, decantar, CURVA } from './movimento';

export interface Coluna<T> {
  chave: string; titulo: string; celula: (l: T) => ReactNode; ordenar?: (l: T) => number | string;
  alinhar?: 'fim'; mono?: boolean;
}
interface Props<T> {
  colunas: Coluna<T>[]; linhas: T[]; chaveLinha: (l: T) => string; legenda: string;
  aoAbrir?: (l: T) => void; selecionada?: string; vazio?: ReactNode; legendaVisivel?: boolean; className?: string;
}

export function Tabela<T>({ colunas, linhas, chaveLinha, legenda, aoAbrir, selecionada, vazio, legendaVisivel, className }: Props<T>) {
  const [ordem, setOrdem] = useState<{ chave: string; dir: 1 | -1 } | null>(null);
  const corpo = useRef<HTMLTableSectionElement>(null);
  const posicoes = useRef(new Map<string, number>());
  const montada = useRef(false);

  const col = colunas.find(c => c.chave === ordem?.chave);
  const vis = col?.ordenar ? [...linhas].sort((a, b) => {
    const x = col.ordenar!(a), y = col.ordenar!(b);
    return (x < y ? -1 : x > y ? 1 : 0) * (ordem!.dir);
  }) : linhas;

  useLayoutEffect(() => {
    const rows = [...(corpo.current?.querySelectorAll<HTMLTableRowElement>('tr[data-k]') ?? [])];
    if (!montada.current) { montada.current = true; decantar(rows, 50); }
    else rows.forEach(tr => {
      const k = tr.dataset.k!, antes = posicoes.current.get(k), agora = tr.getBoundingClientRect().top;
      if (antes != null && Math.abs(antes - agora) > 1) {
        animar(tr, [
          { transform: `translateY(${antes - agora}px)`, filter: 'blur(1.5px)' },
          { transform: 'translateY(0)', filter: 'blur(0px)' },
        ], { duration: 520, easing: CURVA.corrente });
      }
    });
    posicoes.current = new Map(rows.map(tr => [tr.dataset.k!, tr.getBoundingClientRect().top]));
  }, [vis.map(chaveLinha).join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`tabela-caixa ${className ?? ''}`}>
      <table className="tabela">
        <caption className={legendaVisivel ? 'tabela-legenda' : 'sr'}>{legenda}</caption>
        <thead>
          <tr>
            {colunas.map(c => {
              const ativa = ordem?.chave === c.chave;
              return (
                <th key={c.chave} scope="col" className={c.alinhar === 'fim' ? 'fim' : undefined}
                  aria-sort={ativa ? (ordem!.dir === 1 ? 'ascending' : 'descending') : c.ordenar ? 'none' : undefined}>
                  {c.ordenar ? (
                    <button type="button" className="th-ordenar" onClick={() => setOrdem(o => ({ chave: c.chave, dir: o?.chave === c.chave && o.dir === 1 ? -1 : 1 }))}>
                      {c.titulo}
                      <svg viewBox="0 0 10 12" width="10" height="12" aria-hidden="true" className={`seta ${ativa ? (ordem!.dir === 1 ? 'asc' : 'desc') : ''}`}><path d="M5 1v10M2 8l3 3 3-3" /></svg>
                    </button>
                  ) : c.titulo}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody ref={corpo}>
          {vis.length === 0 && <tr><td colSpan={colunas.length}>{vazio}</td></tr>}
          {vis.map(l => {
            const k = chaveLinha(l);
            return (
              <tr key={k} data-k={k} aria-selected={selecionada === k || undefined}
                className={aoAbrir ? 'clicavel' : undefined}
                onClick={aoAbrir ? (e) => { if (!(e.target as HTMLElement).closest('a,button')) aoAbrir(l); } : undefined}>
                {colunas.map((c, i) => (
                  <td key={c.chave} data-rotulo={c.titulo} className={`${c.alinhar === 'fim' ? 'fim' : ''} ${c.mono ? 'mono' : ''}`}>
                    {i === 0 ? <span className="td-primeira">{c.celula(l)}</span> : c.celula(l)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
