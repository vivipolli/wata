/* Network lock of the demo page. The demo runs the real screens on illustrative data, so it must never reach
 * the backend, the Hedera JSON-RPC relay, the Mirror Node or any other host. The data comes from an in-memory
 * adapter (adaptador.ts) and the wallet from an in-memory provider (carteira.ts); this lock is the second
 * barrier: every browser network primitive the page could use is replaced before the first screen renders.
 * Only same-origin static files under /assets/ may be fetched (fonts and images the build emits). Each
 * refused attempt is recorded and reported in the console, so a test or the audit sees it. */
import { BASE } from '../../config/ambiente';

export interface TentativaBloqueada { via: string; destino: string }

const tentativas: TentativaBloqueada[] = [];
let instalada = false;

/** Marker the build check looks for in the demo chunk (scripts/check-demo.mjs): the lock is in the shipped code. */
export const MARCA_REDE = 'wata-demo:rede-bloqueada';

export const tentativasBloqueadas = (): readonly TentativaBloqueada[] => tentativas;
export const redeBloqueada = () => instalada;

function registrar(via: string, destino: unknown): Error {
  const t = { via, destino: String(destino) };
  tentativas.push(t);
  console.error(`[${MARCA_REDE}] ${via} refused in the demo: ${t.destino}`);
  return new Error(`Demo mode: network access refused (${via})`);
}

// Same-origin build assets only (under the build's base path); anything else (an /api path, another host, a data upload) is refused
function assetLocal(destino: string): boolean {
  try {
    const u = new URL(destino, window.location.href);
    return u.origin === window.location.origin && u.pathname.startsWith(`${BASE}assets/`);
    // guard-allow: swallow-catch an unparsable destination is simply not an asset: the caller refuses and records it
  } catch {
    return false;
  }
}

function urlDe(entrada: unknown): string {
  if (typeof entrada === 'string') return entrada;
  if (entrada instanceof URL) return entrada.href;
  const u = (entrada as { url?: unknown })?.url;
  return typeof u === 'string' ? u : String(entrada);
}

/** Replaces fetch, XMLHttpRequest, WebSocket, EventSource and sendBeacon for the rest of the page. Idempotent. */
export function bloquearRede(): void {
  if (instalada) return;
  instalada = true;
  const w = window as unknown as Record<string, unknown>;
  const original = typeof w.fetch === 'function' ? (w.fetch as typeof fetch).bind(window) : null;
  // guard-allow: demo-network this is the lock itself: the only fetch left lets same-origin build assets through
  w.fetch = (entrada: unknown, init?: RequestInit) => {
    const destino = urlDe(entrada);
    if (original && assetLocal(destino) && (init?.method ?? 'GET').toUpperCase() === 'GET') return original(entrada as RequestInfo, init);
    return Promise.reject(registrar('fetch', destino));
  };
  // guard-allow: demo-network replacing the constructors so nothing on the page can open a request or a socket
  for (const nome of ['XMLHttpRequest', 'WebSocket', 'EventSource']) {
    w[nome] = class Bloqueado { constructor(destino?: unknown) { throw registrar(nome, destino ?? '(sem destino)'); } };
  }
  // guard-allow: demo-network a beacon is a network send too: refused and recorded
  if ('sendBeacon' in window.navigator) Object.defineProperty(window.navigator, 'sendBeacon', { configurable: true, value: (destino: unknown) => { registrar('sendBeacon', destino); return false; } });
}

// Theme, language and motion are the person's preferences, shared on purpose with the real app (ds/prefs.ts)
const PREFERENCIA = /^wata\.app\./;
let armazenamentoIsolado = false;
const gravacoesRecusadas: string[] = [];
export const gravacoesBloqueadas = (): readonly string[] => gravacoesRecusadas;

/** Nothing the demo does may survive it in the browser: only the display preferences can be stored. */
export function isolarArmazenamento(): void {
  if (armazenamentoIsolado) return;
  armazenamentoIsolado = true;
  for (const area of ['localStorage', 'sessionStorage'] as const) {
    let s: Storage;
    // guard-allow: swallow-catch a browser that blocks storage has nothing to isolate; the page works in memory
    try { s = window[area]; } catch { continue; }
    const gravar = s.setItem.bind(s);
    Object.defineProperty(s, 'setItem', { configurable: true, value: (chave: string, valor: string) => {
      if (area === 'localStorage' && PREFERENCIA.test(chave)) return gravar(chave, valor);
      gravacoesRecusadas.push(`${area}:${chave}`);
      console.error(`[${MARCA_REDE}] the demo does not store ${area}:${chave}`);
      throw new Error('Demo mode: nothing is stored in the browser');
    } });
  }
}
