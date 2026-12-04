import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const auth = { serverUnavailable: true, retryAuth: vi.fn().mockResolvedValue(undefined), isAuthenticated: false, isLoading: false, user: null, hasAnyRole: () => false, sessionExpired: false, login: vi.fn(), register: vi.fn() };
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { default: AppV2 } = await import('./AppV2');
const { usePrefs } = await import('./ds');

describe('AppV2 session gate', () => {
  beforeEach(() => { vi.clearAllMocks(); auth.serverUnavailable = true; usePrefs.getState().setIdioma('pt'); });

  it('shows an explicit unavailable state instead of any role-gated view', () => {
    render(<MemoryRouter initialEntries={['/v2']}><AppV2 /></MemoryRouter>);
    expect(screen.getByText('O servidor não respondeu')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(auth.retryAuth).toHaveBeenCalledTimes(1);
  });

  it('speaks English when the preference is EN', () => {
    usePrefs.getState().setIdioma('en');
    render(<MemoryRouter initialEntries={['/v2']}><AppV2 /></MemoryRouter>);
    expect(screen.getByText('The server did not answer')).toBeInTheDocument();
  });
});

// Mounted as App.tsx mounts it, under /v2/*, so its relative routes resolve as in the app.
const montarV2 = (caminho: string) => render(<MemoryRouter initialEntries={[caminho]}><Routes><Route path="/v2/*" element={<AppV2 />} /></Routes></MemoryRouter>);

describe('AppV2 entry routes', () => {
  beforeEach(() => { vi.clearAllMocks(); auth.serverUnavailable = false; usePrefs.getState().setIdioma('pt'); });

  it('sends a signed-out user from a protected page to the v2 sign-in, outside the shell', () => {
    montarV2('/v2/acordos');
    expect(screen.getByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(screen.getByLabelText('Senha')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('serves the v2 sign-up screen', () => {
    montarV2('/v2/cadastro');
    expect(screen.getByRole('heading', { name: 'Criar conta' })).toBeInTheDocument();
  });
});
