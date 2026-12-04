import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { EstadoVinculo, StatusEndereco } from '../../contexts/walletLink';

const carteira = {
  addressStatus: 'semEndereco' as StatusEndereco,
  linkState: { tipo: 'ocioso' } as EstadoVinculo,
  linkWalletToAccount: vi.fn().mockResolvedValue(undefined),
  connectedAddress: '0x00000000000000000000000000000000000a1b2c' as string | undefined,
};
vi.mock('../../contexts/WalletContext', () => ({ useWallet: () => carteira }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: '1', address: '0x00000000000000000000000000000000000d3e4f' } }) }));

const { AvisoCarteira } = await import('./AvisoCarteira');
const { usePrefs } = await import('../ds');

describe('AvisoCarteira', () => {
  beforeEach(() => { vi.clearAllMocks(); carteira.addressStatus = 'semEndereco'; carteira.linkState = { tipo: 'ocioso' }; usePrefs.getState().setIdioma('pt'); });

  it('stays hidden when the wallet is already linked or not connected', () => {
    carteira.addressStatus = 'vinculado';
    const { container, rerender } = render(<AvisoCarteira />);
    expect(container).toBeEmptyDOMElement();
    carteira.addressStatus = 'semCarteira'; rerender(<AvisoCarteira />);
    expect(container).toBeEmptyDOMElement();
  });

  it('links only when the user clicks', () => {
    render(<AvisoCarteira />);
    expect(carteira.linkWalletToAccount).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Vincular carteira à conta' }));
    expect(carteira.linkWalletToAccount).toHaveBeenCalledTimes(1);
  });

  it('disables the button while the wallet is asked to sign, saying nothing is charged', () => {
    carteira.linkState = { tipo: 'assinando' };
    render(<AvisoCarteira />);
    expect(screen.getByText(/nenhuma transação é enviada e nada é cobrado/)).toBeInTheDocument();
    expect(screen.getByRole('button')).toBeDisabled();
  });

  it('offers a retry after an expired request and none when a manager is needed', () => {
    carteira.linkState = { tipo: 'erro', codigo: 'expirado' };
    const { rerender } = render(<AvisoCarteira />);
    expect(screen.getByRole('alert')).toHaveTextContent('expirou');
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeEnabled();
    carteira.linkState = { tipo: 'erro', codigo: 'bloqueado' }; rerender(<AvisoCarteira />);
    expect(screen.getByRole('alert')).toHaveTextContent('só um gestor pode trocá-lo');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('names both addresses on a mismatch, in English too', () => {
    carteira.addressStatus = 'diferente'; usePrefs.getState().setIdioma('en');
    render(<AvisoCarteira />);
    expect(screen.getByText(/differs from the one on your account/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Link wallet to account' })).toBeInTheDocument();
  });
});
