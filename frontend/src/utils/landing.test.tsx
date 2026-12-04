import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useLocation } from 'react-router-dom';

const passa = ({ children }: { children: unknown }) => children;
vi.mock('../contexts/AuthContext', () => ({ AuthProvider: passa }));
vi.mock('../providers/WagmiProvider', () => ({ WagmiProviderWrapper: passa }));
vi.mock('../contexts/WalletContext', () => ({ WalletProvider: passa }));
vi.mock('../v2/AppV2', () => ({ default: function V2() { return <p>{`v2:${useLocation().pathname}`}</p>; } }));

const { default: App } = await import('../App');

describe('landing', () => {
  // The app is v2 only: every address outside /v2 lands on the v2 app, whose gate handles sign-in.
  it.each(['/', '/dashboard', '/payments', '/contracts', '/monitoring', '/audit', '/qualquer-coisa'])('sends %s to the v2 app', async (caminho) => {
    window.history.replaceState(null, '', caminho);
    render(<App />);
    expect(await screen.findByText('v2:/v2')).toBeInTheDocument();
  });

  it('keeps v2 addresses as they are', async () => {
    window.history.replaceState(null, '', '/v2/acordos');
    render(<App />);
    expect(await screen.findByText('v2:/v2/acordos')).toBeInTheDocument();
  });
});
