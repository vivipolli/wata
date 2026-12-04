/* Tooltip. Personality: a drop forming where it hangs. Shows on hover (after 300 ms) and on
 * keyboard focus, hides on Esc. Supplementary only: never the sole carrier of information. */
import { cloneElement, useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { pingar } from './movimento';

export function Dica({ texto, children, lado = 'cima', fixa = false }: { texto: string; children: ReactElement<Record<string, unknown>>; lado?: 'cima' | 'baixo'; fixa?: boolean }) {
  const id = useId(); const [aberta, setAberta] = useState(fixa); const t = useRef(0); const bolha = useRef<HTMLSpanElement>(null);
  useEffect(() => { if (aberta) pingar(bolha.current); }, [aberta]);
  useEffect(() => {
    if (!aberta) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setAberta(false); };
    document.addEventListener('keydown', esc); return () => document.removeEventListener('keydown', esc);
  }, [aberta]);
  const abrir = (d: number) => { clearTimeout(t.current); t.current = window.setTimeout(() => setAberta(true), d); };
  const fechar = () => { clearTimeout(t.current); if (!fixa) setAberta(false); };
  return (
    <span className="dica-ancora" onPointerEnter={() => abrir(300)} onPointerLeave={fechar} onFocus={() => abrir(0)} onBlur={fechar}>
      {cloneElement(children, { 'aria-describedby': id })}
      <span ref={bolha} id={id} role="tooltip" className={`dica ${lado} ${aberta ? 'aberta' : ''}`}>{texto}</span>
    </span>
  );
}
