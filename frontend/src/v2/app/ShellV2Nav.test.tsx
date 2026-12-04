import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('./carteira', () => ({ useCarteira: () => ({ estado: 'desconectada', endereco: undefined, conectar: vi.fn(), desconectar: vi.fn(), trocarRede: vi.fn() }) }));
vi.mock('./AvisoCarteira', () => ({ AvisoCarteira: () => null }));
let usuario: { role: string } | null = null;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: usuario && { id: '1', email: 'x@exemplo.org', name: 'X', isAuthenticated: true, ...usuario }, logout: vi.fn() }) }));

const { ShellV2 } = await import('./ShellV2');

const links = () => screen.queryAllByRole('link', { name: 'Certificado' });

describe('ShellV2 certificate navigation', () => {
  it.each(['PRODUCER', 'INVESTOR', 'MANAGER'])('shows the certificates to %s', (role) => {
    usuario = { role };
    render(<MemoryRouter initialEntries={['/v2']}><ShellV2><p>c</p></ShellV2></MemoryRouter>);
    expect(links().length).toBeGreaterThan(0);
    expect(links()[0]).toHaveAttribute('href', '/v2/certificado');
  });

  it.each([['another role', { role: 'AUDITOR' }], ['no session', null]])('hides them for %s', (_, u) => {
    usuario = u;
    render(<MemoryRouter initialEntries={['/v2']}><ShellV2><p>c</p></ShellV2></MemoryRouter>);
    expect(links()).toEqual([]);
    // Every screen in the map names its roles (app/acesso.ts): an unknown role is offered none of them
    expect(screen.queryAllByRole('link', { name: 'Acordos' })).toEqual([]);
  });
});
