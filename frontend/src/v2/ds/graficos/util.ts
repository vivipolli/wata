/* Shared chart helpers: measured width (charts render at real pixel size so text never shrinks on
 * a phone), nice ticks, a monotone curve that never overshoots below zero, and the drop path. */
import { useEffect, useRef, useState } from 'react';

export function useLargura<T extends HTMLElement>(inicial = 640) {
  const ref = useRef<T>(null); const [w, setW] = useState(inicial);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => { const v = Math.round(e.contentRect.width); if (v > 0) setW(v); });
    ro.observe(el); return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export function passoBonito(max: number, n = 4) {
  const bruto = max / n, mag = Math.pow(10, Math.floor(Math.log10(bruto))), r = bruto / mag;
  const p = (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * mag;
  return { passo: p, topo: Math.ceil(max / p) * p };
}

/* Fritsch–Carlson monotone cubic: smooth like water, but no invented peaks or dips. */
export function curvaMonotona(p: [number, number][]): string {
  const n = p.length; if (n === 0) return ''; if (n === 1) return `M${p[0][0]} ${p[0][1]}`;
  const dx: number[] = [], m: number[] = [], t: number[] = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = p[i + 1][0] - p[i][0]; m[i] = dx[i] === 0 ? 0 : (p[i + 1][1] - p[i][1]) / dx[i]; }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  let d = `M${p[0][0].toFixed(1)} ${p[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${(p[i][0] + h).toFixed(1)} ${(p[i][1] + t[i] * h).toFixed(1)} ${(p[i + 1][0] - h).toFixed(1)} ${(p[i + 1][1] - t[i + 1] * h).toFixed(1)} ${p[i + 1][0].toFixed(1)} ${p[i + 1][1].toFixed(1)}`;
  }
  return d;
}

/* The brand drop, tip up, standing on (cx, base). */
export const gotaPath = (cx: number, base: number, r: number) => {
  const top = base - r * 2.75;
  return `M${cx} ${top}C${cx - r * .55} ${top + r * .85} ${cx - r} ${top + r * 1.45} ${cx - r} ${top + r * 1.95}a${r} ${r} 0 0 0 ${2 * r} 0C${cx + r} ${top + r * 1.45} ${cx + r * .55} ${top + r * .85} ${cx} ${top}z`;
};

export const fmtData = (t: number, idioma: 'pt' | 'en', estilo: 'curta' | 'mes' = 'curta') =>
  new Intl.DateTimeFormat(idioma === 'en' ? 'en-GB' : 'pt-BR', estilo === 'mes'
    ? { month: 'short', year: 'numeric', timeZone: 'America/Sao_Paulo' }
    : { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Sao_Paulo' }).format(new Date(t));
