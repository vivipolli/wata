/* Delay injection for the test suite: finds tests that read the screen before the data they check has arrived.
   Every promise returned by a vi.fn settles later than it would; a test that waits for the right element still
   passes, one that waits for something else and then reads synchronously fails every time instead of only under load.
   Inactive unless instalarAtraso() is called; used as a setup file it reads ATRASO_MS, ATRASO_MODO and ATRASO_SEMENTE.
   Modes: 'fixo' delays everything by ms; 'sitio' delays or not each (creation line of the mock, first string
   argument) by a seeded hash, so different seeds split responses that a uniform delay keeps in order. */
import { vi } from 'vitest';

export type ModoAtraso = 'fixo' | 'sitio';
type F = (...a: unknown[]) => unknown;
type Mock = { mockImplementation: (f: F) => Mock; mockImplementationOnce: (f: F) => Mock };
type Fabrica = (impl?: F) => Mock;

const hash = (t: string) => { let h = 2166136261; for (const c of t) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; };
// The line of the test file that created the mock (column dropped), so every mock of one site shares a fate.
const sitioAtual = () => ((new Error().stack ?? '').split('\n').slice(1)
  .find(l => !l.includes('/v2/test/atraso.ts') && !l.includes('node_modules')) ?? '?').replace(/:\d+\)?$/, '');

export function instalarAtraso({ ms, modo = 'fixo', semente = 1 }: { ms: number; modo?: ModoAtraso; semente?: number }) {
  // Always wrap the untouched vi.fn, so a second install (a test of this helper while the suite runs delayed)
  // replaces the first instead of stacking on it.
  const antes = vi.fn;
  const g = globalThis as { __viFnSemAtraso?: Fabrica };
  const original = (g.__viFnSemAtraso ??= vi.fn.bind(vi) as unknown as Fabrica);
  const atrasoDe = (sitio: string, args: unknown[]) => {
    if (modo === 'fixo') return ms;
    const chave = `${sitio}|${typeof args[0] === 'string' ? args[0] : ''}:${semente}`;
    return (hash(chave) >> 3) % 2 ? ms : 0;
  };
  const embrulha = (f: F | undefined, sitio: string): F | undefined => f && function (this: unknown, ...args: unknown[]) {
    const r = f.apply(this, args) as { then?: unknown } | undefined;
    const espera = atrasoDe(sitio, args);
    if (!r || typeof r.then !== 'function' || espera === 0) return r;
    const pausa = () => new Promise(res => setTimeout(res, espera));
    return (r as Promise<unknown>).then(v => pausa().then(() => v), e => pausa().then(() => { throw e; }));
  };
  // mockResolvedValue, mockRejectedValue and mockReturnValue all go through mockImplementation(Once).
  (vi as unknown as { fn: Fabrica }).fn = (impl?: F) => {
    const sitio = sitioAtual();
    const m = original(embrulha(impl, sitio));
    const mi = m.mockImplementation, mo = m.mockImplementationOnce;
    m.mockImplementation = (f: F) => mi.call(m, embrulha(f, sitio)!);
    m.mockImplementationOnce = (f: F) => mo.call(m, embrulha(f, sitio)!);
    return m;
  };
  return () => { vi.fn = antes; };
}

const ms = Number(process.env.ATRASO_MS ?? 0);
if (ms > 0) instalarAtraso({ ms, modo: (process.env.ATRASO_MODO as ModoAtraso) ?? 'fixo', semente: Number(process.env.ATRASO_SEMENTE ?? 1) });
