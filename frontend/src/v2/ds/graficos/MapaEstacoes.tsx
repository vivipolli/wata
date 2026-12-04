/* Stations sketch (not cartography). Rivers fill downstream (clip, transform only), stations
 * sprout as drops: success drop with a check for stations whose periods were released, alert drop
 * with a cross where a period was rejected. Hover/focus shows code and result; click opens it. */
import { useEffect, useId, useRef, useState } from 'react';
import { animar, CURVA } from '../movimento';
import { useLargura, gotaPath } from './util';
import { useT } from '../i18n';

export interface EstacaoMapa { codigo: string; x: number; y: number; estado: 'ok' | 'alerta' | 'sem'; resumo: string }
const CONTORNO = 'M30 150C24 92 92 40 190 34S372 28 452 70S556 150 540 214S440 292 330 286S120 300 64 250S34 196 30 150Z';
const RIOS = [
  { d: 'M70 118C140 120 196 150 262 158S392 168 470 186S520 196 548 200', ordem: 3 },
  { d: 'M150 60C170 92 196 126 228 152', ordem: 2 },
  { d: 'M300 70C304 104 300 136 318 162', ordem: 2 },
  { d: 'M210 262C262 248 330 242 398 234S488 222 548 218', ordem: 2 },
  { d: 'M110 200C150 196 180 182 214 166', ordem: 1 },
];

export function MapaEstacoes({ titulo, estacoes, aoAbrir, nota }: { titulo: string; estacoes: EstacaoMapa[]; aoAbrir?: (c: string) => void; nota?: string }) {
  const t = useT(); const uid = useId().replace(/:/g, ''); const [caixa, W] = useLargura<HTMLDivElement>(); const svg = useRef<SVGSVGElement>(null);
  const [foco, setFoco] = useState<string | null>(null);
  const k = W / 560, H = Math.round(300 * k);
  useEffect(() => {
    const s = svg.current; if (!s) return;
    s.querySelectorAll<SVGRectElement>('.mp-clip').forEach((r, i) => {
      r.style.transformBox = 'view-box'; r.style.transformOrigin = '0% 50%';
      animar(r, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 900 + (3 - RIOS[i].ordem) * 150, delay: (3 - RIOS[i].ordem) * 220, easing: CURVA.mare, fill: 'backwards' });
    });
    s.querySelectorAll('.mp-gota').forEach((g, i) => {
      (g as SVGElement).style.transformBox = 'fill-box'; (g as SVGElement).style.transformOrigin = '50% 100%';
      animar(g, [{ transform: 'scale(0)', opacity: 0 }, { transform: 'scale(1.12)', opacity: 1, offset: .7 }, { transform: 'scale(1)', opacity: 1 }], { duration: 520, delay: 1100 + i * 90, easing: CURVA.corrente, fill: 'backwards' });
    });
  }, [W > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const atual = estacoes.find(e => e.codigo === foco);
  return (
    <figure className="grafico mapa">
      <figcaption className="grafico-cab"><span className="grafico-tit">{titulo}</span></figcaption>
      <div ref={caixa} className="grafico-area" style={{ height: H }}>
        <svg ref={svg} width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="group" aria-label={titulo}>
          <g transform={`scale(${k})`}>
            <path d={CONTORNO} className="mp-bacia" />
            <path d="M548 120C552 170 552 230 546 280" className="mp-costa" />
            {RIOS.map((r, i) => (
              <g key={i}>
                <clipPath id={`${uid}-r${i}`}><rect className="mp-clip" x="0" y="0" width="560" height="300" /></clipPath>
                <path d={r.d} clipPath={`url(#${uid}-r${i})`} className="mp-rio" style={{ strokeWidth: r.ordem * 1.4 }} />
              </g>
            ))}
          </g>
          {estacoes.map(e => {
            const x = e.x * k, y = e.y * k;
            return (
              <g key={e.codigo} className={`mp-est ${e.estado}`} tabIndex={0} role="button"
                aria-label={`${t('comum.estacao')} ${e.codigo}: ${e.resumo}`}
                onPointerEnter={() => setFoco(e.codigo)} onPointerLeave={() => setFoco(null)} onFocus={() => setFoco(e.codigo)} onBlur={() => setFoco(null)}
                onClick={() => aoAbrir?.(e.codigo)} onKeyDown={ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); aoAbrir?.(e.codigo); } }}>
                <circle cx={x} cy={y - 9} r="16" fill="transparent" />
                <g className="mp-gota">
                  <path d={gotaPath(x, y, 7)} />
                  {e.estado === 'ok' && <path d={`M${x - 3} ${y - 6.5}l2 2 4-4.2`} className="mp-marca" />}
                  {e.estado === 'alerta' && <path d={`M${x - 2.6} ${y - 9.6}l5.2 5.2M${x + 2.6} ${y - 9.6}l-5.2 5.2`} className="mp-marca" />}
                </g>
                <text x={x + 12} y={y - 6} className="mp-cod">{e.codigo}</text>
              </g>
            );
          })}
        </svg>
        {atual && <div className="st-dica" style={{ left: Math.min(Math.max(atual.x * k, 90), W - 90), top: Math.max(0, atual.y * k - 86) }}><span className="st-dica-data mono">{atual.codigo}</span><span>{atual.resumo}</span></div>}
      </div>
      <ul className="legenda mapa-leg">
        <li><svg width="12" height="16" aria-hidden="true"><path d={gotaPath(6, 15, 5)} fill="var(--c-sucesso)" /></svg>{t.idioma === 'en' ? 'periods released' : 'períodos liberados'}</li>
        <li><svg width="12" height="16" aria-hidden="true"><path d={gotaPath(6, 15, 5)} fill="var(--c-alerta)" /></svg>{t.idioma === 'en' ? 'period rejected' : 'período rejeitado'}</li>
      </ul>
      {nota && <p className="grafico-nota">{nota}</p>}
      <table className="sr"><caption>{titulo}</caption><thead><tr><th scope="col">{t('comum.estacao')}</th><th scope="col">{t('comum.situacao')}</th></tr></thead>
        <tbody>{estacoes.map(e => <tr key={e.codigo}><th scope="row">{e.codigo}</th><td>{e.resumo}</td></tr>)}</tbody></table>
    </figure>
  );
}
