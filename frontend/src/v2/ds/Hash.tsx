/* Audit hash / transaction ID. Mono, middle-truncated with the full value for assistive tech and
 * a copy action whose icon "ciphers" (its own motion) on success. Copy failures are reported. */
import { useRef, useState } from 'react';
import { Icone, type IconeRef } from './Icone';
import { useT } from './i18n';

export const encurtar = (s: string, a = 8, b = 6) => (s.length <= a + b + 1 ? s : `${s.slice(0, a)}…${s.slice(-b)}`);
export function Hash({ valor, rotulo, curto = true, copiar = true }: { valor: string; rotulo: string; curto?: boolean; copiar?: boolean }) {
  const t = useT(); const [estado, setEstado] = useState<'ok' | 'falha' | null>(null); const ic = useRef<IconeRef>(null);
  const copiarAgora = async () => {
    try { await navigator.clipboard.writeText(valor); setEstado('ok'); ic.current?.animar(); }
    catch { setEstado('falha'); }
    window.setTimeout(() => setEstado(null), 2200);
  };
  return (
    <span className="hash">
      <span className="mono hash-v" title={valor}><span aria-hidden="true">{curto ? encurtar(valor) : valor}</span><span className="sr">{rotulo}: {valor}</span></span>
      {copiar && (
        <button type="button" className="hash-copiar" onClick={copiarAgora} aria-label={`${t('comum.copiarHash')}: ${rotulo}`}>
          <Icone ref={ic} id="hash" tamanho={16} animarEm="nunca" />
        </button>
      )}
      <span className="hash-estado" role="status">{estado === 'ok' ? t('comum.copiado') : estado === 'falha' ? t('comum.copiaFalhou') : ''}</span>
    </span>
  );
}
