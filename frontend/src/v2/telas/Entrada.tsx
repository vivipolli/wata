/* v2 sign-in (/v2/entrar) and sign-up (/v2/cadastro). The session comes only from the backend
 * through AuthContext; the role is the one the backend returns. Signing up offers only producer
 * and investor: the manager role is assigned by the operator. No key is ever asked for here. */
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { Abas, Botao, Campo, Cartao, Icone, useT, usePrefs, type Chave } from '../ds';
import { useAuth } from '../../contexts/AuthContext';
import { CONFIG } from '../config';
import { ServidorIndisponivel, VerificandoSessao } from '../app/RotaProtegida';
import {
  PAPEIS_CADASTRO, ROTA_CADASTRO, ROTA_ENTRAR, classificarFalha, destinoAposEntrar, emailValido,
  faltasSenha, nomeValido, papelDeCadastro, type CampoDoServidor, type Falha, type PapelCadastro,
} from '../app/entrada';
import './entrada.css';

type T = ReturnType<typeof useT>;

function Preferencias() {
  const t = useT(); const { tema, idioma, setTema, setIdioma, gravou } = usePrefs();
  return (
    <div className="entrada-prefs" role="group" aria-label={t('shell.preferencias')}>
      <Abas modo="radio" tamanho="p" rotulo={t('shell.tema')} valor={tema} aoMudar={setTema}
        abas={[{ valor: 'claro', rotulo: t('shell.temaClaro') }, { valor: 'escuro', rotulo: t('shell.temaEscuro') }]} />
      <Abas modo="radio" tamanho="p" rotulo={t('shell.idioma')} valor={idioma} aoMudar={setIdioma}
        abas={[{ valor: 'pt', rotulo: <span lang="pt-BR">PT-BR</span> }, { valor: 'en', rotulo: <span lang="en">EN</span> }]} />
      {!gravou && <p className="mini secundario" role="status">{t('shell.prefNaoGravada')}</p>}
    </div>
  );
}

function Moldura({ children }: { children: ReactNode }) {
  const t = useT(); const main = useRef<HTMLElement>(null);
  return (
    <div className="wata-v2 entrada-pagina">
      <a className="pular" href="#conteudo" onClick={e => { e.preventDefault(); main.current?.focus(); }}>{t('shell.pular')}</a>
      <div className="faixa-prototipo" role="note"><Icone id="alerta" tamanho={16} /><span>{t('shell.faixaTestnet')}</span></div>
      <header className="entrada-cab">
        <span className="entrada-cab-marca"><img src={CONFIG.SIMBOLO} alt="" width="28" height="34" />{CONFIG.marca}</span>
        <Preferencias />
      </header>
      <main id="conteudo" ref={main} className="conteudo" tabIndex={-1}>
        <div className="entrada">
          <section className="entrada-marca" aria-labelledby="entrada-h">
            <img src={CONFIG.SIMBOLO} alt="" className="entrada-simbolo" width="168" height="205" />
            <p id="entrada-h" className="entrada-nome">{CONFIG.marca}</p>
            <p className="entrada-sub" lang="en">{CONFIG.subtitulo}</p>
            <p className="entrada-lead">{t('entrada.lead')}</p>
            <p className="entrada-carteira"><Icone id="seguranca" tamanho={16} /><span>{t('entrada.passoCarteira')}</span></p>
          </section>
          {children}
        </div>
      </main>
      <footer className="rodape">
        <span>{CONFIG.marca} · <span lang="en">{CONFIG.subtitulo}</span> · {t('comum.testnet')}</span>
        <span className="credito">{CONFIG.assinatura}</span>
      </footer>
    </div>
  );
}

export function CampoSenha({ id, rotulo, valor, aoMudar, erro, ajuda, autoComplete }: {
  id: string; rotulo: string; valor: string; aoMudar: (v: string) => void; erro?: string | null; ajuda?: ReactNode; autoComplete: string;
}) {
  const t = useT(); const [ver, setVer] = useState(false);
  return (
    <Campo id={id} rotulo={rotulo} type={ver ? 'text' : 'password'} autoComplete={autoComplete} value={valor} maxLength={128}
      onChange={e => aoMudar(e.target.value)} erro={erro} ajuda={ajuda} required
      sufixo={<button type="button" className="entrada-ver" aria-pressed={ver} aria-controls={id} onClick={() => setVer(v => !v)}>
        {ver ? t('entrada.ocultarSenha') : t('entrada.mostrarSenha')}</button>} />
  );
}

/** Message for a failed request, in the product voice. Unexpected answers keep their detail. */
function TextoFalha({ falha, acao }: { falha: Falha; acao: 'entrar' | 'cadastrar' }) {
  const t = useT();
  const k: Record<Exclude<Falha['tipo'], 'inesperada'>, Chave> = {
    servidor: acao === 'entrar' ? 'entrada.falhaServidor' : 'entrada.falhaServidorCadastro',
    credenciais: 'entrada.falhaCredenciais', desativada: 'entrada.falhaDesativada', limite: 'entrada.falhaLimite',
    emailEmUso: 'entrada.falhaEmailEmUso', campos: 'entrada.falhaCampos',
  };
  if (falha.tipo === 'campos') {
    return (
      <>
        <p>{t(k.campos)}</p>
        {falha.outros.length > 0 && <p className="mini mono">{falha.outros.join('; ')}</p>}
      </>
    );
  }
  if (falha.tipo !== 'inesperada') return <p>{t(k[falha.tipo])}</p>;
  return (
    <>
      <p>{t('entrada.falhaInesperada')}</p>
      <p className="mini mono">{falha.status ? `HTTP ${falha.status} · ` : ''}{falha.mensagem}</p>
    </>
  );
}

function Alerta({ falha, acao }: { falha: Falha | null; acao: 'entrar' | 'cadastrar' }) {
  // The live region exists from the start so screen readers announce the message when it appears.
  return (
    <div role="alert" className={falha ? 'entrada-alerta' : undefined}>
      {falha && <><Icone id="alerta" tamanho={20} /><div><TextoFalha falha={falha} acao={acao} /></div></>}
    </div>
  );
}

// Signed-in users never see the forms; they go where they were heading or to their role home.
function useDestino() {
  const { user, isAuthenticated } = useAuth(); const { state } = useLocation();
  const de = (state as { de?: unknown } | null)?.de;
  return { isAuthenticated, destino: destinoAposEntrar(de, user?.role), estado: de === undefined ? undefined : { de } };
}

const focar = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());

/** Field errors for the fields the server refused, and the id of the first one to focus. */
function marcarRecusados<C extends string>(t: T, campos: string[], doServidor: Partial<Record<string, C>>, ordem: Record<C, string>) {
  const erros: Partial<Record<C, string>> = {};
  for (const c of campos) { const k = doServidor[c]; if (k) erros[k] = t('entrada.campoRecusado'); }
  const primeiro = (Object.keys(ordem) as C[]).find(c => erros[c]);
  return { erros, foco: primeiro ? ordem[primeiro] : undefined };
}

type CampoEntrar = 'email' | 'senha';
const ID_ENTRAR: Record<CampoEntrar, string> = { email: 'entrar-email', senha: 'entrar-senha' };
// Exhaustive over CAMPOS_DO_FORM, so every field the classifier counts as marked is marked here.
const DO_SERVIDOR_ENTRAR: Record<CampoDoServidor<'entrar'>, CampoEntrar> = { email: 'email', password: 'senha' };

export function Entrar() {
  const t = useT(); const { login, isLoading, serverUnavailable, sessionExpired } = useAuth();
  const { isAuthenticated, destino, estado } = useDestino();
  const [email, setEmail] = useState(''); const [senha, setSenha] = useState('');
  const [erros, setErros] = useState<{ email?: string; senha?: string }>({});
  const [falha, setFalha] = useState<Falha | null>(null); const [enviando, setEnviando] = useState(false);
  const emVoo = useRef(false);

  if (isLoading) return <VerificandoSessao />;
  if (serverUnavailable) return <ServidorIndisponivel />;
  if (isAuthenticated) return <Navigate to={destino} replace />;

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (emVoo.current) return;
    const mail = email.trim();
    const novos: typeof erros = {};
    if (!emailValido(mail)) novos.email = t('entrada.emailInvalido');
    if (senha.length === 0) novos.senha = t('entrada.senhaVazia');
    setErros(novos); setFalha(null);
    if (novos.email) { focar('entrar-email'); return; }
    if (novos.senha) { focar('entrar-senha'); return; }
    emVoo.current = true; setEnviando(true);
    try {
      await login(mail, senha);
    } catch (erro) {
      const f = classificarFalha(erro, 'entrar');
      setFalha(f);
      if (f.tipo === 'credenciais') { setSenha(''); focar('entrar-senha'); }
      if (f.tipo === 'campos') {
        const { erros: recusados, foco } = marcarRecusados(t, f.campos, DO_SERVIDOR_ENTRAR, ID_ENTRAR);
        setErros(recusados); if (foco) focar(foco);
      }
    } finally {
      emVoo.current = false; setEnviando(false);
    }
  };

  return (
    <Moldura>
      <Cartao vidro className="entrada-form" como="section" aria-labelledby="entrar-h">
        <form className="pilha" onSubmit={enviar} noValidate aria-busy={enviando || undefined}>
          <h1 id="entrar-h">{t('entrada.titulo')}</h1>
          {sessionExpired && <p className="entrada-info" role="status"><Icone id="prazo" tamanho={20} /><span>{t('entrada.sessaoExpirou')}</span></p>}
          <Campo id="entrar-email" rotulo={t('campo.email')} type="email" autoComplete="username" inputMode="email" required
            value={email} onChange={e => setEmail(e.target.value)} erro={erros.email} maxLength={255} />
          <CampoSenha id="entrar-senha" rotulo={t('campo.senha')} valor={senha} aoMudar={setSenha} erro={erros.senha} autoComplete="current-password" />
          <Alerta falha={falha} acao="entrar" />
          <Botao type="submit" icone="entrar" ocupado={enviando} className="entrada-btn">{enviando ? t('entrada.entrando') : t('acao.entrar')}</Botao>
          <p className="entrada-troca">{t('entrada.semConta')} <Link to={ROTA_CADASTRO} state={estado}>{t('entrada.irCadastro')}</Link></p>
        </form>
      </Cartao>
    </Moldura>
  );
}

const ROTULO_PAPEL: Record<PapelCadastro, { r: Chave; d: Chave }> = {
  PRODUCER: { r: 'persona.produtor', d: 'persona.produtor.desc' },
  INVESTOR: { r: 'persona.financiador', d: 'persona.financiador.desc' },
};

export function textoFaltas(t: T, s: string): string | undefined {
  const f = faltasSenha(s);
  if (f.length === 0) return undefined;
  return `${t('entrada.senhaFalta')} ${f.map(x => t(`entrada.senhaFalta.${x}` as Chave)).join('; ')}.`;
}

type CampoCadastro = 'nome' | 'email' | 'senha' | 'confirmar' | 'papel';
// In screen order, so the first invalid field is the one focused.
const ID: Record<CampoCadastro, string> = { papel: 'cad-papel-PRODUCER', nome: 'cad-nome', email: 'cad-email', senha: 'cad-senha', confirmar: 'cad-confirmar' };
// Backend field names (validation 'details') to the fields of this form.
const DO_SERVIDOR: Record<CampoDoServidor<'cadastrar'>, CampoCadastro> = { name: 'nome', email: 'email', password: 'senha', role: 'papel' };

export function Cadastro() {
  const t = useT(); const { register, isLoading, serverUnavailable } = useAuth();
  const { isAuthenticated, destino, estado } = useDestino();
  const [nome, setNome] = useState(''); const [email, setEmail] = useState('');
  const [senha, setSenha] = useState(''); const [confirmar, setConfirmar] = useState('');
  const [papel, setPapel] = useState<PapelCadastro | null>(null);
  const [erros, setErros] = useState<Partial<Record<CampoCadastro, string>>>({});
  const [falha, setFalha] = useState<Falha | null>(null); const [enviando, setEnviando] = useState(false);
  const emVoo = useRef(false);

  if (isLoading) return <VerificandoSessao />;
  if (serverUnavailable) return <ServidorIndisponivel />;
  if (isAuthenticated) return <Navigate to={destino} replace />;

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (emVoo.current) return;
    const n = nome.trim(); const mail = email.trim();
    const novos: typeof erros = {};
    if (!nomeValido(n)) novos.nome = t('entrada.nomeInvalido');
    if (!emailValido(mail)) novos.email = t('entrada.emailInvalido');
    const falta = textoFaltas(t, senha); if (falta) novos.senha = falta;
    if (confirmar !== senha || confirmar.length === 0) novos.confirmar = t('entrada.confirmarDiferente');
    if (!papelDeCadastro(papel)) novos.papel = t('entrada.papelVazio');
    setErros(novos); setFalha(null);
    const primeiro = (Object.keys(ID) as CampoCadastro[]).find(c => novos[c]);
    if (primeiro) { focar(ID[primeiro]); return; }
    // Defence in depth: only the self-service roles ever leave this screen.
    if (!papelDeCadastro(papel)) return;
    emVoo.current = true; setEnviando(true);
    try {
      await register(mail, n, senha, papel);
    } catch (erro) {
      const f = classificarFalha(erro, 'cadastrar');
      setFalha(f);
      if (f.tipo === 'emailEmUso') { setErros({ email: t('entrada.falhaEmailEmUso') }); focar(ID.email); }
      if (f.tipo === 'campos') {
        const { erros: recusados, foco } = marcarRecusados(t, f.campos, DO_SERVIDOR, ID);
        setErros(recusados); if (foco) focar(foco);
      }
    } finally {
      emVoo.current = false; setEnviando(false);
    }
  };

  return (
    <Moldura>
      <Cartao vidro className="entrada-form" como="section" aria-labelledby="cad-h">
        <form className="pilha" onSubmit={enviar} noValidate aria-busy={enviando || undefined}>
          <h1 id="cad-h">{t('entrada.cadastroTitulo')}</h1>
          <p className="pequeno secundario">{t('entrada.cadastroLead')}</p>
          <fieldset className="entrada-papeis" aria-describedby={erros.papel ? 'cad-papel-erro cad-papel-ajuda' : 'cad-papel-ajuda'}>
            <legend>{t('entrada.papelRotulo')}</legend>
            {PAPEIS_CADASTRO.map(p => (
              <label key={p} className={`entrada-papel ${papel === p ? 'sel' : ''}`}>
                <input type="radio" name="papel" id={`cad-papel-${p}`} value={p} checked={papel === p} onChange={() => setPapel(p)}
                  aria-invalid={erros.papel ? true : undefined} />
                <span><strong>{t(ROTULO_PAPEL[p].r)}</strong><span className="pequeno secundario">{t(ROTULO_PAPEL[p].d)}</span></span>
              </label>
            ))}
            <p id="cad-papel-ajuda" className="mini secundario">{t('entrada.papelGestor')}</p>
            {erros.papel && <p id="cad-papel-erro" className="campo-erro"><Icone id="alerta" tamanho={16} /><span>{erros.papel}</span></p>}
          </fieldset>
          <Campo id="cad-nome" rotulo={t('entrada.nome')} autoComplete="name" required maxLength={100}
            value={nome} onChange={e => setNome(e.target.value)} erro={erros.nome} ajuda={t('entrada.nomeAjuda')} />
          <Campo id="cad-email" rotulo={t('campo.email')} type="email" autoComplete="email" inputMode="email" required maxLength={255}
            value={email} onChange={e => setEmail(e.target.value)} erro={erros.email} />
          <CampoSenha id="cad-senha" rotulo={t('campo.senha')} valor={senha} aoMudar={setSenha} erro={erros.senha}
            ajuda={t('entrada.senhaRegra')} autoComplete="new-password" />
          <CampoSenha id="cad-confirmar" rotulo={t('entrada.confirmar')} valor={confirmar} aoMudar={setConfirmar} erro={erros.confirmar}
            autoComplete="new-password" />
          <Alerta falha={falha} acao="cadastrar" />
          <Botao type="submit" icone="entrar" ocupado={enviando} className="entrada-btn">{enviando ? t('entrada.criando') : t('entrada.criarConta')}</Botao>
          <p className="entrada-troca">{t('entrada.temConta')} <Link to={ROTA_ENTRAR} state={estado}>{t('entrada.irEntrar')}</Link></p>
        </form>
      </Cartao>
    </Moldura>
  );
}
