import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// Read from disk: vitest serves CSS imports empty
const base = readFileSync(path.resolve(process.cwd(), 'src/v2/estilos/base.css'), 'utf8');

// Lacuna 8: the header is sticky. Whatever the browser scrolls to (a field focused after a validation error, a
// result heading, an anchor) must land below it, never under it (WCAG 2.4.11). jsdom has no layout, so the rule
// is checked here and its effect is measured in a real browser by the audit (cabecalho-rolagem.mjs).
describe('sticky header', () => {
  const px = (re: RegExp) => Number(re.exec(base)?.[1] ?? NaN);
  it('reserves the header height as scroll padding while the shell is mounted', () => {
    expect(base).toMatch(/\.cabecalho \{ position: sticky; top: 0;/);
    const altura = px(/\.cabecalho \{[^}]*min-height: (\d+)px/);
    const folga = px(/html:has\(\.wata-v2 \.cabecalho\) \{ scroll-padding-top: (\d+)px; \}/);
    expect(altura).toBeGreaterThan(0);
    expect(folga).toBeGreaterThanOrEqual(altura);
  });
});
