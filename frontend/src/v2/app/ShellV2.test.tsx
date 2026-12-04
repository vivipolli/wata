import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { EstadoCarteira } from '../ds';

const carteira = {
  estado: 'redeErrada' as EstadoCarteira,
  endereco: '0x00000000000000000000000000000000000a1b2c' as string | undefined,
  conectar: vi.fn(), desconectar: vi.fn(), trocarRede: vi.fn(),
};
vi.mock('./carteira', () => ({ useCarteira: () => carteira }));

vi.mock('./AvisoCarteira', () => ({ AvisoCarteira: () => <p>aviso-carteira</p> }));

const logout = vi.fn();
const sessao = { role: 'INVESTOR' };
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: '1', email: 'teste@exemplo.org', name: 'Conta de teste', role: sessao.role, isAuthenticated: true }, logout }),
}));

const { ShellV2 } = await import('./ShellV2');

function montar() {
  return render(<MemoryRouter initialEntries={['/v2']}><ShellV2><p>conteúdo</p></ShellV2></MemoryRouter>);
}

describe('ShellV2', () => {
  beforeEach(() => { vi.clearAllMocks(); carteira.estado = 'redeErrada'; sessao.role = 'INVESTOR'; });

  it('shows a wrong-network alert and switches to Hedera testnet on request', () => {
    montar();
    const alerta = screen.getByRole('alert');
    expect(alerta).toHaveTextContent('Rede errada');
    fireEvent.click(screen.getByRole('button', { name: 'Trocar para Hedera testnet' }));
    expect(carteira.trocarRede).toHaveBeenCalledTimes(1);
  });

  it('shows no alert and the testnet chip when connected on Hedera testnet', () => {
    carteira.estado = 'conectada';
    montar();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('testnet')).toBeInTheDocument();
  });

  it('shows the role from the signed-in account', () => {
    montar();
    expect(screen.getAllByText('Financiador').length).toBeGreaterThan(0);
  });

  it('signs out through the session', () => {
    montar();
    fireEvent.click(screen.getByRole('button', { name: 'Sair' }));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('carries the corporate signature in the footer', () => {
    montar();
    expect(screen.getByText('© 2026 W.A.T.A. Tecnologia e Impacto Inova Simples (I.S.)')).toBeInTheDocument();
  });

  it('shows the funder overview only to funders', () => {
    montar();
    expect(screen.getByRole('link', { name: 'Painel do financiador' })).toHaveAttribute('href', '/v2/financiador');
    for (const role of ['MANAGER', 'PRODUCER']) {
      sessao.role = role;
      const { unmount } = montar();
      expect(screen.getAllByRole('link', { name: 'Painel do financiador' })).toHaveLength(1);
      unmount();
    }
  });

  it('renders the wallet notice slot', () => {
    montar();
    expect(screen.getByText('aviso-carteira')).toBeInTheDocument();
  });
});
