import { describe, expect, it } from 'vitest';
import { baseDaDemo, papelDoCaminho } from './caminho';

// The demo is served at the app root and, on GitHub Pages, under /wata-demosite/app/
describe('demo path under the build base', () => {
  it('reads the role at the root', () => {
    expect(papelDoCaminho('/demo/produtor', '/')).toBe('produtor');
    expect(papelDoCaminho('/demo/comite/v2/gestor', '/')).toBe('comite');
    expect(papelDoCaminho('/v2/acordos', '/')).toBeNull();
    expect(baseDaDemo('produtor', '/')).toBe('/demo/produtor');
  });
  it('reads the role under a sub-path, and only under it', () => {
    const base = '/wata-demosite/app/';
    expect(papelDoCaminho('/wata-demosite/app/demo/financiador', base)).toBe('financiador');
    expect(papelDoCaminho('/wata-demosite/app/demo/produtor/v2/certificado/1', base)).toBe('produtor');
    expect(papelDoCaminho('/demo/produtor', base)).toBeNull();
    expect(papelDoCaminho('/wata-demosite/app/demox/produtor', base)).toBeNull();
    expect(baseDaDemo('comite', base)).toBe('/wata-demosite/app/demo/comite');
    expect(baseDaDemo('comite', '/wata-demosite/app')).toBe('/wata-demosite/app/demo/comite');
  });
});
