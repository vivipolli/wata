/* User preferences: theme, language and motion. Stored in localStorage behind try/catch (storage
 * can be blocked or full); the store still works in memory when it fails. */
import { create } from 'zustand';
import { movimentoReduzido } from './movimento';

export type Tema = 'claro' | 'escuro';
export type Idioma = 'pt' | 'en';
export type Movimento = 'sistema' | 'reduzido';

const CHAVE = { tema: 'wata.app.tema', idioma: 'wata.app.idioma', movimento: 'wata.app.movimento' } as const;

export function ler(k: string): string | null {
  // guard-allow: swallow-catch storage can be blocked by the browser; the store then works in memory (documented above)
  try { return window.localStorage.getItem(k); } catch { return null; }
}
export function gravar(k: string, v: string): boolean {
  // guard-allow: swallow-catch false tells the caller the preference was not stored; the screen shows it
  try { window.localStorage.setItem(k, v); return true; } catch { return false; }
}

function inicial() {
  const t = ler(CHAVE.tema);
  const tema: Tema = t === 'claro' || t === 'escuro' ? t
    : typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'escuro' : 'claro';
  const idioma: Idioma = ler(CHAVE.idioma) === 'en' ? 'en' : 'pt';
  const movimento: Movimento = ler(CHAVE.movimento) === 'reduzido' ? 'reduzido' : 'sistema';
  return { tema, idioma, movimento };
}

function aplicar(p: { tema: Tema; idioma: Idioma; movimento: Movimento }) {
  const d = document.documentElement;
  d.dataset.tema = p.tema;
  d.lang = p.idioma === 'en' ? 'en' : 'pt-BR';
  if (p.movimento === 'reduzido') d.dataset.movimento = 'reduzido'; else delete d.dataset.movimento;
}

interface Prefs {
  tema: Tema; idioma: Idioma; movimento: Movimento; gravou: boolean;
  setTema: (t: Tema) => void; setIdioma: (i: Idioma) => void; setMovimento: (m: Movimento) => void;
}

export const usePrefs = create<Prefs>((set, get) => {
  const p = inicial();
  if (typeof document !== 'undefined') aplicar(p);
  return {
    ...p, gravou: true,
    setTema: (tema) => {
      const troca = () => { aplicar({ ...get(), tema }); set({ tema, gravou: gravar(CHAVE.tema, tema) }); };
      // A manual theme switch blends both worlds (480 ms cross-fade of snapshots: opacity only).
      const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
      if (doc.startViewTransition && !movimentoReduzido()) doc.startViewTransition(troca); else troca();
    },
    setIdioma: (idioma) => { aplicar({ ...get(), idioma }); set({ idioma, gravou: gravar(CHAVE.idioma, idioma) }); },
    setMovimento: (movimento) => { aplicar({ ...get(), movimento }); set({ movimento, gravou: gravar(CHAVE.movimento, movimento) }); },
  };
});
