/* Button. Personality: surface tension. Hover raises an inner water level (transform), a press
 * dips the surface where the finger lands and rings out from that point; busy fills the vessel. */
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { animar, tensaoSuperficial, CURVA } from './movimento';
import { Icone, type IconeId } from './Icone';

export type VarianteBotao = 'primario' | 'secundario' | 'vidro' | 'perigo' | 'fantasma';
interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variante?: VarianteBotao; icone?: IconeId; ocupado?: boolean; tamanho?: 'p' | 'm'; children?: ReactNode;
}

function onda(btn: HTMLButtonElement, x: number, y: number) {
  const r = btn.getBoundingClientRect();
  const s = document.createElement('span'); s.className = 'b-onda';
  s.style.left = `${x - r.left}px`; s.style.top = `${y - r.top}px`;
  btn.appendChild(s);
  const k = Math.max(r.width, r.height) / 5;
  const a = animar(s, [{ transform: 'scale(1)', opacity: .32 }, { transform: `scale(${k})`, opacity: 0 }], { duration: 560, easing: CURVA.corrente });
  if (a) a.finished.then(() => s.remove(), () => s.remove()); else s.remove();
}

export const Botao = forwardRef<HTMLButtonElement, Props>(function Botao(
  { variante = 'primario', icone, ocupado = false, tamanho = 'm', className, children, onPointerDown, disabled, ...rest }, ref) {
  return (
    <button ref={ref} type="button" {...rest} disabled={disabled}
      aria-busy={ocupado || undefined}
      className={`botao b-${variante} b-${tamanho} ${className ?? ''}`}
      onPointerDown={e => {
        if (!disabled && !ocupado) { tensaoSuperficial(e.currentTarget.querySelector('.b-sup')); onda(e.currentTarget, e.clientX, e.clientY); }
        onPointerDown?.(e);
      }}>
      <span className="b-nivel" aria-hidden="true" />
      <span className="b-sup">
        {icone && <Icone id={icone} tamanho={20} animarEm="nunca" />}
        {children && <span className="b-txt">{children}</span>}
      </span>
      {ocupado && <span className="b-vaso" aria-hidden="true" />}
    </button>
  );
});
