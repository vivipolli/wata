/* Modal dialog. Personality: condensation. The page behind mists over (opacity), the dialog
 * gathers out of the mist inside a glass bezel; closing evaporates it. Focus is trapped and
 * returned to the opener; Esc closes. Body is solid for legibility; the bezel is glass. */
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { condensar, evaporar, animar, CURVA } from './movimento';

interface Props { aberto: boolean; aoFechar: () => void; titulo: string; children: ReactNode; acoes?: ReactNode; largura?: number }
export function Modal({ aberto, aoFechar, titulo, children, acoes, largura = 480 }: Props) {
  const id = useId(); const caixa = useRef<HTMLDivElement>(null); const fundo = useRef<HTMLDivElement>(null);
  const origem = useRef<HTMLElement | null>(null); const fechando = useRef(false);
  const fechar = () => {
    if (fechando.current) return; fechando.current = true;
    const a = evaporar(caixa.current, 200); animar(fundo.current, [{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: CURVA.gota, fill: 'forwards' });
    const fim = () => { fechando.current = false; aoFechar(); origem.current?.focus(); };
    if (a) a.finished.then(fim, fim); else fim();
  };
  useEffect(() => {
    if (!aberto) return;
    origem.current = document.activeElement as HTMLElement;
    animar(fundo.current, [{ opacity: 0 }, { opacity: 1 }], { duration: 280, easing: CURVA.corrente });
    condensar(caixa.current, 40, 420);
    const foco = () => caixa.current?.querySelector<HTMLElement>('[data-foco-inicial]') ?? caixa.current?.querySelector<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    foco()?.focus();
    const tecla = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); fechar(); }
      if (e.key === 'Tab' && caixa.current) {
        const f = [...caixa.current.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
        if (!f.length) return;
        const p = f[0], u = f[f.length - 1];
        if (e.shiftKey && document.activeElement === p) { e.preventDefault(); u.focus(); }
        else if (!e.shiftKey && document.activeElement === u) { e.preventDefault(); p.focus(); }
      }
    };
    document.addEventListener('keydown', tecla);
    return () => document.removeEventListener('keydown', tecla);
  }, [aberto]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!aberto) return null;
  return createPortal(
    <div className="modal-camada">
      <div ref={fundo} className="modal-nevoa" onClick={fechar} aria-hidden="true" />
      <div ref={caixa} className="modal-moldura vidro" role="dialog" aria-modal="true" aria-labelledby={`${id}-t`} style={{ width: `min(${largura}px, calc(100vw - 24px))` }}>
        <div className="modal-corpo">
          <h2 id={`${id}-t`} className="modal-tit">{titulo}</h2>
          <div className="modal-txt">{children}</div>
          {acoes && <div className="modal-acoes">{acoes}</div>}
        </div>
      </div>
    </div>, document.querySelector(".wata-v2") ?? document.body);
}
