/* Address of the API a production build may be pointed at (VITE_API_BASE_URL). Bearer tokens travel with every
 * request, so an absolute address must be https. Plain http is accepted only on loopback (127.0.0.1, localhost,
 * [::1]): a staging proxy on the same machine, never a network hop. A path (/api) is the same origin as the page.
 * Checked when the build starts (vite.config.js), so a bad value never produces a bundle. */
const LOOPBACK_HTTP = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;

export function recusaDaApiBase(valor: string | undefined): string | null {
  const v = (valor ?? '').trim();
  if (v === '' || (v.startsWith('/') && !v.startsWith('//'))) return null;
  if (/^https:\/\/[^/]/i.test(v) || LOOPBACK_HTTP.test(v)) return null;
  return `VITE_API_BASE_URL must be a path (/api), an https address, or http on loopback only; got "${v}"`;
}
