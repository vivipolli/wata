import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// Read as plain text: the test runner replaces imported stylesheets with an empty module
const dsCss = readFileSync(`${process.cwd()}/src/v2/ds/ds.css`, 'utf8');
const demoCss = readFileSync(`${process.cwd()}/src/v2/demo/demo.css`, 'utf8');

/** Body of the first rule whose selector list starts with the given selector. */
const regra = (css: string, seletor: string): string => {
  const i = css.indexOf(`${seletor} {`);
  if (i < 0) return '';
  return css.slice(i, css.indexOf('}', i) + 1);
};

describe('responsive layout guards (stylesheets)', () => {
  // Measured in the audit of 20/11/2026: "Rejeitado pelo gestor" and "Encerrado sem pagamento" were cut at 360 to 768 px
  it('lets a status badge wrap instead of clipping its label in a narrow column', () => {
    const selo = regra(dsCss, '.selo');
    expect(selo).toContain('max-width: 100%');
    expect(selo).not.toContain('white-space: nowrap');
  });

  // WCAG 2.2 AA 2.5.8: a link target is at least 24 by 24 CSS px; links in tables and back links measured 18 to 22 px
  it('gives links in tables and back links a target of at least 24 px, 44 px on touch screens', () => {
    const base = regra(dsCss, '.wata-v2 .tabela td a, .wata-v2 a.voltar, .wata-v2 a.pequeno');
    expect(base).toContain('min-height: 24px');
    expect(base).toContain('min-width: 24px');
    const toque = dsCss.slice(dsCss.indexOf('@media (pointer: coarse)'));
    expect(toque).toContain('min-height: 44px');
  });

  // The fixed demo note sat over buttons at the bottom of a phone screen and swallowed their taps
  it('does not swallow taps under the fixed demo note', () => {
    expect(regra(demoCss, '.selo-demo')).toContain('pointer-events: none');
  });
});
