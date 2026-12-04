/* GitHub Pages has no server-side fallback for a single-page app: an address such as
 * /wata-demosite/app/demo/produtor/v2/acordos opened directly or reloaded is a missing file. The site's 404 page
 * sends it to the app's own index as <base>?rota=<rest of the path> (see publicar-app/404-site.html); this puts the
 * original address back before the router reads it. Only paths under the base are accepted. */
export function restaurarRota(base: string, loc: Pick<Location, 'search' | 'hash'>, substituir: (url: string) => void): void {
  const rota = new URLSearchParams(loc.search).get('rota');
  if (rota == null) return;
  const limpa = rota;
  // Relative path only: no scheme, no host, no climbing out of the base
  if (/^[a-z][a-z0-9+.-]*:/i.test(limpa) || limpa.startsWith('/') || limpa.split('/').includes('..')) return;
  substituir(`${base}${limpa}${loc.hash}`);
}
