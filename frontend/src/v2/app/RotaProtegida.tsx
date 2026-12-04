/* Gate of every signed-in v2 page. While the stored session is being checked nothing protected is
 * drawn; without a session the user goes to the v2 sign-in screen, which brings them back here. */
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { Botao, EstadoVisual, useT } from '../ds';
import { ROTA_ENTRAR } from './entrada';

// Backend unreachable while checking the stored session: an explicit state in the v2 voice, never
// a session rebuilt from cached data.
export function ServidorIndisponivel() {
  const t = useT(); const { retryAuth } = useAuth();
  return (
    <div className="wata-v2"><main className="conteudo" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
      <EstadoVisual tipo="erro" titulo={t('sessao.indisponivelTitulo')} texto={t('sessao.indisponivelTexto')}
        acao={<Botao onClick={() => { void retryAuth(); }}>{t('sessao.tentarDeNovo')}</Botao>} />
    </main></div>
  );
}

export function VerificandoSessao() {
  const t = useT();
  return (
    <div className="wata-v2"><main className="conteudo verificando-sessao">
      <p role="status" aria-live="polite">{t('entrada.verificando')}</p>
    </main></div>
  );
}

export function RotaProtegida({ children }: { children: ReactNode }) {
  const { isLoading, isAuthenticated, signedOut } = useAuth();
  const { pathname, search, hash } = useLocation();
  if (isLoading) return <VerificandoSessao />;
  // After a deliberate sign-out there is no way back: the next session starts at its role home.
  if (!isAuthenticated) return <Navigate to={ROTA_ENTRAR} replace state={signedOut ? undefined : { de: `${pathname}${search}${hash}` }} />;
  return <>{children}</>;
}
