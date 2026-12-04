/* Where the deposited value went, as a river that branches. Branch width is proportional to the
 * value; zero branches stay visible as a dashed hairline so "nothing here" is stated, not hidden.
 * Water fills the channels from the source (clip, transform only). Table always available. */
import { useEffect, useId, useRef, useState } from 'react';
import { animar, CURVA } from '../movimento';
import { useLargura } from './util';
import { useT, fmtNum } from '../i18n';

export interface Ramo { rotulo: string; valor: number; cor: string }
export function SankeyFluvial({ titulo, origem, ramos, unidade }: { titulo: string; origem: string; ramos: Ramo[]; unidade: string }) {
  const t = useT(); const uid = useId().replace(/:/g, ''); const [caixa, W] = useLargura<HTMLDivElement>(); const clip = useRef<SVGRectElement>(null);
  const [tabela, setTabela] = useState(false);
  const estreito = W < 520; const H = estreito ? 250 : 210;
  const total = ramos.reduce((a, r) => a + r.valor, 0); const esp = 110; const kk = esp / Math.max(total, 1e-9);
  const x0 = 4, x1 = estreito ? W * .3 : W * .34, x2 = estreito ? W - 12 : W - 190;
  let yIn = 46; let yOut = 26;
  const geo = ramos.map((r, i) => {
    const w = r.valor * kk, ya = yIn + w / 2, yb = yOut + Math.max(w, 2) / 2 + i * (estreito ? 30 : 16);
    yIn += w; yOut += Math.max(w, 2);
    return { r, w, ya, yb, path: `M${x0} ${ya}L${x1} ${ya}C${(x1 + x2) / 2} ${ya} ${(x1 + x2) / 2} ${yb} ${x2} ${yb}` };
  });
  useEffect(() => {
    const r = clip.current; if (!r) return; r.style.transformBox = 'view-box'; r.style.transformOrigin = '0% 50%';
    animar(r, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 1600, easing: CURVA.mare });
  }, [W > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <figure className="grafico sankey">
      <figcaption className="grafico-cab"><span className="grafico-tit">{titulo}</span>
        <button type="button" className="link-botao" aria-pressed={tabela} onClick={() => setTabela(v => !v)}>{tabela ? t('comum.ocultarTabela') : t('comum.verTabela')}</button></figcaption>
      <div ref={caixa} className="grafico-area" style={{ height: H }}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${titulo}: ${geo.map(g => `${g.r.rotulo} ${fmtNum(g.r.valor, t.idioma)} ${unidade}`).join('; ')}`}>
          <defs><clipPath id={`${uid}-c`}><rect ref={clip} x="0" y="0" width={W} height={H} /></clipPath></defs>
          <text x={x0} y={34} className="sk-origem">{origem} · {fmtNum(total, t.idioma)} {unidade}</text>
          <g clipPath={`url(#${uid}-c)`}>
            {geo.map((g, i) => g.w > 0 ? (
              <g key={i}>
                <path d={g.path} className="sk-agua" style={{ stroke: g.r.cor, strokeWidth: g.w }} />
                <path d={g.path} className="sk-margem" style={{ stroke: g.r.cor }} />
              </g>
            ) : <path key={i} d={g.path} className="sk-zero" style={{ stroke: g.r.cor }} />)}
          </g>
          {geo.map((g, i) => estreito
            ? <text key={i} x={x2} y={g.yb - Math.max(g.w, 2) / 2 - 6} textAnchor="end" className="sk-rot"><tspan className="num" fontWeight="600">{fmtNum(g.r.valor, t.idioma)} {unidade}</tspan> · {g.r.rotulo}</text>
            : <text key={i} x={x2 + 10} y={g.yb + 4} className="sk-rot"><tspan className="num" fontWeight="600">{fmtNum(g.r.valor, t.idioma)} {unidade}</tspan> · {g.r.rotulo}</text>)}
        </svg>
      </div>
      {tabela && (
        <div className="tabela-caixa grafico-tabela"><table className="tabela compacta"><caption className="sr">{titulo}</caption>
          <thead><tr><th scope="col">{t.idioma === 'en' ? 'From' : 'Origem'}</th><th scope="col">{t.idioma === 'en' ? 'To' : 'Destino'}</th><th scope="col" className="fim">{t('comum.valor')} ({unidade})</th></tr></thead>
          <tbody>{ramos.map(r => <tr key={r.rotulo}><th scope="row">{origem}</th><td data-rotulo={t.idioma === 'en' ? 'To' : 'Destino'}>{r.rotulo}</td><td className="fim num" data-rotulo={t('comum.valor')}>{fmtNum(r.valor, t.idioma)}</td></tr>)}</tbody>
        </table></div>
      )}
    </figure>
  );
}
