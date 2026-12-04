import { describe, expect, it } from 'vitest';
import { PAPEIS_DA_TELA, papeisDe, podeAbrir, telaDe } from './acesso';
import { destinoAposEntrar } from './entrada';
import fonteApp from '../AppV2.tsx?raw';

describe('screen access map', () => {
  it('opens each role-bound screen only to its role', () => {
    expect(podeAbrir('/v2/financiador', 'INVESTOR')).toBe(true);
    for (const r of ['PRODUCER', 'MANAGER']) {
      expect(podeAbrir('/v2/financiador', r)).toBe(false);
      expect(podeAbrir('/v2/depositar', r)).toBe(false);
    }
    expect(podeAbrir('/v2/gestor', 'MANAGER')).toBe(true);
    expect(podeAbrir('/v2/gestor', 'INVESTOR')).toBe(false);
    expect(podeAbrir('/v2/gestor', 'PRODUCER')).toBe(false);
    expect(podeAbrir('/v2/produtor', 'PRODUCER')).toBe(true);
    expect(podeAbrir('/v2/produtor', 'MANAGER')).toBe(false);
    // Manager operations: create, operate, measurements and issuance are the manager's alone
    for (const tela of ['/v2/novo-acordo', '/v2/operar/3', '/v2/medicoes', '/v2/emitir/9']) {
      expect(podeAbrir(tela, 'MANAGER')).toBe(true);
      expect(podeAbrir(tela, 'INVESTOR')).toBe(false);
      expect(podeAbrir(tela, 'PRODUCER')).toBe(false);
    }
    // The global payment lists are open to funders (escrow transparency), not to producers
    expect(podeAbrir('/v2/pagamentos', 'INVESTOR')).toBe(true);
    expect(podeAbrir('/v2/pagamentos', 'PRODUCER')).toBe(false);
    for (const r of ['PRODUCER', 'INVESTOR', 'MANAGER']) expect(podeAbrir('/v2/conta', r)).toBe(true);
  });

  it('follows a detail to its list and ignores query and hash', () => {
    expect(telaDe('/v2/acordos/7?aba=saldo#topo')).toBe('/v2/acordos');
    expect(telaDe('/v2/gestor?x=1')).toBe('/v2/gestor');
    expect(papeisDe('/v2/certificado/12')).toEqual(['PRODUCER', 'INVESTOR', 'MANAGER']);
  });

  it('opens no mapped screen to a missing or unknown role', () => {
    for (const tela of Object.keys(PAPEIS_DA_TELA)) {
      expect(podeAbrir(tela, undefined)).toBe(false);
      expect(podeAbrir(tela, 'ADMIN')).toBe(false);
    }
  });

  it('does not treat a prefix as the screen (/v2/gestores is not /v2/gestor)', () => {
    expect(telaDe('/v2/gestores')).toBeNull();
  });

  // A new signed-in screen must say which roles open it, or it would be drawn for everyone.
  it('covers every signed-in route of AppV2', () => {
    const area = fonteApp.slice(fonteApp.indexOf('function AreaLogada'), fonteApp.indexOf('export default function AppV2'));
    const caminhos = [...area.matchAll(/<Route path="([^"*]+)"/g)].map(m => `/v2/${m[1].split('/')[0]}`);
    expect(caminhos.length).toBeGreaterThan(5);
    expect(caminhos.filter(c => !(c in PAPEIS_DA_TELA))).toEqual([]);
  });

  it('never sends a role back to another role\'s screen after sign-in', () => {
    expect(destinoAposEntrar('/v2/financiador', 'PRODUCER')).toBe('/v2/produtor');
    expect(destinoAposEntrar('/v2/gestor', 'INVESTOR')).toBe('/v2/acordos');
    expect(destinoAposEntrar('/v2/depositar', 'MANAGER')).toBe('/v2/acordos');
    expect(destinoAposEntrar('/v2/gestor', 'MANAGER')).toBe('/v2/gestor');
  });
});
