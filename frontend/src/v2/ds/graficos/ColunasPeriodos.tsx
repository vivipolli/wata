/* Score per period as glass tubes of water against the threshold line. Tubes fill with a damped
 * settle, staggered. Each tube is focusable and states its value; below-threshold tubes take the
 * alert tone and a hatch texture so the difference survives without colour. */
import { useEffect, useId, useRef } from 'react';
import { animar, CURVA } from '../movimento';
import { useLargura } from './util';
import { useT } from '../i18n';

export interface Coluna { rotulo: string; valor: number; selecionada?: boolean }
export function ColunasPeriodos({ titulo, colunas, limiar, aoSelecionar }: { titulo: string; colunas: Coluna[]; limiar: number; aoSelecionar?: (i: number) => void }) {
  const t = useT(); const uid = useId().replace(/:/g, ''); const [caixa, W] = useLargura<HTMLDivElement>(); const g = useRef<SVGGElement>(null);
  const H = 250, base = H - 30, ih = H - 72, n = colunas.length;
  const esq = 64, bw = Math.min(40, Math.max(22, (W - esq - 16) / n * .45)), gap = n > 1 ? (W - esq - 16 - n * bw) / (n - 1) : 0;
  useEffect(() => {
    g.current?.querySelectorAll('.cp-agua').forEach((el, i) => {
      (el as SVGElement).style.transformBox = 'fill-box'; (el as SVGElement).style.transformOrigin = '50% 100%';
      animar(el, [{ transform: 'scaleY(0)' }, { transform: 'scaleY(1.04)', offset: .7 }, { transform: 'scaleY(.99)', offset: .86 }, { transform: 'scaleY(1)' }], { duration: 1000, delay: i * 90, easing: CURVA.corrente, fill: 'backwards' });
    });
  }, [colunas.map(c => c.valor).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const ly = base - ih * limiar / 100;
  return (
    <figure className="grafico colunas">
      <figcaption className="grafico-cab"><span className="grafico-tit">{titulo}</span></figcaption>
      <div ref={caixa} className="grafico-area" style={{ height: H }}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="group" aria-label={titulo}>
          <defs>
            <linearGradient id={`${uid}-g`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--g-topo)" stopOpacity=".85" /><stop offset="1" stopColor="var(--g-base)" stopOpacity=".55" /></linearGradient>
            <pattern id={`${uid}-h`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="var(--c-superficie)" strokeWidth="2" strokeOpacity=".55" /></pattern>
          </defs>
          <g ref={g}>
            {colunas.map((c, i) => {
              const x = esq + i * (bw + gap), hv = ih * c.valor / 100, baixo = c.valor < limiar;
              return (
                <g key={c.rotulo} className={`cp-tubo ${c.selecionada ? 'sel' : ''}`} tabIndex={0} role="img"
                  aria-label={`${c.rotulo}: ${t('comum.score')} ${c.valor}${baixo ? `, ${t.idioma === 'en' ? 'below threshold' : 'abaixo do limiar'}` : ''}`}
                  onClick={() => aoSelecionar?.(i)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); aoSelecionar?.(i); } }}>
                  <rect x={x} y={base - ih} width={bw} height={ih} rx={bw / 2} className="cp-vidro" />
                  <rect className="cp-agua" x={x + 3} y={base - hv + 3} width={bw - 6} height={Math.max(0, hv - 6)} rx={(bw - 6) / 2} fill={baixo ? 'var(--c-alerta)' : `url(#${uid}-g)`} />
                  {baixo && <rect x={x + 3} y={base - hv + 3} width={bw - 6} height={Math.max(0, hv - 6)} rx={(bw - 6) / 2} fill={`url(#${uid}-h)`} />}
                  <rect x={x + 6} y={base - ih + 8} width="3.5" height={ih - 22} rx="1.75" className="cp-brilho" />
                  <text x={x + bw / 2} y={base - hv - 8} textAnchor="middle" className="cp-valor">{c.valor}</text>
                  <text x={x + bw / 2} y={H - 10} textAnchor="middle" className="cp-rot">{c.rotulo}</text>
                </g>
              );
            })}
          </g>
          <line x1="8" x2={W - 8} y1={ly} y2={ly} className="md-limiar" />
          <text x={8} y={ly - 6} className="md-limiar-rot cp-limiar-rot">{t('comum.limiar')} {limiar}</text>
        </svg>
      </div>
    </figure>
  );
}
