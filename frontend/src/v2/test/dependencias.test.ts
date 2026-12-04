/* Versions locked for the packages whose advisories were fixed by updating within the declared ranges
 * (audit 2026-11-20). A lockfile regenerated from an old cache must not bring a vulnerable version back.
 * Floors are the advisories' first patched versions (yarn audit). */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PISOS: Record<string, string> = {
  'react-router': '7.18.0', axios: '1.16.0', 'form-data': '4.0.6', hono: '4.12.25', h3: '1.15.6',
  'socket.io-parser': '4.2.7', picomatch: '2.3.2', lodash: '4.18.0', defu: '6.1.5',
};

function versoesTravadas(lock: string): Map<string, string[]> {
  const achadas = new Map<string, string[]>();
  for (const bloco of lock.split(/\n(?=\S)/)) {
    const cabecalho = /^"?((?:@[^/@"]+\/)?[^@"]+)@/.exec(bloco);
    const versao = /\n {2}version "([^"]+)"/.exec(bloco);
    if (!cabecalho || !versao) continue;
    achadas.set(cabecalho[1], [...(achadas.get(cabecalho[1]) ?? []), versao[1]]);
  }
  return achadas;
}
const partes = (v: string) => v.split(/[.+-]/).slice(0, 3).map(Number);
function peloMenos(v: string, piso: string): boolean {
  const [a, b] = [partes(v), partes(piso)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

describe('dependency floors (frontend/yarn.lock)', () => {
  // vitest runs from the frontend folder
  const travadas = versoesTravadas(readFileSync(join(process.cwd(), 'yarn.lock'), 'utf8'));

  it.each(Object.entries(PISOS))('%s is locked at or above %s', (nome, piso) => {
    const versoes = travadas.get(nome) ?? [];
    expect(versoes.length).toBeGreaterThan(0);
    expect(versoes.filter(v => !peloMenos(v, piso))).toEqual([]);
  });

  it('compares versions numerically', () => {
    expect(peloMenos('7.18.6', '7.18.0')).toBe(true);
    expect(peloMenos('7.9.3', '7.18.0')).toBe(false);
  });
});
