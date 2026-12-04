/* Role-aware navigation: the producer dashboard item shows only for producer accounts. */
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('./carteira', () => ({ useCarteira: () => ({ estado: 'desconectada', endereco: undefined, conectar: vi.fn(), desconectar: vi.fn(), trocarRede: vi.fn() }) }));
vi.mock('./AvisoCarteira', () => ({ AvisoCarteira: () => null }));
const auth = { user: null as null | { id: string; email: string; name: string; role: string }, logout: vi.fn() };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { ShellV2 } = await import('./ShellV2');
const montar = () => render(<MemoryRouter initialEntries={['/v2']}><ShellV2><p>x</p></ShellV2></MemoryRouter>);

describe('ShellV2 navigation by role', () => {
  it('offers the producer dashboard to a producer', () => {
    auth.user = { id: '4', email: 'p@test.local', name: 'P', role: 'PRODUCER' };
    montar();
    expect(screen.getByRole('link', { name: 'Meu painel' })).toHaveAttribute('href', '/v2/produtor');
  });

  it.each(['INVESTOR', 'MANAGER'])('hides it from %s', (role) => {
    auth.user = { id: '2', email: 'x@test.local', name: 'X', role };
    montar();
    expect(screen.queryByRole('link', { name: 'Meu painel' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Acordos' })).toBeInTheDocument();
  });

  it('hides it with no session', () => {
    auth.user = null;
    montar();
    expect(screen.queryByRole('link', { name: 'Meu painel' })).toBeNull();
  });
});
