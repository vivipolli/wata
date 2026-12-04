/* Score against the threshold as a drop that fills. The level rises from the bottom and the
 * meniscus rocks once, damped. Above/below is stated in words with an icon beside the drop,
 * so the colour of the water never has to carry the meaning. */
import { useEffect, useId, useRef } from 'react';
import { animar, CURVA } from '../movimento';
import { gotaPath } from './util';
import { Icone } from '../Icone';
import { useT } from '../i18n';

export function MedidorScore({ score, limiar, rotulo, tamanho = 180 }: { score: number; limiar: number; rotulo?: string; tamanho?: number }) {
  const t = useT(); const uid = useId().replace(/:/g, ''); const nivel = useRef<SVGGElement>(null);
  const W = 200, H = 200, r = 62, base = 186, cx = 90, topo = base - r * 2.75, alt = base - topo;
  const y = (v: number) => base - alt * v / 100;
  const acima = score >= limiar;
  useEffect(() => {
    animar(nivel.current, [
      { transform: `translate(-40px, ${alt * score / 100}px)` },
      { transform: 'translate(-6px, -3px)', offset: .78 },
      { transform: 'translate(-20px, 1px)', offset: .9 },
      { transform: 'translate(-16px, 0px)' },
    ], { duration: 1400, easing: CURVA.corrente });
  }, [score]); // eslint-disable-line react-hooks/exhaustive-deps
  const d = gotaPath(cx, base, r);
  const yl = y(score);
  return (
    <div className="medidor">
      <svg viewBox={`0 0 ${W} ${H}`} width={tamanho * W / H} height={tamanho} role="img"
        aria-label={`${rotulo ? rotulo + ': ' : ''}${t('comum.score')} ${score} ${t('comum.de')} 100; ${t('comum.limiar')} ${limiar}; ${acima ? t('estado.Approved') : t('estado.Rejected')}`}>
        <defs>
          <clipPath id={`${uid}-k`}><path d={d} /></clipPath>
          <linearGradient id={`${uid}-g`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--g-topo)" stopOpacity=".9" /><stop offset="1" stopColor="var(--g-base)" stopOpacity=".55" /></linearGradient>
        </defs>
        <path d={d} className="md-vazio" />
        <g clipPath={`url(#${uid}-k)`}>
          <g ref={nivel} style={{ transform: 'translate(-16px, 0px)' }}>
            <path d={`M0 ${yl}q20 -5 40 0t40 0t40 0t40 0t40 0V${H}H0z`} fill={`url(#${uid}-g)`} />
            <path d={`M0 ${yl}q20 -5 40 0t40 0t40 0t40 0t40 0`} className="md-sup" />
          </g>
        </g>
        <line x1={cx - r - 8} x2={cx + r + 8} y1={y(limiar)} y2={y(limiar)} className="md-limiar" />
        <text x={cx + r + 12} y={y(limiar) + 4} className="md-limiar-rot">{limiar}</text>
        <path d={d} className="md-borda" />
        <path d={`M${cx - r * .7} ${topo + r * 2.05}q-4 20 8 36`} className="md-brilho" />
        <text x={cx} y={base - r * .58} textAnchor="middle" className={`md-num ${score >= 100 ? 'longo' : ''}`}>{score}</text>
      </svg>
      <span className={`md-estado ${acima ? 'ok' : 'baixo'}`}>
        <Icone id={acima ? 'aprovado' : 'alerta'} tamanho={16} animarEm="montar" />
        {acima ? (t.idioma === 'en' ? `At or above threshold ${limiar}` : `Igual ou acima do limiar ${limiar}`) : (t.idioma === 'en' ? `Below threshold ${limiar}` : `Abaixo do limiar ${limiar}`)}
      </span>
    </div>
  );
}
