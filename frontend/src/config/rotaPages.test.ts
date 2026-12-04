import { describe, expect, it, vi } from 'vitest';
import { restaurarRota } from './rotaPages';

describe('GitHub Pages address restore', () => {
  const base = '/wata-demosite/app/';
  it('puts back the address the site 404 page carried', () => {
    const f = vi.fn();
    restaurarRota(base, { search: '?rota=demo%2Fprodutor%2Fv2%2Facordos', hash: '' }, f);
    expect(f).toHaveBeenCalledWith('/wata-demosite/app/demo/produtor/v2/acordos');
  });
  it('ignores a page without it, and anything that would leave the base', () => {
    const f = vi.fn();
    restaurarRota(base, { search: '', hash: '' }, f);
    for (const r of ['https://evil.example/x', '//evil.example', '../../x', 'javascript:alert(1)']) restaurarRota(base, { search: `?rota=${encodeURIComponent(r)}`, hash: '' }, f);
    expect(f).not.toHaveBeenCalled();
  });
});
