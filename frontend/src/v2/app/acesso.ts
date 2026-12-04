/* Which role opens which signed-in v2 screen: the single map read by the route gate, the navigation
 * and the return-after-sign-in rule. The backend enforces the same split on every data route; this
 * map keeps a screen from being drawn, or asking for data, for a role it is not meant for. */
export type Papel = 'PRODUCER' | 'INVESTOR' | 'MANAGER';
export const PAPEIS: readonly Papel[] = ['PRODUCER', 'INVESTOR', 'MANAGER'];

/** Screens by their first path segment under /v2 (details such as /v2/acordos/7 follow their list). */
export const PAPEIS_DA_TELA: Record<string, readonly Papel[]> = {
  '/v2/acordos': PAPEIS,
  '/v2/produtor': ['PRODUCER'],
  '/v2/financiador': ['INVESTOR'],
  '/v2/depositar': ['INVESTOR'],
  '/v2/gestor': ['MANAGER'],
  '/v2/novo-acordo': ['MANAGER'],
  '/v2/operar': ['MANAGER'],
  '/v2/administrar': ['MANAGER'],
  '/v2/medicoes': ['MANAGER'],
  // The global payment and oracle lists are open to funders too (escrow transparency, backend agreementAccess.ts)
  '/v2/pagamentos': ['MANAGER', 'INVESTOR'],
  '/v2/emitir': ['MANAGER'],
  '/v2/certificado': PAPEIS,
  '/v2/conta': PAPEIS,
};

/** Screen key of a path: /v2/acordos/7?x#y -> /v2/acordos. Null when the path is not a mapped screen. */
export function telaDe(caminho: string): string | null {
  const m = /^\/v2\/([^/?#]+)/.exec(caminho);
  const chave = m ? `/v2/${m[1]}` : null;
  return chave && Object.prototype.hasOwnProperty.call(PAPEIS_DA_TELA, chave) ? chave : null;
}

/** Roles of a mapped screen, or null for a path the map does not cover. */
export const papeisDe = (caminho: string): readonly Papel[] | null => {
  const tela = telaDe(caminho);
  return tela ? PAPEIS_DA_TELA[tela] : null;
};

/** Whether the role may open the screen. A mapped screen needs a listed role; an unknown role opens none. */
export function podeAbrir(caminho: string, role: string | undefined): boolean {
  const papeis = papeisDe(caminho);
  if (!papeis) return true;
  return !!role && (papeis as readonly string[]).includes(role);
}
