import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';

const restoreSession = vi.fn();
const logoutServer = vi.fn();
const login = vi.fn();
const register = vi.fn();
vi.mock('../services/auth', () => ({ authService: {
  restoreSession: (...a: unknown[]) => restoreSession(...a), logout: (...a: unknown[]) => logoutServer(...a), login: (...a: unknown[]) => login(...a), register: (...a: unknown[]) => register(...a),
} }));

const { AuthProvider, useAuth } = await import('./AuthContext');
const { SESSION_ENDED_EVENT } = await import('../services/api');
const { getAccessToken, setAccessToken } = await import('../services/sessao');

let auth: ReturnType<typeof useAuth>;
function Sonda() { auth = useAuth(); return <p>{auth.isLoading ? 'carregando' : auth.user ? `logado:${auth.user.role}` : auth.serverUnavailable ? 'indisponivel' : 'anonimo'}</p>; }
const montar = () => render(<AuthProvider><Sonda /></AuthProvider>);

const CACHE = { id: '9', email: 'x@y.z', name: 'Cache', role: 'MANAGER', isAuthenticated: true };
const indisponivel = () => Object.assign(new Error('Network Error'), { serverUnavailable: true });
const rejeitado = () => Object.assign(new Error('Invalid token'), { serverUnavailable: false });

describe('AuthProvider session check', () => {
  beforeEach(() => {
    vi.clearAllMocks(); localStorage.clear();
    setAccessToken(null);
    // A signed-in browser (session mark) that still holds the tokens older versions left in web storage
    localStorage.setItem('wata_sessao', '1');
    localStorage.setItem('wata_user', JSON.stringify(CACHE)); localStorage.setItem('wata_token', 't'); localStorage.setItem('wata_refresh_token', 'r');
    logoutServer.mockResolvedValue(undefined);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('never signs in from the cached user when the backend is unreachable, and keeps the session for a retry', async () => {
    restoreSession.mockRejectedValue(indisponivel());
    montar();
    expect(await screen.findByText('indisponivel')).toBeInTheDocument();
    expect(auth.user).toBeNull();
    expect(auth.isAuthenticated).toBe(false);
    expect(auth.hasRole('MANAGER')).toBe(false);
    expect(localStorage.getItem('wata_sessao')).toBe('1');
  });

  it('clears the session when the server refuses it, and removes tokens older versions stored', async () => {
    restoreSession.mockRejectedValue(rejeitado());
    montar();
    expect(await screen.findByText('anonimo')).toBeInTheDocument();
    expect(localStorage.getItem('wata_sessao')).toBeNull();
    for (const k of ['wata_token', 'wata_refresh_token', 'wata_user']) expect(localStorage.getItem(k)).toBeNull();
  });

  it('takes the role from the backend, never from the cache', async () => {
    restoreSession.mockResolvedValue({ success: true, user: { id: 9, email: 'x@y.z', name: 'Real', role: 'INVESTOR' } });
    montar();
    expect(await screen.findByText('logado:INVESTOR')).toBeInTheDocument();
    // The profile lives in memory only; a copy saved by an older version is cleared.
    expect(localStorage.getItem('wata_user')).toBeNull();
  });

  it('does not store the user profile in the browser', async () => {
    localStorage.removeItem('wata_user');
    restoreSession.mockResolvedValue({ success: true, user: { id: 9, email: 'x@y.z', name: 'Real', role: 'INVESTOR' } });
    montar();
    await screen.findByText('logado:INVESTOR');
    expect(localStorage.getItem('wata_user')).toBeNull();
  });

  it('signs in on retry once the backend is back', async () => {
    restoreSession.mockRejectedValueOnce(indisponivel()).mockResolvedValueOnce({ success: true, user: { id: 9, email: 'x@y.z', name: 'Real', role: 'INVESTOR' } });
    montar();
    await screen.findByText('indisponivel');
    await act(async () => { await auth.retryAuth(); });
    expect(screen.getByText('logado:INVESTOR')).toBeInTheDocument();
    expect(auth.serverUnavailable).toBe(false);
  });

  it('does not call the backend in a browser that never signed in', async () => {
    localStorage.clear();
    montar();
    expect(await screen.findByText('anonimo')).toBeInTheDocument();
    expect(restoreSession).not.toHaveBeenCalled();
  });

  it('ends the session when the API client reports an unrecoverable 401', async () => {
    restoreSession.mockResolvedValue({ success: true, user: { id: 9, email: 'x@y.z', name: 'Real', role: 'INVESTOR' } });
    montar();
    await screen.findByText('logado:INVESTOR');
    act(() => { window.dispatchEvent(new Event(SESSION_ENDED_EVENT)); });
    await waitFor(() => expect(screen.getByText('anonimo')).toBeInTheDocument());
    expect(localStorage.getItem('wata_sessao')).toBeNull();
    expect(getAccessToken()).toBeNull();
  });

  it('marks a session ended by the server as expired, and a new sign-in clears the mark', async () => {
    restoreSession.mockResolvedValue({ success: true, user: { id: 9, email: 'x@y.z', name: 'Real', role: 'INVESTOR' } });
    montar();
    await screen.findByText('logado:INVESTOR');
    expect(auth.sessionExpired).toBe(false);
    act(() => { window.dispatchEvent(new Event(SESSION_ENDED_EVENT)); });
    await waitFor(() => expect(auth.sessionExpired).toBe(true));
    login.mockResolvedValue({ success: true, user: { id: 9, email: 'x@y.z', name: 'Real', role: 'INVESTOR' }, token: 'novo' });
    await act(async () => { await auth.login('x@y.z', 'Senha#123a'); });
    expect(auth.sessionExpired).toBe(false);
    expect(getAccessToken()).toBe('novo');
    expect(JSON.stringify(localStorage)).not.toContain('novo');
    expect(localStorage.getItem('wata_sessao')).not.toBeNull();
  });

  it('a sign-out is not an expired session', async () => {
    restoreSession.mockResolvedValue({ success: true, user: { id: 9, email: 'x@y.z', name: 'Real', role: 'INVESTOR' } });
    montar();
    await screen.findByText('logado:INVESTOR');
    act(() => { window.dispatchEvent(new Event(SESSION_ENDED_EVENT)); });
    await waitFor(() => expect(auth.sessionExpired).toBe(true));
    act(() => { auth.logout(); });
    expect(auth.sessionExpired).toBe(false);
  });

  it('marks a deliberate sign-out, and clears the mark on a new sign-in or a server-ended session', async () => {
    restoreSession.mockResolvedValue({ success: true, user: { id: 9, email: 'x@y.z', name: 'Real', role: 'INVESTOR' } });
    login.mockResolvedValue({ success: true, user: { id: 9, email: 'x@y.z', name: 'Real', role: 'INVESTOR' }, token: 't2' });
    montar();
    await screen.findByText('logado:INVESTOR');
    expect(auth.signedOut).toBe(false);
    act(() => { auth.logout(); });
    expect(auth.signedOut).toBe(true);
    await act(async () => { await auth.login('x@y.z', 'p'); });
    expect(auth.signedOut).toBe(false);
    act(() => { auth.logout(); });
    act(() => { window.dispatchEvent(new Event(SESSION_ENDED_EVENT)); });
    expect(auth.signedOut).toBe(false);
  });

  it('signs out on the server too, and forgets the access token', async () => {
    restoreSession.mockResolvedValue({ success: true, user: { id: 9, email: 'x@y.z', name: 'Real', role: 'INVESTOR' }, token: 'm' });
    montar();
    await screen.findByText('logado:INVESTOR');
    setAccessToken('m');
    act(() => { auth.logout(); });
    expect(logoutServer).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
    expect(localStorage.getItem('wata_sessao')).toBeNull();
  });

  it('keeps the access token of a new account in memory only', async () => {
    localStorage.clear();
    montar();
    await screen.findByText('anonimo');
    register.mockResolvedValue({ success: true, user: { id: 4, email: 'n@b.co', name: 'Nova', role: 'INVESTOR' }, token: 't4' });
    await act(async () => { await auth.register('n@b.co', 'Nova', 'Senha@123a', 'INVESTOR'); });
    expect(screen.getByText('logado:INVESTOR')).toBeInTheDocument();
    expect(getAccessToken()).toBe('t4');
    expect(JSON.stringify(localStorage)).not.toContain('t4');
  });

  it('signs this tab out when another tab removes the session', async () => {
    restoreSession.mockResolvedValue({ success: true, user: { id: 9, email: 'x@y.z', name: 'Real', role: 'INVESTOR' } });
    montar();
    await screen.findByText('logado:INVESTOR');
    act(() => {
      localStorage.removeItem('wata_sessao');
      window.dispatchEvent(new StorageEvent('storage', { key: 'wata_sessao', oldValue: '1', newValue: null, storageArea: localStorage }));
    });
    await waitFor(() => expect(screen.getByText('anonimo')).toBeInTheDocument());
    expect(auth.signedOut).toBe(true);
  });

  it('follows another tab that signed in to a different account', async () => {
    restoreSession.mockResolvedValueOnce({ success: true, user: { id: 9, email: 'x@y.z', name: 'Real', role: 'INVESTOR' } });
    montar();
    await screen.findByText('logado:INVESTOR');
    restoreSession.mockResolvedValueOnce({ success: true, user: { id: 4, email: 'g@y.z', name: 'Gestor', role: 'MANAGER' } });
    act(() => {
      localStorage.setItem('wata_sessao', '2');
      window.dispatchEvent(new StorageEvent('storage', { key: 'wata_sessao', oldValue: '1', newValue: '2', storageArea: localStorage }));
    });
    await screen.findByText('logado:MANAGER');
    expect(restoreSession).toHaveBeenCalledTimes(2);
  });
});
