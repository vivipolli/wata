import { describe, expect, it, vi, afterEach } from 'vitest';
import axios, { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import apiClient, { SESSION_ENDED_EVENT } from './api';
import { getAccessToken, setAccessToken, markSession } from './sessao';
import { authService } from './auth';

const TOKEN = 'eyJ.secret-access-token.sig';
const config = () => ({ headers: new AxiosHeaders() }) as InternalAxiosRequestConfig;

function responder(fn: (c: InternalAxiosRequestConfig) => Promise<unknown>) {
  apiClient.defaults.adapter = fn as never;
}
const ok = (c: InternalAxiosRequestConfig, data: unknown) => Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config: c });
const falha = (c: InternalAxiosRequestConfig, status?: number) =>
  Promise.reject(new AxiosError(status ? 'Request failed' : 'Network Error', status ? 'ERR_BAD_RESPONSE' : 'ERR_NETWORK', c, undefined,
    status ? { status, statusText: '', headers: {}, config: c, data: { error: 'Invalid token' } } : undefined));

// Listeners are removed here, not at the end of each test, so a failing assertion cannot leave one behind.
const ouvintes: Array<() => void> = [];
const ouvirFimDeSessao = () => {
  const fim = vi.fn(); window.addEventListener(SESSION_ENDED_EVENT, fim);
  ouvintes.push(() => window.removeEventListener(SESSION_ENDED_EVENT, fim));
  return fim;
};
afterEach(() => { ouvintes.splice(0).forEach(f => f()); localStorage.clear(); setAccessToken(null); vi.restoreAllMocks(); });

const respostaRefresh = (status: number) => new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config(), undefined, { status, statusText: '', headers: {}, config: config(), data: {} });
const renovado = (token = 'novo') => ({ data: { success: true, data: { token, user: { id: 1, email: 'a@b.c', name: 'A', role: 'INVESTOR' } } } });

describe('authService.restoreSession', () => {
  it('flags an unreachable backend as server unavailable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(axios, 'post').mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK', config()));
    await expect(authService.restoreSession()).rejects.toMatchObject({ serverUnavailable: true });
  });

  it('flags a 5xx as server unavailable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(axios, 'post').mockRejectedValue(respostaRefresh(503));
    await expect(authService.restoreSession()).rejects.toMatchObject({ serverUnavailable: true });
  });

  it('treats a 401 as no session, not an outage', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(axios, 'post').mockRejectedValue(respostaRefresh(401));
    await expect(authService.restoreSession()).rejects.toMatchObject({ serverUnavailable: false });
  });

  it('restores from the cookie: no token in the request, the same-origin header, the access token kept in memory only', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue(renovado('acesso-1'));
    await expect(authService.restoreSession()).resolves.toMatchObject({ success: true, user: { role: 'INVESTOR' } });
    const [url, corpo, opcoes] = post.mock.calls[0] as [string, unknown, { headers: Record<string, string>, withCredentials: boolean }];
    expect(url).toMatch(/\/auth\/refresh$/);
    expect(corpo).toBeNull();
    expect(opcoes.headers['X-Requested-With']).toBe('wata');
    expect(getAccessToken()).toBe('acesso-1');
    expect(JSON.stringify(localStorage)).not.toContain('acesso-1');
  });

  it('retries once when another tab rotated the cookie a moment ago (409)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const post = vi.spyOn(axios, 'post').mockRejectedValueOnce(respostaRefresh(409)).mockResolvedValueOnce(renovado());
    await expect(authService.restoreSession()).resolves.toMatchObject({ success: true });
    expect(post).toHaveBeenCalledTimes(2);
  });
});

describe('authService.logout', () => {
  it('asks the server to revoke the session with the same-origin header', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { success: true } });
    await authService.logout();
    const [url, , opcoes] = post.mock.calls[0] as [string, unknown, { headers: Record<string, string> }];
    expect(url).toMatch(/\/auth\/logout$/);
    expect(opcoes.headers['X-Requested-With']).toBe('wata');
  });
});

const recusa = (c: InternalAxiosRequestConfig, status: number, data: unknown) =>
  Promise.reject(new AxiosError('Request failed', 'ERR_BAD_REQUEST', c, undefined, { status, statusText: '', headers: {}, config: c, data }));

describe('authService login and register failures', () => {
  it('keeps the status and backend message of a refused sign-in', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    responder(c => recusa(c, 401, { success: false, error: 'Invalid email or password' }));
    await expect(authService.login({ email: 'a@b.co', password: 'x' }))
      .rejects.toMatchObject({ status: 401, serverUnavailable: false, message: 'Invalid email or password' });
  });

  it('flags an unreachable server on sign-in and sign-up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    responder(c => falha(c));
    await expect(authService.login({ email: 'a@b.co', password: 'x' })).rejects.toMatchObject({ serverUnavailable: true, status: undefined });
    responder(c => falha(c, 500));
    await expect(authService.register({ email: 'a@b.co', name: 'Ana', password: 'x', role: 'INVESTOR' })).rejects.toMatchObject({ serverUnavailable: true, status: 500 });
  });

  it('keeps the per-field validation details of a refused sign-up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    responder(c => recusa(c, 400, { success: false, error: 'Validation failed', details: [{ field: 'name', message: 'Name can only contain letters and spaces', value: 'João' }, null] }));
    await expect(authService.register({ email: 'a@b.co', name: 'João', password: 'x', role: 'INVESTOR' }))
      .rejects.toMatchObject({ status: 400, serverUnavailable: false, details: [{ field: 'name', message: 'Name can only contain letters and spaces' }] });
  });

  it('does not report a 2xx answer without data as an outage', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    responder(c => ok(c, { success: false, error: 'Login failed upstream' }));
    await expect(authService.login({ email: 'a@b.co', password: 'x' })).rejects.toMatchObject({ serverUnavailable: false, message: 'Login failed upstream' });
  });
});

describe('API client on 401', () => {
  it('ends the session when a request with a token gets a 401 and the refresh is refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fim = ouvirFimDeSessao();
    setAccessToken(TOKEN); markSession();
    responder(c => falha(c, 401));
    vi.spyOn(axios, 'post').mockRejectedValue(respostaRefresh(401));
    await expect(apiClient.get('/agreements')).rejects.toMatchObject({ response: { status: 401 } });
    expect(fim).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
    expect(localStorage.getItem('wata_sessao')).toBeNull();
  });

  it('does not refresh nor end anything for a 401 on a request without a token (e.g. a wrong password)', async () => {
    const fim = ouvirFimDeSessao();
    const refresh = vi.spyOn(axios, 'post');
    responder(c => falha(c, 401));
    await expect(apiClient.post('/auth/login', {})).rejects.toMatchObject({ response: { status: 401 } });
    expect(refresh).not.toHaveBeenCalled();
    expect(fim).not.toHaveBeenCalled();
  });

  it.each(['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout'])(
    'never sends the access token to %s, and leaves the session alone on its 401', async (url) => {
      const fim = ouvirFimDeSessao();
      setAccessToken(TOKEN);
      const enviados: InternalAxiosRequestConfig[] = [];
      responder(c => { enviados.push(c); return falha(c, 401); });
      const refresh = vi.spyOn(axios, 'post');
      await expect(apiClient.post(url, {})).rejects.toMatchObject({ response: { status: 401 } });
      expect(enviados).toHaveLength(1);
      expect(enviados[0].headers.Authorization).toBeUndefined();
      expect(refresh).not.toHaveBeenCalled();
      expect(fim).not.toHaveBeenCalled();
      expect(getAccessToken()).toBe(TOKEN);
    });

  it('sends the in-memory token on the protected auth endpoints, and never reads it from storage', async () => {
    localStorage.setItem('wata_token', 'velho-de-outra-versao');
    setAccessToken(TOKEN);
    const enviados: InternalAxiosRequestConfig[] = [];
    responder(c => { enviados.push(c); return ok(c, { success: true }); });
    await apiClient.get('/auth/verify');
    await apiClient.post('/auth/address-challenge');
    expect(enviados.map(c => c.headers.Authorization)).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
  });
});

describe('API client refresh', () => {
  it.each([
    ['a network error', new AxiosError('Network Error', 'ERR_NETWORK', config())],
    ['a 503', respostaRefresh(503)]
  ])('keeps the session when the refresh fails with %s', async (_rotulo, erro) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fim = ouvirFimDeSessao();
    setAccessToken(TOKEN); markSession();
    responder(c => falha(c, 401));
    vi.spyOn(axios, 'post').mockRejectedValue(erro);
    await expect(apiClient.get('/agreements')).rejects.toMatchObject({ response: { status: 401 } });
    expect(fim).not.toHaveBeenCalled();
    expect(getAccessToken()).toBe(TOKEN);
    expect(localStorage.getItem('wata_sessao')).not.toBeNull();
  });

  it('sends one refresh for 401s that arrive together, and retries each request with the new token', async () => {
    setAccessToken(TOKEN);
    responder(c => (c.headers.Authorization === 'Bearer novo' ? ok(c, { success: true }) : falha(c, 401)));
    const refresh = vi.spyOn(axios, 'post').mockImplementation(async () => renovado('novo'));
    await Promise.all([apiClient.get('/a'), apiClient.get('/b'), apiClient.get('/c')]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBe('novo');
    expect(JSON.stringify(localStorage)).not.toContain('novo');
  });

  it('logs a failed refresh by status and code only', async () => {
    const logs: unknown[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { logs.push(a); });
    setAccessToken(TOKEN);
    responder(c => falha(c, 401));
    vi.spyOn(axios, 'post').mockRejectedValue(respostaRefresh(401));
    await expect(apiClient.get('/agreements')).rejects.toBeDefined();
    expect(logs).toEqual([['Token refresh failed:', { status: 401, code: 'ERR_BAD_RESPONSE' }]]);
  });
});

describe('secrets never reach the console', () => {
  it('login and register do not log tokens', async () => {
    const logs: unknown[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a); });
    responder(c => ok(c, { success: true, data: { user: { id: 1, email: 'a@b.c', name: 'A', role: 'INVESTOR' }, token: TOKEN } }));
    await authService.login({ email: 'a@b.c', password: 'x' });
    await authService.register({ email: 'a@b.c', name: 'A', password: 'x', role: 'INVESTOR' });
    const texto = JSON.stringify(logs);
    expect(texto).not.toContain(TOKEN);
  });
});

void config;
