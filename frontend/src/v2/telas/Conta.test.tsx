import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const ok = (data: unknown) => ({ status: 200, data: { success: true, data } });
const get = vi.fn(); const put = vi.fn(); const post = vi.fn();
const storeSessionTokens = vi.fn();
vi.mock('../../services/api', () => ({ default: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), post: (...a: unknown[]) => post(...a) }, storeSessionTokens: (...a: unknown[]) => storeSessionTokens(...a) }));
const updateUserName = vi.fn();
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'PRODUCER' }, updateUserName }) }));
const { Conta } = await import('./Conta');
const { usePrefs } = await import('../ds');
const PERFIL = { id: 4, email: 'p@exemplo.org', name: 'Ana Souza', role: 'PRODUCER', address: '0x' + '11'.repeat(20), addressVerified: true };
const montar = () => render(<MemoryRouter><Conta /></MemoryRouter>);

describe('Conta', () => {
  beforeEach(() => { vi.clearAllMocks(); usePrefs.getState().setIdioma('pt'); get.mockResolvedValue(ok(PERFIL)); });

  it('shows the account and saves a new name in the session too', async () => {
    put.mockResolvedValueOnce(ok({ ...PERFIL, name: 'Ana S. Lima' }));
    montar();
    expect(await screen.findByText('p@exemplo.org')).toBeInTheDocument();
    expect(screen.getByText('verificada por assinatura')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Ana S Lima' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar nome' }));
    expect(await screen.findByText('Nome salvo.')).toBeInTheDocument();
    expect(put).toHaveBeenCalledWith('/auth/profile', { name: 'Ana S Lima' });
    expect(updateUserName).toHaveBeenCalledWith('Ana S. Lima');
  });

  it('checks the password rule before sending and clears the current password on refusal', async () => {
    montar();
    await screen.findByText('p@exemplo.org');
    fireEvent.change(screen.getByLabelText('Senha atual'), { target: { value: 'Antiga@123' } });
    fireEvent.change(screen.getByLabelText('Nova senha'), { target: { value: 'fraca' } });
    fireEvent.click(screen.getByRole('button', { name: 'Trocar senha' }));
    expect(screen.getByText(/A senha ainda precisa de/)).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Nova senha'), { target: { value: 'Nova@1234' } });
    fireEvent.change(screen.getByLabelText('Confirme a senha'), { target: { value: 'Nova@1234' } });
    post.mockRejectedValueOnce(Object.assign(new Error('400'), { response: { status: 400, data: { success: false, error: 'Current password is incorrect' } } }));
    fireEvent.click(screen.getByRole('button', { name: 'Trocar senha' }));
    expect(await screen.findByText(/A senha atual não confere/)).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/auth/change-password', { currentPassword: 'Antiga@123', newPassword: 'Nova@1234', confirmPassword: 'Nova@1234' });
    expect(screen.getByLabelText('Senha atual')).toHaveValue('');
  });

  it('keeps this session with the tokens the password change answers with', async () => {
    post.mockResolvedValueOnce(ok({ token: 'novo-acesso' }));
    montar();
    await screen.findByText('p@exemplo.org');
    fireEvent.change(screen.getByLabelText('Senha atual'), { target: { value: 'Antiga@123' } });
    fireEvent.change(screen.getByLabelText('Nova senha'), { target: { value: 'Nova@1234' } });
    fireEvent.change(screen.getByLabelText('Confirme a senha'), { target: { value: 'Nova@1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Trocar senha' }));
    expect(await screen.findByText(/Senha trocada/)).toBeInTheDocument();
    expect(storeSessionTokens).toHaveBeenCalledWith('novo-acesso');
  });

  it('offers a retry when the profile does not load', async () => {
    get.mockRejectedValueOnce(new Error('rede'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();
    expect(await screen.findByText('Não deu para carregar a sua conta')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText('p@exemplo.org')).toBeInTheDocument();
  });
});
