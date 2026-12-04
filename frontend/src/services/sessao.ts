/* Where the session lives in the browser.
 * - The access token is kept in memory only, never in web storage: a script injected into the page cannot
 *   collect it from storage, and it is gone when the tab closes.
 * - The refresh token is an HttpOnly cookie (__Host-wata_refresh) that no script of the page can read; the
 *   browser sends it to /api/auth/refresh and /api/auth/logout only, on this origin only.
 * - SESSION_MARK is a non-secret marker in localStorage: it says this browser signed in (so a page load tries a
 *   refresh; a visitor who never signed in costs the server nothing), and its changes let every tab follow a
 *   sign-in or a sign-out made in another one. */
let accessToken: string | null = null;

export const getAccessToken = (): string | null => accessToken;
export const setAccessToken = (token: string | null): void => { accessToken = token; };

export const SESSION_MARK = 'wata_sessao';
export const markSession = (): void => { localStorage.setItem(SESSION_MARK, String(Date.now())); };
export const clearSessionMark = (): void => { localStorage.removeItem(SESSION_MARK); };
export const hasSessionMark = (): boolean => localStorage.getItem(SESSION_MARK) !== null;

// Tokens that older versions kept in web storage, readable by any script: removed on start
const LEGACY_KEYS = ['wata_token', 'wata_refresh_token', 'wata_user'];
export const removeLegacyTokens = (): void => { for (const k of LEGACY_KEYS) localStorage.removeItem(k); };
