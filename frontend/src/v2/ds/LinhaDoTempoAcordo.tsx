/* Agreement timeline: the periods of one agreement along a watercourse. Water runs only up to the
 * last period that has an on-chain result; each reached period crystallises into a hexagonal
 * facet coloured by its state (with its own glyph); a selected period gets a focus ring. The
 * periods are a radio group: arrows move, the choice drives the panel beside it. */
import { useEffect, useId, useRef } from 'react';
import { animar, cristalizar, CURVA } from './movimento';
import { useLargura } from './graficos/util';
import { useT } from './i18n';
import type { EstadoPeriodo } from './SeloEstado';

export interface PeriodoLinha { id: string; rotulo: string; score: number | null; estado: EstadoPeriodo }
const COR: Record<EstadoPeriodo, string> = {
  None: 'var(--c-texto-2)', PendingApproval: 'var(--c-estado-pendente)', InReview: 'var(--c-estado-revisao)',
  Approved: 'var(--c-estado-aprovado)', Released: 'var(--c-estado-liberado)', Rejected: 'var(--c-estado-rejeitado)', ClosedNoPay: 'var(--c-estado-encerrado)', BelowThreshold: 'var(--c-estado-encerrado)', Reopened: 'var(--c-estado-pendente)',
};

export function LinhaDoTempoAcordo({ periodos, selecionado, aoSelecionar, rotulo }: { periodos: PeriodoLinha[]; selecionado: string; aoSelecionar: (id: string) => void; rotulo: string }) {
  const t = useT(); const uid = useId().replace(/:/g, ''); const [caixa, W] = useLargura<HTMLDivElement>();
  const agua = useRef<SVGRectElement>(null); const nos = useRef<HTMLDivElement>(null);
  const H = 150, n = periodos.length, pad = Math.min(56, W / (n * 2));
  const X = (i: number) => n === 1 ? W / 2 : pad + i * ((W - pad * 2) / (n - 1));
  const Y = (i: number) => 70 + Math.sin(i * 1.25 + .4) * 12;
  let d = `M0 ${Y(0)}`;
  for (let i = 0; i < n; i++) { const px = i ? X(i - 1) : 0, py = i ? Y(i - 1) : Y(0), x = X(i), y = Y(i); d += `C${(px + x) / 2} ${py} ${(px + x) / 2} ${y} ${x} ${y}`; }
  d += `C${W - 10} ${Y(n - 1)} ${W - 6} ${Y(n - 1) + 6} ${W} ${Y(n - 1) + 6}`;
  const alcance = periodos.map(p => p.estado !== 'None').lastIndexOf(true);
  const fimAgua = alcance >= 0 ? X(alcance) : 0;

  useEffect(() => {
    const r = agua.current; if (r) { r.style.transformBox = 'view-box'; r.style.transformOrigin = '0% 50%';
      animar(r, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 1600, easing: CURVA.mare }); }
    nos.current?.querySelectorAll('.lt-hex').forEach((h, i) => { if (periodos[i].estado !== 'None') cristalizar(h, 250 + i * 200); else animar(h, [{ opacity: 0 }, { opacity: 1 }], { duration: 400, delay: 1300 }); });
  }, [periodos.map(p => p.id + p.estado).join(), W > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const idx = periodos.findIndex(p => p.id === selecionado);
  const mover = (dlt: number) => { const j = (idx + dlt + n) % n; aoSelecionar(periodos[j].id); requestAnimationFrame(() => nos.current?.querySelector<HTMLButtonElement>(`[data-id="${periodos[j].id}"]`)?.focus()); };
  return (
    <div className="linha-tempo" ref={caixa}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" className="lt-svg">
        <defs><clipPath id={`${uid}-a`}><rect ref={agua} x="0" y="0" width={fimAgua} height={H} /></clipPath></defs>
        <path d={d} className="lt-leito" />
        <path d={d} className="lt-agua" clipPath={`url(#${uid}-a)`} />
        <path d={d} className="lt-luz" clipPath={`url(#${uid}-a)`} />
      </svg>
      <div ref={nos} className="lt-nos" role="radiogroup" aria-label={rotulo}>
        {periodos.map((p, i) => {
          const sel = p.id === selecionado, cor = COR[p.estado];
          return (
            <button key={p.id} type="button" role="radio" aria-checked={sel} data-id={p.id} tabIndex={sel ? 0 : -1}
              className={`lt-no ${sel ? 'sel' : ''} e-${p.estado}`} style={{ left: X(i), top: Y(i) }}
              aria-label={`${p.rotulo}: ${p.score != null ? `${t('comum.score')} ${p.score}, ` : ''}${t(`estado.${p.estado}` as const)}`}
              onClick={() => aoSelecionar(p.id)}
              onKeyDown={e => { if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); mover(1); } if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); mover(-1); } }}>
              <span className="lt-score num">{p.score ?? '—'}</span>
              <svg className="lt-hex" viewBox="-18 -20 36 40" width="36" height="40" aria-hidden="true">
                {p.estado === 'None'
                  ? <path d="M0 -16l13.9 8v16L0 16l-13.9 -8v-16z" fill="var(--c-superficie)" stroke={cor} strokeWidth="1.5" strokeDasharray="3 3" />
                  : <path d="M0 -16l13.9 8v16L0 16l-13.9 -8v-16z" fill={cor} stroke="var(--c-superficie)" strokeWidth="2" />}
                {p.estado === 'Released' && <path d="M-5 0l3.5 3.5 6.5-7" className="lt-glifo" />}
                {p.estado === 'Approved' && <circle r="4" className="lt-glifo" />}
                {p.estado === 'Rejected' && <path d="M-4 -4l8 8M4 -4l-8 8" className="lt-glifo" />}
                {p.estado === 'PendingApproval' && <path d="M-4 -6h8l-8 12h8z" className="lt-glifo" />}
                {p.estado === 'InReview' && <path d="M-5 0h.01M0 0h.01M5 0h.01" className="lt-glifo grosso" />}
                {p.estado === 'ClosedNoPay' && <path d="M-5 0h10" className="lt-glifo" />}
                {p.estado === 'Reopened' && <path d="M4 -3a5 5 0 1 0 1 4M4 -6v3h-3" className="lt-glifo" />}
                {p.estado === 'BelowThreshold' && <path d="M0 -6v10M-4 1l4 4 4-4" className="lt-glifo" />}
                {p.estado !== 'None' && <path d="M-9 -9l6 -3.5" className="lt-faceta" />}
              </svg>
              <span className="lt-rot num">{p.rotulo}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
