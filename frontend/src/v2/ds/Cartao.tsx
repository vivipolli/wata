/* Card. Solid by default (dense content); glass where what lies behind should stay felt.
 * Personality: condensation on arrival, and on glass a specular light that drifts against the
 * pointer like light refracting through a thick pane (parallax, transform only). */
import { useEffect, useRef, type HTMLAttributes, type ReactNode } from 'react';
import { condensar, movimentoReduzido } from './movimento';

interface Props extends HTMLAttributes<HTMLElement> {
  vidro?: boolean; forte?: boolean; elevado?: boolean; como?: 'section' | 'article' | 'div' | 'aside';
  titulo?: ReactNode; acao?: ReactNode; atraso?: number; children?: ReactNode; semEntrada?: boolean;
}
export function useReflexo<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    let raf = 0;
    const mover = (e: PointerEvent) => {
      if (movimentoReduzido()) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        const nx = (e.clientX - r.left) / r.width - .5, ny = (e.clientY - r.top) / r.height - .5;
        el.style.setProperty('--rx', `${(-nx * 26).toFixed(1)}px`); el.style.setProperty('--ry', `${(-ny * 18).toFixed(1)}px`);
      });
    };
    const sair = () => { el.style.setProperty('--rx', '0px'); el.style.setProperty('--ry', '0px'); };
    el.addEventListener('pointermove', mover); el.addEventListener('pointerleave', sair);
    return () => { cancelAnimationFrame(raf); el.removeEventListener('pointermove', mover); el.removeEventListener('pointerleave', sair); };
  }, []);
  return ref;
}
export function Cartao({ vidro, forte, elevado, como = 'section', titulo, acao, atraso = 0, children, className, semEntrada, ...rest }: Props) {
  const ref = useReflexo<HTMLElement>();
  useEffect(() => { if (!semEntrada) condensar(ref.current, atraso); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const Tag = como;
  return (
    <Tag ref={ref as never} {...rest} className={`cartao ${vidro ? 'vidro' : 'solido'} ${forte ? 'forte' : ''} ${elevado ? 'elevado' : ''} ${className ?? ''}`}>
      {vidro && <span className="reflexo" aria-hidden="true" />}
      {(titulo || acao) && <header className="cartao-cab">{titulo && <h2 className="cartao-tit">{titulo}</h2>}{acao}</header>}
      {children}
    </Tag>
  );
}
