/* Empty and error states, in the product's voice: say what happened and what to do next.
 * Personality: empty floats once like something just set on water; error trembles once. */
import { useEffect, useRef, type ReactNode } from 'react';
import { IconeVidro, type IconeVidroId } from './Icone';
import { animar, condensar, tremor, CURVA } from './movimento';
import { usePrefs } from './prefs';

// nivel: heading level of the title; 1 when the state is the whole page (it then carries the page title).
interface Props { tipo: 'vazio' | 'erro'; titulo: string; texto: ReactNode; icone?: IconeVidroId; acao?: ReactNode; detalhe?: ReactNode; nivel?: 1 | 2 }
export function EstadoVisual({ tipo, titulo, texto, icone, acao, detalhe, nivel = 2 }: Props) {
  const Titulo = nivel === 1 ? 'h1' : 'h2';
  const tema = usePrefs(s => s.tema); const ic = useRef<HTMLDivElement>(null); const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    condensar(el.current, 0, 600);
    if (tipo === 'vazio') animar(ic.current, [
      { transform: 'translateY(-10px)', opacity: 0 }, { transform: 'translateY(3px)', opacity: 1, offset: .55 },
      { transform: 'translateY(-1.5px)', offset: .8 }, { transform: 'translateY(0)' }], { duration: 1300, easing: CURVA.corrente });
    else tremor(ic.current);
  }, [tipo]);
  return (
    <div ref={el} className={`estado-visual ev-${tipo}`} role={tipo === 'erro' ? 'alert' : undefined}>
      <div ref={ic} className="ev-icone"><IconeVidro id={icone ?? (tipo === 'vazio' ? 'bacia' : 'alerta')} tema={tema} tamanho={96} /></div>
      <Titulo className="ev-tit">{titulo}</Titulo>
      <p className="ev-txt">{texto}</p>
      {acao && <div className="ev-acao">{acao}</div>}
      {detalhe}
    </div>
  );
}
