import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const auth = { user: { role: 'PRODUCER' } as { role: string } | null };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { SoPapel } = await import('./SemAcesso');
const { usePrefs } = await import('../ds');

const Tela = () => { carregou(); return <h1>Painel do financiador</h1>; };
const carregou = vi.fn();
const montar = (caminho: string) => render(<MemoryRouter initialEntries={[caminho]}><SoPapel><Tela /></SoPapel></MemoryRouter>);

describe('role gate of the v2 screens', () => {
  beforeEach(() => { carregou.mockClear(); usePrefs.getState().setIdioma('pt'); auth.user = { role: 'PRODUCER' }; });

  it('shows a titled no-access page and never mounts the screen for another role', () => {
    montar('/v2/financiador');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Esta tela não é do seu papel');
    expect(screen.getByText(/só para contas de financiador\. A sua conta é de produtor/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir para o meu início' })).toHaveAttribute('href', '/v2/produtor');
    expect(carregou).not.toHaveBeenCalled();
  });

  // A refusal must not look like a success: no shield with a check mark, the alert icon instead.
  it('shows the alert icon, never a check mark, on the no-access page', () => {
    montar('/v2/financiador');
    const icones = [...document.querySelectorAll('[data-icone]')].map(e => e.getAttribute('data-icone'));
    expect(icones).toEqual(['alerta']);
  });

  it('names every role of a screen and speaks English', () => {
    usePrefs.getState().setIdioma('en');
    auth.user = { role: 'INVESTOR' };
    montar('/v2/gestor');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('This screen is not for your role');
    expect(screen.getByText(/only for financial manager accounts\. Yours is a funder account/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to my home' })).toHaveAttribute('href', '/v2/acordos');
  });

  it('mounts the screen for its role', () => {
    auth.user = { role: 'INVESTOR' };
    montar('/v2/financiador');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Painel do financiador');
    expect(carregou).toHaveBeenCalled();
  });
});
