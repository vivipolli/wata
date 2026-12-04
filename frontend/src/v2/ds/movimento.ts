/* W.A.T.A. motion core. Web Animations API only; animates transform, opacity and filter.
 * Every helper returns null under reduced motion (OS setting or data-movimento="reduzido"),
 * so callers never need their own check. A tiny meter records how much main-thread time the
 * helpers spend creating animations, read by the verification script. */
export const CURVA = {
  corrente: 'cubic-bezier(0.22, 0.7, 0.12, 1)',
  mare: 'cubic-bezier(0.65, 0, 0.35, 1)',
  gota: 'cubic-bezier(0.32, 0, 0.67, 0)',
  peso: 'cubic-bezier(0.34, 1.32, 0.64, 1)',
  degrau: 'steps(6, end)',
} as const;

export function movimentoReduzido(): boolean {
  if (typeof document === 'undefined') return true;
  if (document.documentElement.dataset.movimento === 'reduzido') return true;
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const medidor = { chamadas: 0, msCriacao: 0 };
if (typeof window !== 'undefined') (window as unknown as { __wataMovimento: typeof medidor }).__wataMovimento = medidor;

export function animar(el: Element | null | undefined, kf: Keyframe[], o: KeyframeAnimationOptions): Animation | null {
  if (!el || movimentoReduzido() || typeof (el as HTMLElement).animate !== 'function') return null;
  const t0 = performance.now();
  const a = (el as HTMLElement).animate(kf, { fill: 'none', ...o });
  medidor.chamadas++; medidor.msCriacao += performance.now() - t0;
  return a;
}

/* Condensation: an element gathers out of mist (blur to sharp). Used for entries; never a slide. */
export const condensar = (el: Element | null, atraso = 0, dur = 520) =>
  animar(el, [
    { opacity: 0, filter: 'blur(8px)', transform: 'scale(.985)' },
    { opacity: 1, filter: 'blur(0px)', transform: 'scale(1)' },
  ], { duration: dur, delay: atraso, easing: CURVA.corrente, fill: 'backwards' });

/* Evaporation: exit. Short, accelerating (gota curve). */
export const evaporar = (el: Element | null, dur = 220) =>
  animar(el, [
    { opacity: 1, filter: 'blur(0px)', transform: 'scale(1)' },
    { opacity: 0, filter: 'blur(6px)', transform: 'scale(.99)' },
  ], { duration: dur, easing: CURVA.gota, fill: 'forwards' });

/* Decanting: rows settle from the top, slightly compressed, like strata in a sample jar. */
export const decantar = (els: Element[], passo = 45) =>
  els.map((el, i) => animar(el, [
    { opacity: 0, filter: 'blur(5px)', transform: 'scaleY(.94)' },
    { opacity: 1, filter: 'blur(0px)', transform: 'scaleY(1.01)', offset: 0.7 },
    { opacity: 1, filter: 'blur(0px)', transform: 'scaleY(1)' },
  ], { duration: 560, delay: i * passo, easing: CURVA.corrente, fill: 'backwards' }));

/* Crystallisation: a reached state snaps from a soft, turned shape into a sharp facet. */
export const cristalizar = (el: Element | null, atraso = 0) =>
  animar(el, [
    { opacity: 0.2, filter: 'blur(3px) brightness(1.5)', transform: 'scale(.7) rotate(-24deg)' },
    { opacity: 1, filter: 'blur(0px) brightness(1.15)', transform: 'scale(1.05) rotate(0deg)', offset: 0.7 },
    { opacity: 1, filter: 'blur(0px) brightness(1)', transform: 'scale(1) rotate(0deg)' },
  ], { duration: 700, delay: atraso, easing: CURVA.corrente, fill: 'backwards' });

/* A drop forming at an anchor: tooltips and popovers grow from where they hang. */
export const pingar = (el: Element | null) =>
  animar(el, [
    { opacity: 0, transform: 'scale(.55, .35)' },
    { opacity: 1, transform: 'scale(.97, 1.06)', offset: 0.6 },
    { opacity: 1, transform: 'scale(1, 1)' },
  ], { duration: 300, easing: CURVA.corrente });

/* A drop settling on glass: toasts. */
export const gotaAssenta = (el: Element | null) =>
  animar(el, [
    { opacity: 0, filter: 'blur(4px)', transform: 'scale(.9, .8)' },
    { opacity: 1, filter: 'blur(0px)', transform: 'scale(1.02, .98)', offset: 0.62 },
    { opacity: 1, filter: 'blur(0px)', transform: 'scale(1, 1)' },
  ], { duration: 480, easing: CURVA.corrente });

/* Surface tension: a pressed control dips like a water surface touched by a fingertip. */
export const tensaoSuperficial = (el: Element | null) =>
  animar(el, [
    { transform: 'scale(1, 1)' }, { transform: 'scale(1.01, .955)', offset: 0.3 },
    { transform: 'scale(.995, 1.01)', offset: 0.65 }, { transform: 'scale(1, 1)' },
  ], { duration: 420, easing: CURVA.corrente });

/* Contained tremor (alert icon language): a 2-degree rotation twice, never a horizontal shake. */
export const tremor = (el: Element | null) =>
  animar(el, [
    { transform: 'rotate(0deg)' }, { transform: 'rotate(1.2deg)' }, { transform: 'rotate(-1.2deg)' },
    { transform: 'rotate(.6deg)' }, { transform: 'rotate(0deg)' },
  ], { duration: 420, easing: CURVA.mare });
