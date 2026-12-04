import { describe, expect, it } from 'vitest';
import { PARAMETROS, lerEstacoes, shaValido, sha256DoArquivo } from './medicoes';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// The backend rule is read from disk: Vite refuses ?raw imports outside the frontend root (server.fs), as it should
// Paths from the frontend folder, where vitest runs (import.meta.url is not a file URL under jsdom)
const regra = readFileSync(join(process.cwd(), '..', 'backend', 'src', 'score', 'rules', 'pilot-v1.ts'), 'utf8');
const catalogo = readFileSync(join(process.cwd(), '..', 'backend', 'src', 'score', 'conama357.ts'), 'utf8');

describe('measurement helpers', () => {
  it('reads raw 12-character station codes in any separator and case, and names the bad ones', () => {
    expect(lerEstacoes('00rj04mc0010, 00RJ24MC0010;00RJ04MC0010')).toEqual({ ok: true, estacoes: ['00RJ04MC0010', '00RJ24MC0010'] });
    expect(lerEstacoes('MC0010 00RJ04OUO0020')).toEqual({ ok: false, invalidas: ['MC0010', '00RJ04OUO0020'] });
    expect(lerEstacoes('  ')).toEqual({ ok: false, invalidas: [] });
  });

  it('accepts only a 64-hex SHA-256', () => {
    expect(shaValido('A'.repeat(64))).toBe(true);
    expect(shaValido('a'.repeat(63))).toBe(false);
  });

  it('fingerprints a file with SHA-256', async () => {
    expect(await sha256DoArquivo(new Blob(['abc']))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  // The manual-entry defaults must stay the pilot rule's parameters with their catalog units (backend is the source)
  it('offers exactly the pilot rule parameters with their CONAMA catalog unit', () => {
    const ids = [...regra.matchAll(/\{ id: '([^']+)', weight:/g)].map(m => m[1]);
    expect(PARAMETROS.map(p => p.id)).toEqual(ids);
    for (const p of PARAMETROS) {
      const bloco = new RegExp(`\\n  ${p.id}: \\{\\n    unit: '([^']+)'`).exec(catalogo);
      expect(bloco?.[1], p.id).toBe(p.unidade);
    }
  });
});
