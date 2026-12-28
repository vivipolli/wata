/* Entry of the v2 app under /v2/*: the sign-in and sign-up screens, then the shell with the real
 * session and wallet. Screens are ported one at a time behind it; the current screens keep working
 * at their own routes. */
import './estilos/tokens.css';
import './estilos/base.css';
import './ds/ds.css';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ProvedorAvisos } from './ds';
import { useAuth } from '../contexts/AuthContext';
import { ShellV2 } from './app/ShellV2';
import { Limite } from './app/Limite';
import { RotaProtegida, ServidorIndisponivel } from './app/RotaProtegida';
import { SoPapel } from './app/SemAcesso';
import { inicioDoPapel } from './app/entrada';
import { ListaAcordos } from './telas/ListaAcordos';
import { DetalheAcordo } from './telas/DetalheAcordo';
import { Cadastro, Entrar } from './telas/Entrada';
import { PainelProdutor } from './telas/PainelProdutor';
import { PainelFinanciador } from './telas/PainelFinanciador';
import { Depositar } from './telas/Depositar';
import { TelaCertificado } from './telas/Certificados';
import { lazy, Suspense, type ReactNode } from 'react';
import { Esqueleto } from './ds';

// Manager operations and the account screen load on demand: they are a small share of visits and would
// otherwise grow the app chunk past the bundle budget (scripts/check-bundle.mjs).
// The manager panel (decisions and reopenings) loads on demand, so the main chunk stays under its budget
const PainelGestor = lazy(() => import('./telas/PainelGestor').then(m => ({ default: m.PainelGestor })));
const NovoAcordoTela = lazy(() => import('./telas/NovoAcordo').then(m => ({ default: m.NovoAcordoTela })));
const OperarAcordo = lazy(() => import('./telas/OperarAcordo').then(m => ({ default: m.OperarAcordo })));
const Medicoes = lazy(() => import('./telas/Medicoes').then(m => ({ default: m.Medicoes })));
const Pagamentos = lazy(() => import('./telas/Pagamentos').then(m => ({ default: m.Pagamentos })));
const EmitirCertificado = lazy(() => import('./telas/EmitirCertificado').then(m => ({ default: m.EmitirCertificado })));
const AdministrarAcordo = lazy(() => import('./telas/AdministrarAcordo').then(m => ({ default: m.AdministrarAcordo })));
const Conta = lazy(() => import('./telas/Conta').then(m => ({ default: m.Conta })));
const Sob = ({ children }: { children: ReactNode }) => <Suspense fallback={<div className="pagina" role="status"><Esqueleto linhas={6} /></div>}>{children}</Suspense>;

export { ServidorIndisponivel };

// /v2 is the entry point: each role lands on its own first screen (same rule as after sign-in)
function Inicio() {
  const { user } = useAuth();
  return <Navigate to={inicioDoPapel(user?.role)} replace />;
}

function AreaLogada() {
  const { pathname } = useLocation();
  return (
    <RotaProtegida>
      <div className="wata-v2">
        <ProvedorAvisos>
          <ShellV2>
            <Limite chave={pathname}>
            {/* Screens of one role mount only for it (app/acesso.ts); the others get an explicit no-access page. */}
            <SoPapel>
            <Routes>
              <Route index element={<Inicio />} />
              <Route path="acordos" element={<ListaAcordos />} />
              <Route path="acordos/:id" element={<DetalheAcordo />} />
              <Route path="produtor" element={<PainelProdutor />} />
              <Route path="financiador" element={<PainelFinanciador />} />
              <Route path="depositar" element={<Depositar />} />
              <Route path="certificado/:paymentId?" element={<TelaCertificado />} />
              <Route path="gestor" element={<Sob><PainelGestor /></Sob>} />
              <Route path="novo-acordo" element={<Sob><NovoAcordoTela /></Sob>} />
              <Route path="operar/:id" element={<Sob><OperarAcordo /></Sob>} />
              <Route path="administrar/:id" element={<Sob><AdministrarAcordo /></Sob>} />
              <Route path="medicoes" element={<Sob><Medicoes /></Sob>} />
              <Route path="pagamentos" element={<Sob><Pagamentos /></Sob>} />
              <Route path="emitir/:paymentId" element={<Sob><EmitirCertificado /></Sob>} />
              <Route path="conta" element={<Sob><Conta /></Sob>} />
              <Route path="*" element={<Navigate to="/v2" replace />} />
            </Routes>
            </SoPapel>
            </Limite>
          </ShellV2>
        </ProvedorAvisos>
      </div>
    </RotaProtegida>
  );
}

export default function AppV2(): React.JSX.Element {
  const { serverUnavailable } = useAuth();
  if (serverUnavailable) return <ServidorIndisponivel />;
  return (
    <Routes>
      <Route path="entrar" element={<Entrar />} />
      <Route path="cadastro" element={<Cadastro />} />
      <Route path="*" element={<AreaLogada />} />
    </Routes>
  );
}
