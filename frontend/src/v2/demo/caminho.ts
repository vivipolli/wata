/* Which demo page a path opens. Kept apart from the demo itself so the main chunk can choose the page without
 * loading the demo's data. */
export type PapelDemo = 'produtor' | 'financiador' | 'comite';
export const PAPEIS_DEMO: readonly PapelDemo[] = ['produtor', 'financiador', 'comite'];

/** Role of the demo route (<base>demo/<papel>...), or null for any other path. `base` is where the build is served
 * (Vite BASE_URL: "/" on the app's own server, "/wata-demosite/app/" on GitHub Pages). */
export function papelDoCaminho(caminho: string, base: string = import.meta.env.BASE_URL): PapelDemo | null {
  const raiz = base.endsWith('/') ? base : `${base}/`;
  if (!caminho.startsWith(raiz)) return null;
  const m = /^demo\/(produtor|financiador|comite)(\/|$)/.exec(caminho.slice(raiz.length));
  return m ? m[1] as PapelDemo : null;
}

/** Router basename of a demo page under `base`, without a double slash: /demo/produtor, /wata-demosite/app/demo/produtor. */
export function baseDaDemo(papel: PapelDemo, base: string = import.meta.env.BASE_URL): string {
  return `${base.endsWith('/') ? base : `${base}/`}demo/${papel}`;
}
