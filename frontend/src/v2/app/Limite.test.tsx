import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Limite } from './Limite';

function Quebra(): never { throw new Error('boom'); }

describe('Limite', () => {
  it('shows an error state instead of blanking the page when a screen throws', () => {
    const silencio = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<div><p>casca</p><Limite chave="/v2/acordos/1"><Quebra /></Limite></div>);
    expect(screen.getByText('casca')).toBeInTheDocument();
    expect(screen.getByText('Esta parte da tela falhou')).toBeInTheDocument();
    silencio.mockRestore();
  });

  it('recovers when the route changes', () => {
    const silencio = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { rerender } = render(<Limite chave="/a"><Quebra /></Limite>);
    rerender(<Limite chave="/b"><p>outra tela</p></Limite>);
    expect(screen.getByText('outra tela')).toBeInTheDocument();
    silencio.mockRestore();
  });
});
