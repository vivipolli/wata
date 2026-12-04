/* Tabs and segmented controls. Personality: meniscus. The indicator does not slide; it stretches
 * toward the new tab like a liquid surface reaching across, then lets go of the old one (FLIP with
 * translateX + scaleX, transform only). Arrow keys move and select (automatic activation). */
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { animar, CURVA } from './movimento';

export interface Aba<V extends string> { valor: V; rotulo: ReactNode; desabilitada?: boolean }
interface Props<V extends string> {
  abas: Aba<V>[]; valor: V; aoMudar: (v: V) => void; rotulo: string;
  modo?: 'abas' | 'radio'; prefixo?: string; tamanho?: 'p' | 'm'; className?: string;
}
export const idAba = (p: string, v: string) => `${p}-aba-${v}`;
export const idPainel = (p: string, v: string) => `${p}-painel-${v}`;

export function Abas<V extends string>({ abas, valor, aoMudar, rotulo, modo = 'abas', prefixo = 'ab', tamanho = 'm', className }: Props<V>) {
  const trilho = useRef<HTMLDivElement>(null); const ind = useRef<HTMLSpanElement>(null);
  const antes = useRef<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const t = trilho.current, el = t?.querySelector<HTMLElement>(`[data-v="${CSS.escape(valor)}"]`), i = ind.current;
    if (!t || !el || !i) return;
    const x = el.offsetLeft, w = el.offsetWidth;
    i.style.width = `${w}px`; i.style.transform = `translateX(${x}px)`;
    const a = antes.current;
    if (a && a.w > 0 && (a.x !== x || a.w !== w)) {
      const l = Math.min(a.x, x), r = Math.max(a.x + a.w, x + w);
      animar(i, [
        { transform: `translateX(${a.x}px) scaleX(${a.w / w})` },
        { transform: `translateX(${l}px) scaleX(${(r - l) / w})`, offset: 0.42 },
        { transform: `translateX(${x}px) scaleX(1)` },
      ], { duration: 380, easing: CURVA.corrente });
    }
    antes.current = { x, w };
  }, [valor, abas.length]);
  const papel = modo === 'abas' ? 'tab' : 'radio';
  const mover = (i: number, d: number) => {
    const n = abas.length; let j = i;
    for (let k = 0; k < n; k++) { j = (j + d + n) % n; if (!abas[j].desabilitada) break; }
    aoMudar(abas[j].valor);
    requestAnimationFrame(() => trilho.current?.querySelector<HTMLElement>(`[data-v="${CSS.escape(abas[j].valor)}"]`)?.focus());
  };
  return (
    <div ref={trilho} className={`abas ${modo} t-${tamanho} ${className ?? ''}`} role={modo === 'abas' ? 'tablist' : 'radiogroup'} aria-label={rotulo}>
      <span ref={ind} className="abas-menisco" aria-hidden="true" />
      {abas.map((a, i) => {
        const sel = a.valor === valor;
        return (
          <button key={a.valor} type="button" role={papel} data-v={a.valor} disabled={a.desabilitada}
            id={modo === 'abas' ? idAba(prefixo, a.valor) : undefined}
            aria-controls={modo === 'abas' ? idPainel(prefixo, a.valor) : undefined}
            aria-selected={modo === 'abas' ? sel : undefined} aria-checked={modo === 'radio' ? sel : undefined}
            tabIndex={sel ? 0 : -1} onClick={() => aoMudar(a.valor)}
            onKeyDown={e => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); mover(i, 1); }
              else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); mover(i, -1); }
              else if (e.key === 'Home') { e.preventDefault(); mover(-1, 1); }
              else if (e.key === 'End') { e.preventDefault(); mover(abas.length, -1); }
            }}>{a.rotulo}</button>
        );
      })}
    </div>
  );
}
