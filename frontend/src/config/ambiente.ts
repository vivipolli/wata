/* Build-time settings, read through direct `import.meta.env.X` accesses only, so Vite inlines each value and the
 * minifier drops the branches a build does not use (a dynamic `import.meta.env` would inline every VITE_ variable).
 *
 * SO_DEMO (VITE_DEMO_ONLY=1): the public demo build (GitHub Pages). It ships only the demo pages; there is no
 * backend, so the API address is empty and every path outside /demo/<papel> goes back to the site.
 * API_BASE_URL: VITE_API_BASE_URL when set; otherwise the same origin (/api), in every build. The session's refresh
 * cookie is same-origin only (__Host-, SameSite=Strict), so the dev server proxies /api to the local backend
 * (vite.config.js) instead of the page calling another port. A production build never points at a developer's
 * machine. */
export const SO_DEMO: boolean = import.meta.env.VITE_DEMO_ONLY === '1'

export const API_BASE_URL: string = SO_DEMO
  ? ''
  : (import.meta.env.VITE_API_BASE_URL || '/api')

/** Base path the build is served from (Vite `base`), always ending in "/". */
export const BASE: string = import.meta.env.BASE_URL.endsWith('/') ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}/`

/** The public site the demo belongs to: the folder above the app's base (e.g. /wata-demosite/app/ -> /wata-demosite/). */
export const SITE: string = new URL('..', `https://x${BASE}`).pathname
