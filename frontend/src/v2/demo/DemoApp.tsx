/* Demo page: /demo/produtor, /demo/financiador and /demo/comite open the real v2 app (same screens, shell and
 * design system) for an illustrative signed-in user, on illustrative data with the real INEA measurements of
 * station IM0010. It is its own page (App.tsx picks it before the real providers mount), under its own router
 * base, so the real session, wallet and API never start here and nothing of the demo is left behind.
 * Before anything renders: the network is locked (rede.ts), the API client answers from memory
 * (adaptador.ts), the wallet is simulated (carteira.ts). A screen that would send something gets
 * "nothing was sent" with what would have happened, then starts over. */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
// guard-allow: demo-network the demo installs its in-memory adapter on this very client, below, before any screen exists
import apiClient from '../../services/api';
import { AuthContext, type AuthContextType } from '../../contexts/AuthContext';
import { WalletProvider } from '../../contexts/WalletContext';
import { Botao, Icone, Modal, fmtNum, traduzir, useT, type Chave } from '../ds';
import { CUSTOS } from '../dados/custos';
import { formatarHbar } from '../dados/hbar';
import AppV2 from '../AppV2';
import { inicioDoPapel } from '../app/entrada';
import { baseDaDemo } from './caminho';
import { BASE, SITE, SO_DEMO } from '../../config/ambiente';
import { bloquearRede, isolarArmazenamento, MARCA_REDE } from './rede';
import { instalarAdaptador, MARCA_ADAPTADOR } from './adaptador';
import { configDemo } from './carteira';
import { montarCenario, usuarioDemo, ENDERECOS, type Cenario, type PapelDemo } from './cenario';
import { ouvirAcoes, anunciar, type AcaoDemo } from './acoes';
import { SlotMedicoes } from '../telas/slotMedicoes';
import { ContextoVazao } from './ContextoVazao';
import { registrarTextosDemo, SO_INFORMA, type ChaveDemo } from './textos';
import './demo.css';

let cenario: Promise<Cenario> | null = null;
const lerCenario = () => (cenario ??= montarCenario());

/** Locks the page and installs the in-memory backend. Runs before the first render of the demo. */
export function prepararDemo(papel: PapelDemo): void {
  bloquearRede();
  isolarArmazenamento();
  instalarAdaptador(apiClient, papel, lerCenario);
  registrarTextosDemo();
}
// Kept in the shipped chunk so the build check can see both barriers are part of it
export const MARCAS_DEMO = [MARCA_REDE, MARCA_ADAPTADOR] as const;

function SessaoDemo({ papel, children }: { papel: PapelDemo; children: ReactNode }) {
  const [user, setUser] = useState(() => usuarioDemo(papel));
  const valor = useMemo<AuthContextType>(() => ({
    user, isAuthenticated: true, isLoading: false, serverUnavailable: false, sessionExpired: false, signedOut: false,
    hasRole: r => user.role === r, hasAnyRole: rs => rs.includes(user.role),
    login: async () => { anunciar({ tipo: 'conta' }); }, register: async () => { anunciar({ tipo: 'conta' }); },
    updateUserAddress: async () => { anunciar({ tipo: 'carteira' }); },
    updateUserName: (name: string) => setUser(u => ({ ...u, name })),
    // Leaving is a full page load: the demo's page, with its locks and memory, ends there
    // Leaving the demo: the public site in the demo-only build, the real sign-in otherwise (a full load, so no demo state carries over)
    logout: () => { window.location.assign(SO_DEMO ? SITE : `${BASE}v2/entrar`); },
    retryAuth: async () => undefined,
  }), [user]);
  return <AuthContext.Provider value={valor}>{children}</AuthContext.Provider>;
}

function textoDa(idioma: 'pt' | 'en', a: AcaoDemo): string {
  const k = `demo.acao.${a.tipo}` as ChaveDemo;
  const vars: Record<string, string> = { ...(a.detalhe ?? {}) };
  if (a.detalhe?.tinybar) vars.valor = formatarHbar(a.detalhe.tinybar, idioma) ?? '—';
  return traduzir(idioma, k as Chave, vars);
}

function AvisoAcao({ acao, aoFechar }: { acao: AcaoDemo; aoFechar: () => void }) {
  const t = useT(); const td = (k: ChaveDemo, v?: Record<string, string>) => t(k as Chave, v);
  const so = SO_INFORMA.has(acao.tipo);
  const c = acao.custo ? CUSTOS[acao.custo] : null;
  return (
    <Modal aberto aoFechar={aoFechar} titulo={td(so ? 'demo.info.titulo' : 'demo.nada.titulo')} largura={520}
      acoes={<Botao onClick={aoFechar} data-foco-inicial>{td('demo.voltar')}</Botao>}>
      <div className="pilha" role="status">
        {!so && <p>{td('demo.nada.texto')}</p>}
        <div>
          {!so && <p className="pequeno secundario"><strong>{td('demo.oQue')}</strong></p>}
          <p>{textoDa(t.idioma, acao)}</p>
        </div>
        {c && <p className="pequeno secundario">{td('demo.custo', { valor: fmtNum(c.estimado, t.idioma, 3), quem: td(c.pagador === 'operadora' ? 'demo.custo.operadora' : 'demo.custo.carteira') })}</p>}
      </div>
    </Modal>
  );
}

function SeloDemo() {
  const t = useT(); const td = (k: ChaveDemo) => t(k as Chave);
  return (
    <aside className="selo-demo" role="note" aria-label={td('demo.selo')}>
      <Icone id="alerta" tamanho={16} />
      <span><strong>{td('demo.selo')}</strong><span className="selo-demo-det"> · {td('demo.seloDetalhe')}</span></span>
    </aside>
  );
}

function Palco({ papel }: { papel: PapelDemo }) {
  const [acao, setAcao] = useState<AcaoDemo | null>(null);
  // Each "nothing was sent" closes by starting the screens over: no screen is left waiting for an answer
  const [geracao, setGeracao] = useState(0);
  useEffect(() => ouvirAcoes(a => setAcao(atual => atual ?? a)), []);
  // Links to other sites (HashScan, IPFS gateways) would open pages for fictitious ids: explained, not followed
  useEffect(() => {
    const clique = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a) return;
      const u = new URL(a.href, window.location.href);
      if (u.origin === window.location.origin) return;
      e.preventDefault();
      anunciar({ tipo: 'linkExterno', detalhe: { destino: u.host } });
    };
    document.addEventListener('click', clique, true);
    return () => document.removeEventListener('click', clique, true);
  }, []);
  const raiz = useLocation().pathname === '/';
  const fechar = () => { const so = acao && SO_INFORMA.has(acao.tipo); setAcao(null); if (!so) setGeracao(g => g + 1); };
  return (
    <div className="wata-v2 wata-demo" data-demo={papel}>
      {/* The demo's own address (/demo/<papel>) shows the role's first screen in place, so the link that opens the
          demo keeps its URL; a redirect would turn it into /demo/<papel>/v2/<tela> */}
      <Routes location={raiz ? inicioDoPapel(usuarioDemo(papel).role) : undefined}>
        {/* No sign-in or sign-up in the demo: the illustrative user is already in */}
        <Route path="/v2/entrar" element={<Navigate to="/" replace />} />
        <Route path="/v2/cadastro" element={<Navigate to="/" replace />} />
        <Route path="/v2/*" element={<SlotMedicoes.Provider value={<ContextoVazao />}><AppV2 key={geracao} /></SlotMedicoes.Provider>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <SeloDemo />
      {acao && <AvisoAcao acao={acao} aoFechar={fechar} />}
    </div>
  );
}

export default function DemoApp({ papel }: { papel: PapelDemo }): React.JSX.Element {
  // Installed during the first render, before any child effect can send a request
  useState(() => { prepararDemo(papel); return true; });
  const [config] = useState(() => configDemo(ENDERECOS[papel]));
  const [consultas] = useState(() => new QueryClient());
  return (
    <BrowserRouter basename={baseDaDemo(papel)}>
      <WagmiProvider config={config}>
        <QueryClientProvider client={consultas}>
          <SessaoDemo papel={papel}>
            <WalletProvider>
              <Palco papel={papel} />
            </WalletProvider>
          </SessaoDemo>
        </QueryClientProvider>
      </WagmiProvider>
    </BrowserRouter>
  );
}
