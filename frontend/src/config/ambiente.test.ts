import { afterEach, describe, expect, it, vi } from 'vitest';

const carregar = async () => { vi.resetModules(); return import('./ambiente'); };
afterEach(() => { vi.unstubAllEnvs(); });

describe('build settings', () => {
  // A production build without VITE_API_BASE_URL used to call http://localhost:3001/api from the user's browser
  it('uses the same origin, never a developer machine, in a production build', async () => {
    vi.stubEnv('DEV', false); vi.stubEnv('VITE_API_BASE_URL', '');
    expect((await carregar()).API_BASE_URL).toBe('/api');
  });
  it('uses the same origin on the dev server too (proxied to the local backend) and honours an explicit address', async () => {
    vi.stubEnv('DEV', true); vi.stubEnv('VITE_API_BASE_URL', '');
    expect((await carregar()).API_BASE_URL).toBe('/api');
    vi.stubEnv('VITE_API_BASE_URL', '/api');
    expect((await carregar()).API_BASE_URL).toBe('/api');
  });
  it('has no API address at all in the demo-only build, and the site is the folder above the app', async () => {
    vi.stubEnv('VITE_DEMO_ONLY', '1'); vi.stubEnv('VITE_API_BASE_URL', 'https://api.example');
    vi.stubEnv('BASE_URL', '/wata-demosite/app/');
    const a = await carregar();
    expect(a.SO_DEMO).toBe(true);
    expect(a.API_BASE_URL).toBe('');
    expect(a.SITE).toBe('/wata-demosite/');
  });
});
