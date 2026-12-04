import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PAPEIS_CADASTRO, classificarFalha, destinoAposEntrar, emailValido, faltasSenha, inicioDoPapel, nomeValido, papelDeCadastro,
} from './entrada';

// Copied from backend/src/middleware/validation.ts (validateUserRegistration): the client rule
// must accept exactly what the backend accepts.
const SENHA_BACKEND = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/;
const aceitaBackend = (s: string) => s.length >= 8 && s.length <= 128 && SENHA_BACKEND.test(s);
// Read from the backend source, so the two rules cannot drift apart
const VALIDACAO = readFileSync(resolve(__dirname, '../../../../backend/src/middleware/validation.ts'), 'utf8');
const NOME_BACKEND = (() => {
  const bloco = VALIDACAO.slice(VALIDACAO.indexOf("body('name')"));
  const m = /\.matches\(\/(.+?)\/([a-z]*)\)/.exec(bloco);
  if (!m) throw new Error('name rule not found in backend validation');
  return new RegExp(m[1], m[2]);
})();

const falha = (status: number | undefined, message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { status, serverUnavailable: status === undefined || status >= 500, ...extra });

describe('self-service roles', () => {
  it('offers producer and investor only, never manager', () => {
    expect([...PAPEIS_CADASTRO]).toEqual(['PRODUCER', 'INVESTOR']);
    expect(papelDeCadastro('MANAGER')).toBe(false);
    expect(papelDeCadastro('producer')).toBe(false);
    expect(papelDeCadastro(null)).toBe(false);
    expect(papelDeCadastro('INVESTOR')).toBe(true);
  });
});

describe('where a role lands', () => {
  it('sends managers and investors to the agreements and producers to their own panel', () => {
    expect(inicioDoPapel('MANAGER')).toBe('/v2/acordos');
    expect(inicioDoPapel('INVESTOR')).toBe('/v2/acordos');
    expect(inicioDoPapel('PRODUCER')).toBe('/v2/produtor');
    expect(inicioDoPapel('SOMETHING')).toBe('/v2/produtor');
    expect(inicioDoPapel(undefined)).toBe('/v2/produtor');
  });

  it('returns to the protected v2 page the user came from', () => {
    expect(destinoAposEntrar('/v2/acordos/7?aba=saldo#topo', 'MANAGER')).toBe('/v2/acordos/7?aba=saldo#topo');
    expect(destinoAposEntrar('/v2', 'PRODUCER')).toBe('/v2');
  });

  it('never follows a return path outside the v2 app or back to the entry screens', () => {
    for (const de of ['//evil.example/v2', 'https://evil.example', '/dashboard', '/v2evil', '/v2\\evil', '/v2/entrar', '/v2/cadastro?x=1', '/v2/entrar#a', 42, null, undefined]) {
      expect(destinoAposEntrar(de, 'INVESTOR')).toBe('/v2/acordos');
    }
  });

  it('never follows dot segments the router would resolve out of /v2 or onto the entry screens', () => {
    for (const de of ['/v2/../dashboard', '/v2/./entrar', '/v2/../v2/entrar', '/v2/acordos/..', '/v2/.', '/v2/%2e%2e/dashboard', '/v2/%2E/entrar', '/v2/entrar/']) {
      expect([de, destinoAposEntrar(de, 'INVESTOR')]).toEqual([de, '/v2/acordos']);
    }
    // Names that only contain dots are not dot segments.
    expect(destinoAposEntrar('/v2/acordos/a..b', 'INVESTOR')).toBe('/v2/acordos/a..b');
  });

  it('never sends a role to a page it cannot open, falling back to its home', () => {
    for (const de of ['/v2/acordos', '/v2/acordos/', '/v2/acordos?aba=x', '/v2/acordos#topo']) {
      expect([de, destinoAposEntrar(de, 'PRODUCER')]).toEqual([de, '/v2/produtor']);
    }
    // A producer may still open one agreement (GET /agreements/:id is open to every role).
    expect(destinoAposEntrar('/v2/acordos/7', 'PRODUCER')).toBe('/v2/acordos/7');
    expect(destinoAposEntrar('/v2/acordos', 'INVESTOR')).toBe('/v2/acordos');
  });
});

describe('field rules mirror the backend', () => {
  it('accepts exactly the passwords the backend accepts', () => {
    const amostras = ['Abcdef1@', 'abcdef1@', 'ABCDEF1@', 'Abcdefg@', 'Abcdefg1', 'Ab1@', '#Abcdef1@', 'Abcdef1@#', ' Abcdef1@',
      `A${'b'.repeat(124)}1@`, `A${'b'.repeat(125)}1@`, 'Senha#123a', '1aA$aaaa', '', 'Çbcdef1@', '?aB1xxxx'];
    for (const s of amostras) expect([s, faltasSenha(s).length === 0]).toEqual([s, aceitaBackend(s)]);
  });

  it('names what each password still lacks', () => {
    expect(faltasSenha('abc')).toEqual(['tamanho', 'maiuscula', 'numero', 'simbolo']);
    expect(faltasSenha('#Abcdef1@')).toEqual(['inicio']);
    expect(faltasSenha('Abcdef1@')).toEqual([]);
  });

  it('accepts exactly the names the backend accepts', () => {
    for (const n of ['Ana', 'A', 'Ana Maria', 'João', 'Conceição', "D'Ávila", 'Ana-Maria', '  Zé  ', 'x'.repeat(100), 'x'.repeat(101), 'Ana1', 'Ana_Maria', 'Ana@']) {
      const t = n.trim();
      expect([n, nomeValido(n)]).toEqual([n, t.length >= 2 && t.length <= 100 && NOME_BACKEND.test(t)]);
    }
    expect(nomeValido('João da Conceição')).toBe(true);
    expect(nomeValido('Ana1')).toBe(false);
    {
    }
  });

  it('accepts exactly the emails the backend isEmail accepts', () => {
    // Expected values produced by validator 13.12.0 isEmail() with the default options, the rule
    // backend/src/middleware/validation.ts applies (body('email').isEmail()).
    const BACKEND: [string, boolean][] = [
      ['pessoa@exemplo.org', true], ['a@b.co', true], ['a@b..com', false], ['a@-b.co', false], ['a@b-.co', false],
      ['a@b_c.co', false], ['a@b.c0m', false], ['a@b.c', false], ['a@b.123', false], ['a@b', false], ['a..b@x.org', false],
      ['.a@x.org', false], ['a.@x.org', false], ['a.b@x.org', true], ['a+b@x.org', true], ['a"b@x.org', false],
      ['"a b"@x.org', true], ['"a@b"@x.org', true], ['é@x.org', true], ['a@é.org', true], ['a@x.xn--p1ai', true],
      ['a@[1.2.3.4]', false], ['a@1.2.3.4', false], ['a b@x.org', false], ['a@x .org', false], ['a@@x.org', false],
      ['a@x.org.', false], ['a@sub.dominio.com.br', true], ['a@x.ORG', true], ['A_B@x.org', true],
      [`a@${'b'.repeat(64)}.org`, false], [`a@${'b'.repeat(63)}.org`, true], [`${'x'.repeat(65)}@x.org`, false],
      [`${'x'.repeat(64)}@x.org`, true], ['a@x.o', false], ['a@\uff58.org', false], ['a@x.org\n', false], ['a<b@x.org', false],
      ['a@x.y-z.org', true], ['ana@exemplo..org', false],
    ];
    for (const [e, aceita] of BACKEND) expect([e, emailValido(e)]).toEqual([e, aceita]);
  });

  it('checks the email shape', () => {
    expect(emailValido('pessoa@exemplo.org')).toBe(true);
    expect(emailValido('pessoa@exemplo')).toBe(false);
    expect(emailValido('pessoa exemplo@x.org')).toBe(false);
    expect(emailValido(`${'a'.repeat(250)}@x.org`)).toBe(false);
  });
});

describe('failure classification', () => {
  it('reports an outage as the server, never as a wrong password', () => {
    expect(classificarFalha(falha(undefined, 'Network Error'), 'entrar')).toEqual({ tipo: 'servidor' });
    expect(classificarFalha(falha(503, 'Internal server error'), 'entrar')).toEqual({ tipo: 'servidor' });
  });

  it('tells wrong credentials, a deactivated account and a rate limit apart', () => {
    expect(classificarFalha(falha(401, 'Invalid email or password'), 'entrar')).toEqual({ tipo: 'credenciais' });
    expect(classificarFalha(falha(401, 'Account is deactivated'), 'entrar')).toEqual({ tipo: 'desativada' });
    expect(classificarFalha(falha(429, 'Too many authentication attempts, please try again later'), 'entrar')).toEqual({ tipo: 'limite' });
  });

  it('recognises an email in use and per-field validation on sign-up', () => {
    expect(classificarFalha(falha(400, 'User with this email already exists'), 'cadastrar')).toEqual({ tipo: 'emailEmUso' });
    expect(classificarFalha(falha(400, 'Validation failed', { details: [{ field: 'name', message: 'x' }, { field: 'name', message: 'y' }, { field: 'password', message: 'z' }] }), 'cadastrar'))
      .toEqual({ tipo: 'campos', campos: ['name', 'password'], outros: [] });
  });

  it('counts a refused field as marked only when the form has that field', () => {
    const det = (...f: string[]) => falha(400, 'Validation failed', { details: f.map(field => ({ field, message: `${field} bad` })) });
    expect(classificarFalha(det('email'), 'entrar')).toEqual({ tipo: 'campos', campos: ['email'], outros: [] });
    expect(classificarFalha(det('password'), 'entrar')).toEqual({ tipo: 'campos', campos: ['password'], outros: [] });
    // The sign-in form has no name field: a name refusal there is shown with the server's words.
    expect(classificarFalha(det('name'), 'entrar')).toEqual({ tipo: 'inesperada', status: 400, mensagem: 'Validation failed · name: name bad' });
    expect(classificarFalha(det('address'), 'cadastrar')).toEqual({ tipo: 'inesperada', status: 400, mensagem: 'Validation failed · address: address bad' });
    expect(classificarFalha(det('email', 'address'), 'cadastrar')).toEqual({ tipo: 'campos', campos: ['email'], outros: ['address: address bad'] });
  });

  it('keeps the status and message of anything it does not recognise', () => {
    expect(classificarFalha(falha(418, 'teapot'), 'entrar')).toEqual({ tipo: 'inesperada', status: 418, mensagem: 'teapot' });
    // A 401 on sign-up is not a wrong password.
    expect(classificarFalha(falha(401, 'nope'), 'cadastrar')).toEqual({ tipo: 'inesperada', status: 401, mensagem: 'nope' });
    expect(classificarFalha(falha(400, 'Bad'), 'entrar')).toEqual({ tipo: 'inesperada', status: 400, mensagem: 'Bad' });
    expect(classificarFalha('texto', 'entrar')).toEqual({ tipo: 'inesperada', status: undefined, mensagem: 'texto' });
  });
});
