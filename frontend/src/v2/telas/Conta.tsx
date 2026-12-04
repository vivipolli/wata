/* My account (every role): the name shown in the app, the password, and the wallet address as the backend
 * holds it. The address is changed only through the signed wallet link (the notice at the top of the
 * screen); this screen never edits it. The rules of name and password are the backend's, mirrored in
 * app/entrada.ts and used by the sign-up screen as well. */
import '../ds/i18n-gestao';
import './telas.css';
import './gestao.css';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Botao, Campo, Cartao, Esqueleto, Hash, useT, type Chave } from '../ds';
import apiClient, { storeSessionTokens } from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { ErroV2 } from '../app/ErroV2';
import { nomeValido } from '../app/entrada';
import { lerFalha, registrarSeInesperada, type Falha } from '../dados/gestao';
import { CampoSenha, textoFaltas } from './Entrada';
import { AvisoInline, MensagemFalha } from './gestaoComum';

interface Perfil { id: number; email: string; name: string; role: string; address?: string | null; addressVerified?: boolean }
const PERSONA: Record<string, Chave> = { PRODUCER: 'persona.produtor', INVESTOR: 'persona.financiador', MANAGER: 'persona.gestor' };

function Nome({ atual, aoSalvar }: { atual: string; aoSalvar: (n: string) => void }) {
  const t = useT();
  const [nome, setNome] = useState(atual); const [erro, setErro] = useState<string | null>(null);
  const [estado, setEstado] = useState<{ fase: 'editar' | 'salvando' | 'salvo' } | { fase: 'falha'; falha: Falha }>({ fase: 'editar' });
  const ocupado = useRef(false);
  async function salvar(e: FormEvent) {
    e.preventDefault();
    if (ocupado.current) return;
    if (!nomeValido(nome)) { setErro(t('entrada.nomeInvalido')); document.getElementById('conta-nome')?.focus(); return; }
    setErro(null); ocupado.current = true; setEstado({ fase: 'salvando' });
    try {
      const r = await apiClient.put('/auth/profile', { name: nome.trim() });
      const salvo = r.data?.data?.name;
      if (typeof salvo !== 'string') throw new Error('Unexpected answer from PUT /auth/profile');
      aoSalvar(salvo); setNome(salvo); setEstado({ fase: 'salvo' });
    } catch (err) { const f = lerFalha(err); registrarSeInesperada('Updating the profile', err, f); setEstado({ fase: 'falha', falha: f }); }
    finally { ocupado.current = false; }
  }
  return (
    <Cartao className="c-6" titulo={t('conta.nomeTitulo')}>
      <form className="pilha" onSubmit={salvar} noValidate aria-label={t('conta.nomeTitulo')}>
        <Campo id="conta-nome" rotulo={t('entrada.nome')} value={nome} onChange={e => { setNome(e.target.value); setEstado({ fase: 'editar' }); }} erro={erro} autoComplete="name" maxLength={100} />
        {estado.fase === 'salvo' && <AvisoInline tipo="ok" titulo={t('conta.nomeSalvo')} />}
        {estado.fase === 'falha' && <MensagemFalha falha={estado.falha} mapa={{}} padrao={estado.falha.status === 400 ? 'conta.falha.nome' : 'conta.falha.erro'} />}
        <div className="form-acoes"><Botao type="submit" ocupado={estado.fase === 'salvando'} disabled={estado.fase === 'salvando' || nome.trim() === atual}>{t('conta.salvar')}</Botao></div>
      </form>
    </Cartao>
  );
}

function Senha() {
  const t = useT();
  const [atual, setAtual] = useState(''); const [nova, setNova] = useState(''); const [confirmar, setConfirmar] = useState('');
  const [erros, setErros] = useState<{ atual?: string; nova?: string; confirmar?: string }>({});
  const [estado, setEstado] = useState<{ fase: 'editar' | 'salvando' | 'salvo' } | { fase: 'falha'; falha: Falha }>({ fase: 'editar' });
  const ocupado = useRef(false);
  async function salvar(e: FormEvent) {
    e.preventDefault();
    if (ocupado.current) return;
    const n: typeof erros = {};
    if (atual.length === 0) n.atual = t('entrada.senhaVazia');
    const falta = textoFaltas(t, nova); if (falta) n.nova = falta;
    else if (nova === atual) n.nova = t('conta.erro.mesmaSenha');
    if (confirmar !== nova) n.confirmar = t('entrada.confirmarDiferente');
    setErros(n);
    const primeiro = (['atual', 'nova', 'confirmar'] as const).find(k => n[k]);
    if (primeiro) { document.getElementById(`conta-senha-${primeiro}`)?.focus(); return; }
    ocupado.current = true; setEstado({ fase: 'salvando' });
    try {
      const r = await apiClient.post('/auth/change-password', { currentPassword: atual, newPassword: nova, confirmPassword: confirmar });
      // The change ends every earlier session, this one included: keep it with the tokens the answer carries
      const novos = r?.data?.data;
      if (typeof novos?.token === 'string') storeSessionTokens(novos.token);
      setAtual(''); setNova(''); setConfirmar(''); setEstado({ fase: 'salvo' });
    } catch (err) {
      const f = lerFalha(err); registrarSeInesperada('Changing the password', err, f);
      // 400 from the service is the wrong current password; the form keeps nothing typed
      if (f.status === 400) { setAtual(''); document.getElementById('conta-senha-atual')?.focus(); }
      setEstado({ fase: 'falha', falha: f });
    } finally { ocupado.current = false; }
  }
  return (
    <Cartao className="c-6" titulo={t('conta.senhaTitulo')}>
      <form className="pilha" onSubmit={salvar} noValidate aria-label={t('conta.senhaTitulo')}>
        <CampoSenha id="conta-senha-atual" rotulo={t('conta.senhaAtual')} valor={atual} aoMudar={setAtual} erro={erros.atual} autoComplete="current-password" />
        <CampoSenha id="conta-senha-nova" rotulo={t('conta.senhaNova')} valor={nova} aoMudar={setNova} erro={erros.nova} ajuda={t('entrada.senhaRegra')} autoComplete="new-password" />
        <CampoSenha id="conta-senha-confirmar" rotulo={t('entrada.confirmar')} valor={confirmar} aoMudar={setConfirmar} erro={erros.confirmar} autoComplete="new-password" />
        {estado.fase === 'salvo' && <AvisoInline tipo="ok" titulo={t('conta.senhaSalva')} />}
        {estado.fase === 'falha' && <MensagemFalha falha={estado.falha} mapa={{}} padrao={estado.falha.status === 400 ? 'conta.falha.senha' : 'conta.falha.erro'} />}
        <div className="form-acoes"><Botao type="submit" ocupado={estado.fase === 'salvando'} disabled={estado.fase === 'salvando'}>{t('conta.trocarSenha')}</Botao></div>
      </form>
    </Cartao>
  );
}

export function Conta() {
  const t = useT(); const { updateUserName } = useAuth();
  const [perfil, setPerfil] = useState<{ tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'pronto'; p: Perfil }>({ tipo: 'carregando' });
  const carregar = useCallback(async () => {
    setPerfil({ tipo: 'carregando' });
    try {
      const d = (await apiClient.get('/auth/profile')).data?.data;
      if (typeof d?.email !== 'string' || typeof d?.name !== 'string' || typeof d?.role !== 'string') throw new Error('Unexpected answer from GET /auth/profile');
      setPerfil({ tipo: 'pronto', p: d });
    } catch (e) { console.error('Loading the profile failed:', e); setPerfil({ tipo: 'erro' }); }
  }, []);
  useEffect(() => { void carregar(); }, [carregar]);
  let corpo;
  if (perfil.tipo === 'carregando') corpo = <div className="c-12" role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={4} /></div>;
  else if (perfil.tipo === 'erro') corpo = <div className="c-12"><ErroV2 titulo={t('conta.erroTitulo')} texto={t('acordos.erroTexto')} acao={<Botao onClick={() => void carregar()}>{t('acordos.tentarDeNovo')}</Botao>} /></div>;
  else {
    const p = perfil.p;
    corpo = (
      <>
        <Cartao className="c-12" titulo={t('conta.dadosTitulo')}>
          <dl className="gestor-doc">
            <div className="par"><dt>{t('campo.email')}</dt><dd>{p.email}</dd></div>
            <div className="par"><dt>{t('shell.papel')}</dt><dd>{PERSONA[p.role] ? t(PERSONA[p.role]) : p.role}</dd></div>
            <div className="par"><dt>{t('conta.carteira')}</dt><dd>{p.address ? <><Hash valor={p.address} rotulo={t('conta.carteira')} curto={false} /> <span className="pequeno secundario">{t(p.addressVerified ? 'conta.verificada' : 'conta.naoVerificada')}</span></> : <span className="secundario">{t('conta.semCarteira')}</span>}</dd></div>
          </dl>
          <p className="pequeno secundario">{t('conta.carteiraTexto')}</p>
        </Cartao>
        <Nome atual={p.name} aoSalvar={n => { updateUserName(n); setPerfil({ tipo: 'pronto', p: { ...p, name: n } }); }} />
        <Senha />
      </>
    );
  }
  return (
    <div className="pagina">
      <header className="pagina-cab">
        <h1>{t('conta.titulo')}</h1>
        <p className="lead">{t('conta.lead')}</p>
      </header>
      <div className="grade">{corpo}</div>
    </div>
  );
}
