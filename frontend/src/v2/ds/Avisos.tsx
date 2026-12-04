/* Toasts. Personality: a drop settling on glass, then evaporating. The remaining time shows as a
 * thin water line that evaporates (scaleX), paused while the pointer or focus is on the toast. */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { gotaAssenta, evaporar, animar } from './movimento';
import { Icone, type IconeId, type IconeRef } from './Icone';
import { useT } from './i18n';

type Tipo = 'sucesso' | 'erro' | 'info';
interface Aviso { id: number; tipo: Tipo; titulo: string; texto?: string; icone?: IconeId }
const Ctx = createContext<(a: Omit<Aviso, 'id'>) => void>(() => {});
export const useAviso = () => useContext(Ctx);

const ICONE: Record<Tipo, IconeId> = { sucesso: 'aprovado', erro: 'alerta', info: 'notificacao' };

function Item({ a, sair }: { a: Aviso; sair: (id: number) => void }) {
  const t = useT(); const el = useRef<HTMLDivElement>(null); const linha = useRef<HTMLSpanElement>(null); const ic = useRef<IconeRef>(null);
  const tempo = useRef<Animation | null>(null); const timer = useRef<number>(0); const resta = useRef(6000); const inicio = useRef(0);
  const fechar = useCallback(() => { const x = evaporar(el.current); const f = () => sair(a.id); if (x) x.finished.then(f, f); else f(); }, [a.id, sair]);
  const correr = () => { inicio.current = performance.now(); timer.current = window.setTimeout(fechar, resta.current); tempo.current?.play(); };
  const pausar = () => { clearTimeout(timer.current); resta.current -= performance.now() - inicio.current; tempo.current?.pause(); };
  useEffect(() => {
    gotaAssenta(el.current); ic.current?.animar();
    tempo.current = animar(linha.current, [{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: 6000, easing: 'linear', fill: 'forwards' });
    correr();
    return () => clearTimeout(timer.current);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={el} className={`aviso vidro forte av-${a.tipo}`} role={a.tipo === 'erro' ? 'alert' : 'status'}
      onPointerEnter={pausar} onPointerLeave={correr} onFocus={pausar} onBlur={correr}>
      <Icone ref={ic} id={a.icone ?? ICONE[a.tipo]} tamanho={24} animarEm="nunca" />
      <div className="aviso-txt"><strong>{a.titulo}</strong>{a.texto && <span>{a.texto}</span>}</div>
      <button type="button" className="aviso-x" onClick={fechar} aria-label={t('comum.fechar')}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
      </button>
      <span ref={linha} className="aviso-tempo" aria-hidden="true" />
    </div>
  );
}

export function ProvedorAvisos({ children }: { children: ReactNode }) {
  const [lista, setLista] = useState<Aviso[]>([]); const n = useRef(0);
  const mostrar = useCallback((a: Omit<Aviso, 'id'>) => setLista(l => [...l.slice(-2), { ...a, id: ++n.current }]), []);
  const sair = useCallback((id: number) => setLista(l => l.filter(x => x.id !== id)), []);
  return (
    <Ctx.Provider value={mostrar}>
      {children}
      <div className="avisos" aria-live="polite">{lista.map(a => <Item key={a.id} a={a} sair={sair} />)}</div>
    </Ctx.Provider>
  );
}
