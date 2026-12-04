/* Select (listbox). Personality: a drop forming. The list hangs from the trigger and grows like a
 * drop before it falls (stretched, then settled); options condense in order. The chosen option is
 * marked by a filled drop. Keyboard: arrows, Home/End, Enter/Space, Esc, first-letter search. */
import { useEffect, useId, useRef, useState } from 'react';
import { pingar, condensar } from './movimento';
import { Icone } from './Icone';

export interface Opcao<V extends string> { valor: V; rotulo: string; descricao?: string }
interface Props<V extends string> {
  rotulo: string; valor: V; opcoes: Opcao<V>[]; aoMudar: (v: V) => void;
  desabilitado?: boolean; erro?: string | null; compacto?: boolean; rotuloOculto?: boolean; className?: string;
}

export function Seletor<V extends string>({ rotulo, valor, opcoes, aoMudar, desabilitado, erro, compacto, rotuloOculto, className }: Props<V>) {
  const id = useId(); const [aberto, setAberto] = useState(false);
  const [ativo, setAtivo] = useState(() => Math.max(0, opcoes.findIndex(o => o.valor === valor)));
  const gatilho = useRef<HTMLButtonElement>(null); const lista = useRef<HTMLUListElement>(null);
  const atual = opcoes.find(o => o.valor === valor);

  useEffect(() => {
    if (!aberto) return;
    const el = lista.current; pingar(el);
    el?.querySelectorAll('li').forEach((li, i) => condensar(li, 60 + i * 35, 360));
    el?.focus();
    const fora = (e: PointerEvent) => { if (!el?.parentElement?.contains(e.target as Node)) setAberto(false); };
    document.addEventListener('pointerdown', fora);
    return () => document.removeEventListener('pointerdown', fora);
  }, [aberto]);

  const escolher = (i: number) => { aoMudar(opcoes[i].valor); setAberto(false); gatilho.current?.focus(); };
  const abrir = () => { setAtivo(Math.max(0, opcoes.findIndex(o => o.valor === valor))); setAberto(true); };

  return (
    <div className={`seletor ${compacto ? 'compacto' : ''} ${erro ? 'com-erro' : ''} ${className ?? ''}`}>
      <span id={`${id}-r`} className={rotuloOculto ? 'sr' : 'seletor-rot'}>{rotulo}</span>
      <button ref={gatilho} type="button" className="seletor-gatilho" disabled={desabilitado}
        aria-haspopup="listbox" aria-expanded={aberto} aria-labelledby={`${id}-r ${id}-v`}
        aria-invalid={erro ? true : undefined}
        onClick={() => (aberto ? setAberto(false) : abrir())}
        onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); abrir(); } }}>
        <span id={`${id}-v`}>{atual?.rotulo ?? ''}</span>
        <svg className="seletor-gota" viewBox="0 0 12 14" width="12" height="14" aria-hidden="true"><path d="M6 1.5C4.6 3.6 2.5 5.6 2.5 8.2a3.5 3.5 0 0 0 7 0C9.5 5.6 7.4 3.6 6 1.5z" /></svg>
      </button>
      {erro && <p className="campo-erro"><Icone id="alerta" tamanho={16} animarEm="montar" /><span>{erro}</span></p>}
      {aberto && (
        <ul ref={lista} className="seletor-lista" role="listbox" tabIndex={-1} aria-labelledby={`${id}-r`}
          aria-activedescendant={`${id}-o${ativo}`}
          onKeyDown={e => {
            const n = opcoes.length;
            if (e.key === 'ArrowDown') { e.preventDefault(); setAtivo(i => (i + 1) % n); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setAtivo(i => (i - 1 + n) % n); }
            else if (e.key === 'Home') { e.preventDefault(); setAtivo(0); }
            else if (e.key === 'End') { e.preventDefault(); setAtivo(n - 1); }
            else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); escolher(ativo); }
            else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); setAberto(false); gatilho.current?.focus(); }
            else if (e.key.length === 1) {
              const k = opcoes.findIndex((o, j) => j > ativo && o.rotulo.toLowerCase().startsWith(e.key.toLowerCase()));
              const k2 = k >= 0 ? k : opcoes.findIndex(o => o.rotulo.toLowerCase().startsWith(e.key.toLowerCase()));
              if (k2 >= 0) setAtivo(k2);
            }
          }}>
          {opcoes.map((o, i) => (
            <li key={o.valor} id={`${id}-o${i}`} role="option" aria-selected={o.valor === valor}
              className={i === ativo ? 'ativo' : undefined}
              onPointerEnter={() => setAtivo(i)} onClick={() => escolher(i)}>
              <svg viewBox="0 0 12 14" width="12" height="14" aria-hidden="true" className="op-gota"><path d="M6 1.5C4.6 3.6 2.5 5.6 2.5 8.2a3.5 3.5 0 0 0 7 0C9.5 5.6 7.4 3.6 6 1.5z" /></svg>
              <span className="op-txt"><span>{o.rotulo}</span>{o.descricao && <small>{o.descricao}</small>}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
