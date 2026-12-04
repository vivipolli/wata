import { describe, expect, it } from 'vitest';
import { recusaDaApiBase } from './apiBase';

describe('API address of a production build', () => {
  it.each(['', '/api', 'https://api.wata.example/api', 'http://127.0.0.1:8088/api', 'http://localhost:3001/api', 'http://[::1]:3001/api'])(
    'accepts %p', (v) => { expect(recusaDaApiBase(v)).toBeNull(); });

  it.each(['http://api.wata.example/api', 'http://192.168.0.10:3001/api', 'http://127.0.0.1.attacker.example/api', '//api.example/api', 'ftp://x', 'api'])(
    'refuses %p', (v) => { expect(recusaDaApiBase(v)).toMatch(/VITE_API_BASE_URL/); });
});
