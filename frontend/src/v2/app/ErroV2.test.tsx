import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { codigoRecente, registrarFalhaDaApi, useUltimoErro, VALIDADE_MS } from '../../services/requestIds';
import { ErroV2 } from './ErroV2';

describe('request id of the last failure', () => {
  beforeEach(() => useUltimoErro.setState({ requestId: null, em: 0 }));

  it('keeps the id the server returned and ignores bodies without a valid one', () => {
    registrarFalhaDaApi({ success: false, error: 'x', requestId: 'f36dac36-bfc4-469d-b81a-a6cf46f72792' }, 1000);
    registrarFalhaDaApi({ success: false, error: 'y' }, 2000);
    registrarFalhaDaApi({ requestId: '<script>' }, 3000);
    registrarFalhaDaApi(undefined, 4000);
    expect(useUltimoErro.getState()).toMatchObject({ requestId: 'f36dac36-bfc4-469d-b81a-a6cf46f72792', em: 1000 });
  });

  it('shows an id only while it is recent, so an old failure is never pinned on a new one', () => {
    expect(codigoRecente({ requestId: 'abcdef12', em: 0 }, VALIDADE_MS)).toBe('abcdef12');
    expect(codigoRecente({ requestId: 'abcdef12', em: 0 }, VALIDADE_MS + 1)).toBeNull();
    expect(codigoRecente({ requestId: null, em: 0 }, 0)).toBeNull();
  });

  it('error states show the code for support next to the message', () => {
    registrarFalhaDaApi({ requestId: 'f36dac36-bfc4-469d-b81a-a6cf46f72792' }, Date.now());
    render(<ErroV2 titulo="Falhou" texto="Tente de novo" />);
    expect(screen.getByText('Código para o suporte:')).toBeInTheDocument();
    expect(screen.getByText('f36dac36-bfc4-469d-b81a-a6cf46f72792')).toBeInTheDocument();
  });
});
