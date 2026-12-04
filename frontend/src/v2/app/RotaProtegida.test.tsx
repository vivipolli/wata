import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const auth = { isLoading: false, isAuthenticated: false, signedOut: false };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { RotaProtegida } = await import('./RotaProtegida');
const { usePrefs } = await import('../ds');

function TelaEntrar() { const { state } = useLocation(); return <p>{`entrar de=${(state as { de?: string } | null)?.de}`}</p>; }
const montar = (caminho: string) => render(
  <MemoryRouter initialEntries={[caminho]}>
    <Routes>
      <Route path="/v2/entrar" element={<TelaEntrar />} />
      <Route path="*" element={<RotaProtegida><p>conteudo-protegido</p></RotaProtegida>} />
    </Routes>
  </MemoryRouter>
);

describe('v2 protected route', () => {
  beforeEach(() => { auth.isLoading = false; auth.isAuthenticated = false; auth.signedOut = false; usePrefs.getState().setIdioma('pt'); });

  it('draws nothing protected while the session is being checked', () => {
    auth.isLoading = true;
    montar('/v2/acordos');
    expect(screen.getByRole('status')).toHaveTextContent('Conferindo a sua sessão com o servidor');
    expect(screen.queryByText('conteudo-protegido')).toBeNull();
  });

  it('sends a signed-out user to the v2 sign-in with the full return path', () => {
    montar('/v2/acordos/7?aba=saldo#x');
    expect(screen.getByText('entrar de=/v2/acordos/7?aba=saldo#x')).toBeInTheDocument();
    expect(screen.queryByText('conteudo-protegido')).toBeNull();
  });

  it('keeps no return path after a deliberate sign-out', () => {
    auth.signedOut = true;
    montar('/v2/acordos/7');
    expect(screen.getByText('entrar de=undefined')).toBeInTheDocument();
  });

  it('shows the page to a signed-in user', () => {
    auth.isAuthenticated = true;
    montar('/v2/acordos');
    expect(screen.getByText('conteudo-protegido')).toBeInTheDocument();
  });
});
