/* v2 app shell: testnet banner, glass header (logo, subtitle, role, wallet, preferences), the
 * river navigation, content and footer. Session and wallet are the real ones (AuthContext, wagmi).
 * Route changes condense the new screen out of mist and move focus to it. */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Abas, ConexaoCarteira, Icone, condensar, animar, encurtar, CURVA, useT, usePrefs, type IconeId, type Chave } from '../ds';
import { useAuth } from '../../contexts/AuthContext';
import { AvisoCarteira } from './AvisoCarteira';
import { CONFIG } from '../config';
import { useCarteira } from './carteira';
import { podeAbrir } from './acesso';

type Persona = 'produtor' | 'financiador' | 'gestor';
const PAPEL: Record<string, Persona> = { PRODUCER: 'produtor', INVESTOR: 'financiador', MANAGER: 'gestor' };

// Who sees each item comes from the screen map in acesso.ts, the same one the route gate reads.
interface Item { rota: string; rotulo: Chave; icone: IconeId }
// Only routes that exist today. Screens join this list as they are ported.
const NAV: Item[] = [
  { rota: '/v2/acordos', rotulo: 'nav.acordos', icone: 'contrato' },
  { rota: '/v2/produtor', rotulo: 'nav.produtor', icone: 'produtor' },
  { rota: '/v2/financiador', rotulo: 'nav.financiador', icone: 'deposito' },
  { rota: '/v2/novo-acordo', rotulo: 'nav.novoAcordo', icone: 'assinatura' },
  { rota: '/v2/medicoes', rotulo: 'nav.medicoes', icone: 'upload-dado' },
  { rota: '/v2/gestor', rotulo: 'nav.aprovacoes', icone: 'prazo' },
  { rota: '/v2/pagamentos', rotulo: 'nav.pagamentos', icone: 'pagamento' },
  { rota: '/v2/certificado', rotulo: 'nav.certificado', icone: 'selo-nft' },
  { rota: '/v2/conta', rotulo: 'nav.conta', icone: 'pessoa' },
];

function RioNav({ itens, rotulo, aoIr }: { itens: Item[]; rotulo: string; aoIr?: () => void }) {
  const t = useT(); const { pathname } = useLocation();
  const ul = useRef<HTMLUListElement>(null); const gota = useRef<SVGSVGElement>(null); const antes = useRef<number | null>(null);
  const ativa = (r: string) => r === pathname;
  useLayoutEffect(() => {
    const a = ul.current?.querySelector<HTMLElement>('a[aria-current="page"]'), g = gota.current;
    if (!g) return;
    if (!a) { g.style.opacity = '0'; antes.current = null; return; }
    const y = a.offsetTop; g.style.opacity = '1'; g.style.transform = `translateY(${y}px)`;
    const y0 = antes.current;
    if (y0 != null && y0 !== y) {
      const dist = Math.abs(y - y0), top = Math.min(y, y0);
      animar(g, [
        { transform: `translateY(${y0}px) scaleY(1)` },
        { transform: `translateY(${top}px) scaleY(${(dist + 40) / 40})`, offset: .45 },
        { transform: `translateY(${y}px) scaleY(.92)`, offset: .8 },
        { transform: `translateY(${y}px) scaleY(1)` },
      ], { duration: 520, easing: CURVA.corrente });
    }
    antes.current = y;
  }, [pathname, itens.length]);
  return (
    <ul ref={ul} className="rio-nav" aria-label={rotulo}>
      <svg ref={gota} className="gota-ativa" viewBox="0 0 14 40" aria-hidden="true"><path d="M7 8C5.6 10.6 2.5 13.6 2.5 17.4a4.5 4.5 0 0 0 9 0C11.5 13.6 8.4 10.6 7 8z" fill="var(--c-acento)" /></svg>
      {itens.map(i => (
        <li key={i.rota}>
          <Link to={i.rota} aria-current={ativa(i.rota) ? 'page' : undefined} onClick={aoIr}>
            <Icone id={i.icone} tamanho={20} preenchido={ativa(i.rota)} />{t(i.rotulo)}
          </Link>
        </li>
      ))}
    </ul>
  );
}

// The wide header keeps theme and language; motion lives in the menu so the header stays on one line.
function Preferencias({ empilhar, comMovimento }: { empilhar?: boolean; comMovimento?: boolean }) {
  const t = useT(); const { tema, idioma, movimento, setTema, setIdioma, setMovimento, gravou } = usePrefs();
  return (
    <div className={empilhar ? 'pilha' : 'linha'} role="group" aria-label={t('shell.preferencias')}>
      <Abas modo="radio" tamanho="p" rotulo={t('shell.tema')} valor={tema} aoMudar={setTema}
        abas={[{ valor: 'claro', rotulo: t('shell.temaClaro') }, { valor: 'escuro', rotulo: t('shell.temaEscuro') }]} />
      <Abas modo="radio" tamanho="p" rotulo={t('shell.idioma')} valor={idioma} aoMudar={setIdioma}
        abas={[{ valor: 'pt', rotulo: <span lang="pt-BR">PT-BR</span> }, { valor: 'en', rotulo: <span lang="en">EN</span> }]} />
      {comMovimento && <Abas modo="radio" tamanho="p" rotulo={t('shell.movimento')} valor={movimento} aoMudar={setMovimento}
        abas={[{ valor: 'sistema', rotulo: t('shell.movSistema') }, { valor: 'reduzido', rotulo: t('shell.movReduzido') }]} />}
      {!gravou && <p className="mini secundario" role="status">{t('shell.prefNaoGravada')}</p>}
    </div>
  );
}

export function ShellV2({ children }: { children: ReactNode }) {
  const t = useT(); const { pathname } = useLocation();
  const { user, logout } = useAuth();
  const carteira = useCarteira();
  const persona = user ? PAPEL[user.role] : undefined;
  const nav = NAV.filter(i => !!user && podeAbrir(i.rota, user.role));
  const main = useRef<HTMLElement>(null); const [gaveta, setGaveta] = useState(false); const gav = useRef<HTMLDivElement>(null);
  const sub = CONFIG.subtitulo;
  useEffect(() => {
    condensar(main.current?.firstElementChild ?? null, 0, 560);
    main.current?.focus({ preventScroll: true }); window.scrollTo(0, 0); setGaveta(false);
  }, [pathname]);
  useEffect(() => {
    if (!gaveta) return;
    animar(gav.current, [{ opacity: 0, filter: 'blur(10px)', transform: 'scale(.94)' }, { opacity: 1, filter: 'blur(0px)', transform: 'scale(1)' }], { duration: 380, easing: CURVA.corrente });
    gav.current?.querySelector<HTMLElement>('button, a')?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setGaveta(false); };
    document.addEventListener('keydown', esc); return () => document.removeEventListener('keydown', esc);
  }, [gaveta]);
  const conta = carteira.endereco ? encurtar(carteira.endereco) : undefined;
  const papel = persona && <span className="chip-rede" title={t('shell.papel')}>{t(`persona.${persona}`)}</span>;
  const sair = (
    <button type="button" className="botao b-secundario b-p" onClick={logout}>
      <span className="b-nivel" aria-hidden="true" /><span className="b-sup"><Icone id="entrar" tamanho={16} />{t('shell.sair')}</span>
    </button>
  );
  return (
    <>
      <a className="pular" href="#conteudo" onClick={e => { e.preventDefault(); main.current?.focus(); }}>{t('shell.pular')}</a>
      <div className="faixa-prototipo" role="note"><Icone id="alerta" tamanho={16} /><span>{t('shell.faixaTestnet')}</span></div>
      <AvisoCarteira />
      <header className="cabecalho vidro">
        <span className="reflexo" aria-hidden="true" />
        <Link className="marca" to="/v2" aria-label={`${CONFIG.marca} · ${sub}`}>
          <img src={CONFIG.SIMBOLO} alt="" width="34" height="42" className="marca-simbolo" />
          <span className="marca-nome" aria-hidden="true">{CONFIG.marca}</span>
          <span className="sub" data-slot="subtitulo" lang="en">{sub}</span>
        </Link>
        <div className="acoes">
          {papel && <span className="so-largo">{papel}</span>}
          <span className="so-largo-carteira"><ConexaoCarteira estado={carteira.estado} conta={conta} compacta aoConectar={carteira.conectar} aoDesconectar={carteira.desconectar} aoTrocarRede={carteira.trocarRede} /></span>
          <span className="so-largo"><Preferencias /></span>
          <span className="so-largo">{sair}</span>
          <button type="button" className="botao b-vidro b-p so-movel" aria-expanded={gaveta} aria-controls="gaveta" onClick={() => setGaveta(true)}>
            <span className="b-nivel" aria-hidden="true" /><span className="b-sup"><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M3 5h12M3 9h12M3 13h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>{t('shell.menu')}</span>
          </button>
        </div>
      </header>
      {gaveta && (
        <>
          <div className="gaveta-fundo" onClick={() => setGaveta(false)} aria-hidden="true" />
          <div ref={gav} id="gaveta" className="gaveta vidro forte" role="dialog" aria-modal="true" aria-label={t('shell.menu')}>
            <div className="linha entre" style={{ marginBottom: 14 }}>
              <strong>{CONFIG.marca}</strong>
              <button type="button" className="botao b-secundario b-p" onClick={() => setGaveta(false)}><span className="b-nivel" /><span className="b-sup">{t('shell.fecharMenu')}</span></button>
            </div>
            <div className="pilha">
              {papel}
              <ConexaoCarteira estado={carteira.estado} conta={conta} aoConectar={carteira.conectar} aoDesconectar={carteira.desconectar} aoTrocarRede={carteira.trocarRede} />
              <RioNav itens={nav} rotulo={t('shell.navegacao')} aoIr={() => setGaveta(false)} />
              <Preferencias empilhar comMovimento />
              {sair}
            </div>
          </div>
        </>
      )}
      <div className="corpo">
        <nav className="trilho" aria-label={t('shell.navegacao')}>
          <div><p className="grupo-rot">{persona ? t(`persona.${persona}`) : t('nav.novaInterface')}</p><RioNav itens={nav} rotulo={t('shell.navegacao')} /></div>
        </nav>
        <main id="conteudo" ref={main} className="conteudo" tabIndex={-1}>{children}</main>
        <footer className="rodape">
          <span>{CONFIG.marca} · <span data-slot="subtitulo" lang="en">{sub}</span> · {t('comum.testnet')}</span>
          <span className="credito">{CONFIG.assinatura}</span>
        </footer>
      </div>
    </>
  );
}
