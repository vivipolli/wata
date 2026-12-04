/* Rules of the v2 sign-in and sign-up screens, kept apart from the markup so each one is tested
 * on its own. Field rules mirror backend/src/middleware/validation.ts so the user sees a problem
 * before anything is sent; the backend stays the authority and its answer is always shown. */
import type { AuthFailure } from '../../services/auth';
import { SELF_REGISTER_ROLES } from '../../utils/constants';
import { podeAbrir } from './acesso';

/** Roles a person may choose when signing up. MANAGER is assigned by the operator, never offered. */
export const PAPEIS_CADASTRO = SELF_REGISTER_ROLES;
export type PapelCadastro = typeof PAPEIS_CADASTRO[number];
export const papelDeCadastro = (p: unknown): p is PapelCadastro =>
  typeof p === 'string' && (PAPEIS_CADASTRO as readonly string[]).includes(p);

export const ROTA_ENTRAR = '/v2/entrar';
export const ROTA_CADASTRO = '/v2/cadastro';

/** v2 home of each role. Producers cannot list every agreement (the backend blocks them), so their
 * home is the v2 start page until their own dashboard is ported. */
export function inicioDoPapel(role: string | undefined): string {
  if (role === 'MANAGER' || role === 'INVESTOR') return '/v2/acordos';
  // A producer cannot list every agreement: their own panel shows theirs
  return '/v2/produtor';
}

/** Pages a role is not sent back to after signing in, matched on the path without query or hash:
 * the screens of other roles (acesso.ts) and, for producers, the agreement list, whose home is their
 * own panel. */
const FECHADAS: Record<string, readonly string[]> = { PRODUCER: ['/v2/acordos'] };
const semBarraFinal = (c: string) => (c.length > 1 ? c.replace(/\/+$/, '') : c);
// A '.' or '..' segment (also percent-encoded) would let the router resolve the path out of /v2.
const PONTOS = /(^|\/)(\.|%2e){1,2}(\/|$)/i;

/** Where to go after signing in: back to the protected v2 page that sent the user here, or the
 * role home. Only same-app /v2 paths the role may open are accepted, never the entry screens. */
export function destinoAposEntrar(de: unknown, role: string | undefined): string {
  if (typeof de === 'string' && /^\/v2(\/|$)/.test(de) && !de.startsWith('//') && !de.includes('\\')) {
    const caminho = semBarraFinal(de.split(/[?#]/)[0]);
    const fechada = (FECHADAS[role ?? ''] ?? []).includes(caminho) || !podeAbrir(caminho, role);
    if (!PONTOS.test(caminho) && !fechada && caminho !== ROTA_ENTRAR && caminho !== ROTA_CADASTRO) return de;
  }
  return inicioDoPapel(role);
}

// Port of validator 13.12.0 isEmail with the default options express-validator uses in the
// backend (UTF-8 local part allowed, TLD required, no underscores, no IP domain, 254 max), so the
// screen refuses exactly the addresses the backend would refuse.
const PARTE_LOCAL = /^[a-z\d!#$%&'*+\-/=?^_`{|}~\u00A1-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF]+$/i;
// eslint-disable-next-line no-control-regex
const LOCAL_ENTRE_ASPAS = /^([\s\x01-\x08\x0b\x0c\x0e-\x1f\x7f\x21\x23-\x5b\x5d-\x7e\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF]|(\\[\x01-\x09\x0b\x0c\x0d-\x7f\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF]))*$/i;
const TLD = /^([a-z\u00A1-\u00A8\u00AA-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF]{2,}|xn[a-z0-9-]{2,})$/i;
const bytes = (s: string) => new TextEncoder().encode(s).length;

function dominioValido(d: string): boolean {
  const partes = d.split('.');
  const tld = partes[partes.length - 1];
  if (partes.length < 2 || !TLD.test(tld) || /\s/.test(tld) || /^\d+$/.test(tld)) return false;
  return partes.every(p => p.length <= 63 && /^[a-z_\u00A1-\uFFFF0-9-]+$/i.test(p) && !/[\uFF01-\uFF5E]/.test(p)
    && !/^-|-$/.test(p) && !p.includes('_'));
}

function isEmail(e: string): boolean {
  if (e.length > 254) return false;
  const partes = e.split('@');
  const dominio = partes.pop() as string;
  let local = partes.join('@');
  if (bytes(local) > 64 || bytes(dominio) > 254 || !dominioValido(dominio)) return false;
  if (local[0] === '"') { local = local.slice(1, local.length - 1); return LOCAL_ENTRE_ASPAS.test(local); }
  return local.split('.').every(p => PARTE_LOCAL.test(p));
}

/** Email accepted by both backend rules: isEmail and, on sign-up, 5 to 255 characters. */
export const emailValido = (e: string) => e.length >= 5 && e.length <= 255 && isEmail(e);

// Mirrors body('name').trim().isLength({ min: 2, max: 100 }).matches(...) in backend/src/middleware/validation.ts:
// letters of any language (accents included), combining marks, apostrophes, spaces and hyphens.
export const NOME_PERMITIDO = /^[\p{L}\p{M}' -]+$/u;
export const nomeValido = (n: string) => {
  const t = n.trim();
  return t.length >= 2 && t.length <= 100 && NOME_PERMITIDO.test(t);
};

export type FaltaSenha = 'tamanho' | 'minuscula' | 'maiuscula' | 'numero' | 'simbolo' | 'inicio';
/** What a new password still lacks under the backend rule; empty when it is accepted. */
export function faltasSenha(s: string): FaltaSenha[] {
  const f: FaltaSenha[] = [];
  if (s.length < 8 || s.length > 128) f.push('tamanho');
  if (!/[a-z]/.test(s)) f.push('minuscula');
  if (!/[A-Z]/.test(s)) f.push('maiuscula');
  if (!/\d/.test(s)) f.push('numero');
  if (!/[@$!%*?&]/.test(s)) f.push('simbolo');
  // The backend pattern also requires the first character to be a letter, a digit or one of @$!%*?&.
  if (s.length > 0 && !/^[A-Za-z\d@$!%*?&]/.test(s)) f.push('inicio');
  return f;
}

export type Falha =
  | { tipo: 'servidor' }
  | { tipo: 'credenciais' }
  | { tipo: 'desativada' }
  | { tipo: 'limite' }
  | { tipo: 'emailEmUso' }
  // campos: refused fields this form marks (backend names); outros: refusals it has no field for.
  | { tipo: 'campos'; campos: string[]; outros: string[] }
  | { tipo: 'inesperada'; status?: number; mensagem: string };

/** Backend field names (validation 'details') each form has a field for. */
export const CAMPOS_DO_FORM = {
  entrar: ['email', 'password'],
  cadastrar: ['name', 'email', 'password', 'role'],
} as const;
export type CampoDoServidor<A extends keyof typeof CAMPOS_DO_FORM> = typeof CAMPOS_DO_FORM[A][number];

/** Turns a failed sign-in or sign-up into what the screen tells the user. Unknown answers are
 * reported as unexpected, with their status and message, never as a wrong password. A validation
 * refusal is only "check the marked fields" when the form can mark at least one of them; every
 * refusal it cannot mark is shown with the server's own words. */
export function classificarFalha(erro: unknown, acao: 'entrar' | 'cadastrar'): Falha {
  const e = erro as Partial<AuthFailure> | undefined;
  if (e?.serverUnavailable) return { tipo: 'servidor' };
  const mensagem = typeof e?.message === 'string' ? e.message : String(erro);
  if (e?.status === 429) return { tipo: 'limite' };
  if (acao === 'entrar' && e?.status === 401) {
    return mensagem === 'Account is deactivated' ? { tipo: 'desativada' } : { tipo: 'credenciais' };
  }
  if (e?.status === 400) {
    if (acao === 'cadastrar' && mensagem === 'User with this email already exists') return { tipo: 'emailEmUso' };
    const detalhes = e.details ?? [];
    if (detalhes.length > 0) {
      const doForm: readonly string[] = CAMPOS_DO_FORM[acao];
      const campos = [...new Set(detalhes.map(d => d.field).filter(f => doForm.includes(f)))];
      const outros = [...new Set(detalhes.filter(d => !doForm.includes(d.field)).map(d => `${d.field}: ${d.message}`))];
      if (campos.length > 0) return { tipo: 'campos', campos, outros };
      return { tipo: 'inesperada', status: e.status, mensagem: `${mensagem} · ${outros.join('; ')}` };
    }
  }
  return { tipo: 'inesperada', status: e?.status, mensagem };
}
