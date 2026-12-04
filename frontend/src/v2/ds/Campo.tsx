/* Text field. Personality: water line. On focus the underline fills outward from the point where
 * the field was touched (or from the start with the keyboard); an error tints it clay and the
 * message condenses beside the alert icon, which trembles once. */
import { useId, useRef, useEffect, type InputHTMLAttributes, type ReactNode } from 'react';
import { condensar } from './movimento';
import { Icone, type IconeRef } from './Icone';

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  rotulo: string; ajuda?: ReactNode; erro?: string | null; mono?: boolean; sufixo?: ReactNode;
}
export function Campo({ rotulo, ajuda, erro, mono, sufixo, className, id, onPointerDown, ...rest }: Props) {
  const auto = useId(); const fid = id ?? auto; const ajudaId = `${fid}-a`;
  const caixa = useRef<HTMLDivElement>(null); const msg = useRef<HTMLParagraphElement>(null); const alerta = useRef<IconeRef>(null);
  useEffect(() => { if (erro) { condensar(msg.current, 0, 360); alerta.current?.animar(); } }, [erro]);
  return (
    <div className={`campo ${erro ? 'com-erro' : ''} ${className ?? ''}`}>
      <label htmlFor={fid}>{rotulo}</label>
      <div className="campo-caixa" ref={caixa}>
        <input id={fid} {...rest} className={mono ? 'mono' : undefined}
          aria-invalid={erro ? true : undefined} aria-describedby={ajuda || erro ? ajudaId : undefined}
          onPointerDown={e => {
            const r = e.currentTarget.getBoundingClientRect();
            caixa.current?.style.setProperty('--origem', `${Math.round(((e.clientX - r.left) / r.width) * 100)}%`);
            onPointerDown?.(e);
          }}
          onKeyUp={e => { if (e.key === 'Tab') caixa.current?.style.setProperty('--origem', '0%'); }} />
        {sufixo && <span className="campo-sufixo">{sufixo}</span>}
        <span className="campo-agua" aria-hidden="true" />
      </div>
      {(erro || ajuda) && (
        <p id={ajudaId} ref={msg} className={erro ? 'campo-erro' : 'campo-ajuda'}>
          {erro && <Icone ref={alerta} id="alerta" tamanho={16} animarEm="nunca" />}
          <span>{erro || ajuda}</span>
        </p>
      )}
    </div>
  );
}
