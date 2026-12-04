/* Deposit flow. The person types HBAR; the amount becomes an exact tinybar string; the backend
 * prepares the call after checking the chain; the wallet signs and sends it; the backend records it
 * after reading the ledger. No step shows a hash the wallet or the ledger did not give, and success
 * is shown only once the backend has recorded the deposit. No key is asked for or handled here. */
import { ErroV2 } from '../app/ErroV2';
import './telas.css';
import './financiador.css';
import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Botao, Campo, Cartao, ConexaoCarteira, Esqueleto, EstadoVisual, Hash, Icone, PassosTransacao, Progresso, Seletor, encurtar, useT, type Chave, type PassoTx } from '../ds';
import { useAuth } from '../../contexts/AuthContext';
import { useCarteira } from '../app/carteira';
import { elegiveis, usePainelFinanciador, type LinhaFinanciador } from '../dados/financiador';
import { pendentes, TENTATIVAS_REGISTRO, type Dependencias, type FalhaCarteira, type FalhaPreparo, type Pendente } from '../dados/deposito';
import { hbarParaTinybar } from '../dados/unidades';
import { formatarHbar } from '../dados/hbar';
import { useDeposito, useDependenciasCarteira, type EstadoDeposito } from '../dados/useDeposito';
import { Hbar, SoFinanciador, dataHora, rotuloAcordo } from './financiadorComum';

const FALHA_PREPARO: Record<FalhaPreparo, [Chave, Chave]> = {
  naoFinanciador: ['dep.falha.naoFinanciadorTitulo', 'dep.falha.naoFinanciadorTexto'],
  inativo: ['dep.falha.inativoTitulo', 'dep.falha.inativoTexto'],
  semEndereco: ['dep.falha.semEnderecoTitulo', 'dep.falha.semEnderecoTexto'],
  naoVinculado: ['dep.falha.naoVinculadoTitulo', 'dep.falha.naoVinculadoTexto'],
  naoEncontrado: ['dep.falha.naoEncontradoTitulo', 'dep.falha.naoEncontradoTexto'],
  valorInvalido: ['dep.falha.valorInvalidoTitulo', 'dep.falha.valorInvalidoTexto'],
  respostaInvalida: ['dep.falha.respostaInvalidaTitulo', 'dep.falha.respostaInvalidaTexto'],
  erro: ['dep.falha.erroTitulo', 'dep.falha.erroTexto'],
};
const FALHA_CARTEIRA: Record<FalhaCarteira, [Chave, Chave]> = {
  recusada: ['deposito.recusouTitulo', 'deposito.recusouTexto'],
  redeErrada: ['dep.carteira.redeErradaTitulo', 'dep.carteira.redeErradaTexto'],
  semSaldo: ['dep.carteira.semSaldoTitulo', 'dep.carteira.semSaldoTexto'],
  contaDiferente: ['dep.carteira.contaDiferenteTitulo', 'dep.carteira.contaDiferenteTexto'],
  incerta: ['dep.carteira.incertaTitulo', 'dep.carteira.incertaTexto'],
};

const ETAPAS = ['deposito.passo1', 'deposito.passo2', 'deposito.passo3', 'deposito.passo4'] as const;
// Position of each phase in the four-step flow, and whether it ended in a failure.
function etapaDe(e: EstadoDeposito): { i: number; falha: boolean; fim: boolean } {
  switch (e.fase) {
    case 'editar': case 'preparando': return { i: 0, falha: false, fim: false };
    case 'falhaPreparo': return { i: 1, falha: true, fim: false };
    case 'revisar': return { i: 1, falha: false, fim: false };
    case 'assinando': return { i: 2, falha: false, fim: false };
    case 'falhaCarteira': return { i: 2, falha: true, fim: false };
    case 'registrado': case 'jaRegistrado': return { i: 3, falha: false, fim: true };
    case 'revertida': case 'recusadaServidor': return { i: 3, falha: true, fim: false };
    default: return { i: 3, falha: false, fim: false };
  }
}

function Aviso({ tipo = 'alerta', titulo, children }: { tipo?: 'alerta' | 'ok'; titulo: string; children?: ReactNode }) {
  return (
    <div className={`aviso-inline ${tipo === 'ok' ? 'ok' : ''}`} role={tipo === 'ok' ? 'status' : 'alert'}>
      <Icone id={tipo === 'ok' ? 'aprovado' : 'alerta'} tamanho={20} animarEm="montar" />
      <div><strong>{titulo}</strong>{children && <div className="pequeno">{children}</div>}</div>
    </div>
  );
}

function Formulario({ opcoes, sel, aoSelecionar, aoEnviar, ocupado, inicial }: { opcoes: LinhaFinanciador[]; sel: string; aoSelecionar: (id: string) => void; aoEnviar: (l: LinhaFinanciador, tinybar: string, texto: string) => void; ocupado: boolean; inicial?: string }) {
  const t = useT();
  const [texto, setTexto] = useState(inicial ?? '');
  const [tocado, setTocado] = useState(false);
  const linha = opcoes.find(o => String(o.acordo.id) === sel) ?? opcoes[0];
  const leitura = hbarParaTinybar(texto, t.idioma);
  const periodo = linha.saldo.tipo === 'pronto' ? linha.saldo.saldo.periodAmount : null;
  const periodos = leitura.ok && periodo && /^[1-9]\d*$/.test(periodo) ? (BigInt(leitura.tinybar) / BigInt(periodo)).toString() : null;
  const erro = tocado && !leitura.ok ? t(`dep.valorErro.${leitura.erro}` as Chave) : null;
  const enviar = (e: FormEvent) => {
    e.preventDefault(); setTocado(true);
    if (leitura.ok && !ocupado) aoEnviar(linha, leitura.tinybar, texto);
  };
  const milhar = (v: string) => v.replace(/\B(?=(\d{3})+(?!\d))/g, t.idioma === 'en' ? ',' : '.');
  return (
    <form className="pilha" onSubmit={enviar} noValidate>
      <h2 className="cartao-tit">{t('deposito.passo1')}</h2>
      <Seletor rotulo={t('deposito.acordo')} valor={String(linha.acordo.id)} aoMudar={aoSelecionar}
        opcoes={opcoes.map(o => ({ valor: String(o.acordo.id), rotulo: rotuloAcordo(o.acordo), descricao: o.acordo.producer_name }))} />
      <Campo rotulo={t('deposito.valor')} inputMode="decimal" autoComplete="off" value={texto} mono sufixo="HBAR" erro={erro}
        onChange={e => setTexto(e.target.value)} onBlur={() => setTocado(true)}
        ajuda={<>{t('deposito.valorAjuda')}{leitura.ok && <><br /><span className="mono">{t('dep.tinybar', { v: milhar(leitura.tinybar) })}</span>
          {periodos !== null && periodo && <> · {t('dep.cobre', { n: periodos, valor: formatarHbar(periodo, t.idioma) ?? '—' })}</>}</>}</>} />
      <div className="linha"><Botao type="submit" icone="deposito" ocupado={ocupado} disabled={ocupado}>{t('comum.continuar')}</Botao></div>
      {ocupado && <p className="pequeno secundario" role="status">{t('dep.preparando')}</p>}
    </form>
  );
}

function Revisao({ estado, aoAssinar, aoVoltar }: { estado: Extract<EstadoDeposito, { fase: 'revisar' }>; aoAssinar: () => void; aoVoltar: () => void }) {
  const t = useT(); const carteira = useCarteira();
  const { chamada, pedido } = estado;
  const mesmaConta = !!carteira.endereco && carteira.endereco.toLowerCase() === chamada.signer.toLowerCase();
  const pronta = carteira.estado === 'conectada' && mesmaConta;
  return (
    <div className="pilha">
      <h2 className="cartao-tit">{t('deposito.passo2')}</h2>
      <dl className="dl">
        <dt>{t('deposito.acordo')}</dt><dd>#{pedido.onchainId}</dd>
        <dt>{t('comum.valor')}</dt><dd className="num"><Hbar tinybar={chamada.payableTinybar} /> · <span className="mono">{t('dep.tinybar', { v: chamada.payableTinybar })}</span></dd>
        <dt>{t('deposito.contrato')}</dt><dd><Hash valor={chamada.contract} rotulo={t('deposito.contrato')} /></dd>
        <dt>{t('deposito.chamada')}</dt><dd className="mono">deposit({pedido.onchainId})</dd>
        <dt>{t('deposito.rede')}</dt><dd>{t('dep.redeTexto')}</dd>
        <dt>{t('deposito.de')}</dt><dd><Hash valor={chamada.signer} rotulo={t('deposito.de')} /></dd>
      </dl>
      <p className="nota-seguranca pequeno"><Icone id="seguranca" tamanho={16} />{t('deposito.semChave')}</p>
      {carteira.estado !== 'conectada' && (
        <div className="pilha-2">
          <p className="pequeno">{t('dep.conectarTexto')}</p>
          <ConexaoCarteira estado={carteira.estado} conta={carteira.endereco ? encurtar(carteira.endereco) : undefined} aoConectar={carteira.conectar} aoDesconectar={carteira.desconectar} aoTrocarRede={carteira.trocarRede} />
        </div>
      )}
      {carteira.estado === 'conectada' && !mesmaConta && (
        <p className="aviso-inline pequeno" role="alert"><Icone id="alerta" tamanho={16} /><span>{t('dep.contaDiferente', { carteira: encurtar(carteira.endereco ?? ''), conta: encurtar(chamada.signer) })}</span></p>
      )}
      <div className="linha">
        <Botao variante="secundario" onClick={aoVoltar}>{t('comum.voltar')}</Botao>
        <Botao icone="assinatura" disabled={!pronta} onClick={aoAssinar}>{t('deposito.assinar')}</Botao>
      </div>
    </div>
  );
}

function Acompanhar({ estado, aoVerificar, aoRecomecar }: { estado: EstadoDeposito; aoVerificar: (p: Pendente) => void; aoRecomecar: () => void }) {
  const t = useT(); const { user } = useAuth();
  const hash = 'hash' in estado ? estado.hash : null;
  const enviada = hash !== null;
  const confirmada = estado.fase === 'registrando' || estado.fase === 'registrado' || estado.fase === 'jaRegistrado' || estado.fase === 'indefinido' || estado.fase === 'recusadaServidor';
  const registrada = estado.fase === 'registrado' || estado.fase === 'jaRegistrado';
  const passos: PassoTx[] = [
    { rotulo: t('deposito.enviada'), estado: enviada ? 'feito' : estado.fase === 'falhaCarteira' ? 'falha' : 'atual' },
    { rotulo: t('deposito.confirmada'), estado: estado.fase === 'revertida' ? 'falha' : confirmada ? 'feito' : enviada ? 'atual' : 'futuro' },
    { rotulo: t('deposito.registrada'), estado: registrada ? 'feito' : estado.fase === 'recusadaServidor' ? 'falha' : estado.fase === 'registrando' || estado.fase === 'indefinido' ? 'atual' : 'futuro' },
  ];
  const pendente = hash && user ? pendentes.listar(String(user.id)).find(p => p.hash === hash) : undefined;
  return (
    <div className="pilha" aria-live="polite">
      <h2 className="cartao-tit">{estado.fase === 'assinando' || estado.fase === 'falhaCarteira' ? t('deposito.passo3') : t('deposito.passo4')}</h2>
      {estado.fase !== 'assinando' && estado.fase !== 'falhaCarteira' && <PassosTransacao passos={passos} rotulo={t('deposito.passo4')} />}
      {estado.fase === 'assinando' && <><Progresso rotulo={t('deposito.aguardando')} indeterminado texto={t('dep.assinandoTexto')} /><p className="pequeno secundario">{t('deposito.semChave')}</p></>}
      {estado.fase === 'falhaCarteira' && (
        <Aviso titulo={t(FALHA_CARTEIRA[estado.motivo][0])}>{t(FALHA_CARTEIRA[estado.motivo][1])}</Aviso>
      )}
      {estado.fase === 'aguardandoRede' && <Progresso rotulo={t('dep.aguardandoRede')} indeterminado />}
      {estado.fase === 'registrando' && <Progresso rotulo={t('dep.registrando', { n: estado.tentativa, max: TENTATIVAS_REGISTRO })} valor={estado.tentativa} max={TENTATIVAS_REGISTRO} />}
      {hash && (
        <div className="pilha-2"><span className="pequeno secundario">{t('dep.hashEnviado')}</span><Hash valor={hash} rotulo={t('dep.hashEnviado')} curto={false} /></div>
      )}
      {'guardado' in estado && !estado.guardado && <p className="pequeno" role="alert">{t('dep.naoGuardado')}</p>}
      {estado.fase === 'registrado' && (
        <Aviso tipo="ok" titulo={t('dep.registradoTitulo')}>
          <p>{t('dep.registradoTexto')}</p>
          <dl className="dl">
            <dt>{t('dep.valorRegistrado')}</dt><dd className="num"><Hbar tinybar={estado.resultado.amount} /></dd>
            <dt>{t('dep.idHedera')}</dt><dd className="mono">{estado.resultado.transactionId}</dd>
            {estado.resultado.transactionHash && <><dt>{t('dep.hashRegistro')}</dt><dd><Hash valor={estado.resultado.transactionHash} rotulo={t('dep.hashRegistro')} /></dd></>}
          </dl>
          {estado.resultado.amount !== estado.esperadoTinybar && (
            <p role="alert">{t('dep.divergencia', { lido: formatarHbar(estado.resultado.amount, t.idioma) ?? '—', pedido: formatarHbar(estado.esperadoTinybar, t.idioma) ?? '—' })}</p>
          )}
        </Aviso>
      )}
      {estado.fase === 'jaRegistrado' && <Aviso tipo="ok" titulo={t('dep.jaRegistradoTitulo')}>{t('dep.jaRegistradoTexto')}{estado.transactionId && <> · <span className="mono">{estado.transactionId}</span></>}</Aviso>}
      {estado.fase === 'revertida' && <Aviso titulo={t('dep.revertidaTitulo')}>{t('dep.revertidaTexto')}{estado.ledgerStatus && <><br /><span className="mono">{t('dep.statusRede', { s: estado.ledgerStatus })}</span></>}</Aviso>}
      {estado.fase === 'indefinido' && <Aviso titulo={t('dep.indefinidoTitulo')}>{t('dep.indefinidoTexto')} {estado.guardado && t('dep.indefinidoGuardado')}</Aviso>}
      {estado.fase === 'recusadaServidor' && (() => {
        const k = estado.porque === 'naoDeposito' ? 'naoDeposito' : estado.porque === 'outraConta' ? 'outraConta' : 'erro';
        // Only claim the sending is kept when the browser actually stored it.
        const texto = k === 'erro' && !estado.guardado ? 'dep.servidor.erroTextoNaoGuardado' : `dep.servidor.${k}Texto`;
        return <Aviso titulo={t(`dep.servidor.${k}Titulo` as Chave)}>{t(texto as Chave)}</Aviso>;
      })()}
      <div className="linha">
        {pendente && (estado.fase === 'indefinido' || (estado.fase === 'recusadaServidor' && estado.porque === 'erro')) && (
          <Botao icone="ciclo" onClick={() => aoVerificar(pendente)}>{t('dep.verificar')}</Botao>
        )}
        {(estado.fase === 'falhaCarteira' || estado.fase === 'registrado' || estado.fase === 'jaRegistrado' || estado.fase === 'revertida' || estado.fase === 'recusadaServidor' || estado.fase === 'indefinido') && (
          <Botao variante="secundario" onClick={aoRecomecar}>{estado.fase === 'falhaCarteira' ? t('comum.voltar') : t('deposito.recomecar')}</Botao>
        )}
      </div>
    </div>
  );
}

function Pendentes({ lista, aoVerificar, ocupado }: { lista: Pendente[]; aoVerificar: (p: Pendente) => void; ocupado: boolean }) {
  const t = useT();
  if (lista.length === 0) return null;
  return (
    <Cartao className="c-12" titulo={t('dep.pendentesTitulo')}>
      <ul className="pendentes">
        {lista.map(p => (
          <li key={p.hash}>
            <span className="pequeno">{t('dep.pendenteItem', { id: p.onchainId, valor: formatarHbar(p.tinybar, t.idioma) ?? '—', data: dataHora(p.enviadoEm, t.idioma) })}</span>
            <Hash valor={p.hash} rotulo={t('dep.hashEnviado')} />
            <Botao tamanho="p" variante="secundario" icone="ciclo" disabled={ocupado} onClick={() => aoVerificar(p)}>{t('dep.verificar')}</Botao>
          </li>
        ))}
      </ul>
    </Cartao>
  );
}

export function FluxoDeposito({ deps }: { deps: Dependencias }) {
  const t = useT(); const { user } = useAuth();
  const usuario = String(user?.id ?? '');
  const conta = user?.address && /^0x[0-9a-fA-F]{40}$/.test(user.address) ? user.address : undefined;
  const painel = usePainelFinanciador(conta);
  const { estado, preparar, assinar, reconciliar, voltar } = useDeposito(usuario, deps);
  const [rascunho, setRascunho] = useState<string | undefined>();
  const [selId, setSelId] = useState('');
  // Read again on every change of phase (an entry is added on sending, removed on recording), in the
  // same render as the phase, so the list never lags behind it.
  const lista = useMemo(() => pendentes.listar(usuario), [estado, usuario]); // eslint-disable-line react-hooks/exhaustive-deps
  const opcoes = useMemo(() => (painel.situacao.tipo === 'pronto' && conta ? elegiveis(painel.situacao.linhas, conta) : []), [painel.situacao, conta]);
  const ocupadoFluxo = estado.fase === 'preparando' || estado.fase === 'assinando' || estado.fase === 'aguardandoRede' || estado.fase === 'registrando';
  const pos = etapaDe(estado);
  const passos: PassoTx[] = ETAPAS.map((k, i) => ({ rotulo: t(k), estado: i < pos.i || (pos.fim && i === pos.i) ? 'feito' : i === pos.i ? (pos.falha ? 'falha' : 'atual') : 'futuro' }));
  const idAtual = 'pedido' in estado && estado.pedido ? String(estado.pedido.acordoId) : selId;
  const selecionada = opcoes.find(o => String(o.acordo.id) === idAtual) ?? (estado.fase === 'editar' || estado.fase === 'preparando' ? opcoes[0] : undefined);

  let principal: ReactNode;
  if (painel.situacao.tipo === 'semConta') principal = <EstadoVisual tipo="vazio" icone="carteira" titulo={t('fin.semContaTitulo')} texto={t('fin.semContaTexto')} />;
  else if (painel.situacao.tipo === 'carregando') principal = <div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={4} /></div>;
  else if (painel.situacao.tipo === 'erro') principal = <ErroV2 titulo={t('fin.erroTitulo')} texto={t('fin.erroTexto')} acao={<Botao onClick={() => void painel.recarregar()}>{t('acordos.tentarDeNovo')}</Botao>} />;
  else if (estado.fase === 'editar' || estado.fase === 'preparando') {
    principal = opcoes.length === 0
      ? <EstadoVisual tipo="vazio" icone="escrow" titulo={t('dep.semElegiveisTitulo')} texto={t('dep.semElegiveisTexto')} acao={<Link to="/v2/financiador">{t('fin.titulo')}</Link>} />
      : <Formulario opcoes={opcoes} sel={selId} aoSelecionar={setSelId} ocupado={estado.fase === 'preparando'} inicial={rascunho}
          aoEnviar={(l, tinybar, texto) => { setRascunho(texto); void preparar({ acordoId: l.acordo.id, onchainId: l.acordo.blockchain_id!, tinybar, conta: conta! }); }} />;
  } else if (estado.fase === 'falhaPreparo') {
    const [ti, tx] = FALHA_PREPARO[estado.motivo];
    principal = <div className="pilha"><Aviso titulo={t(ti)}>{t(tx)}</Aviso><div className="linha"><Botao variante="secundario" onClick={voltar}>{t('comum.voltar')}</Botao></div></div>;
  } else if (estado.fase === 'revisar') {
    principal = <Revisao estado={estado} aoAssinar={() => void assinar()} aoVoltar={voltar} />;
  } else {
    principal = <Acompanhar estado={estado} aoVerificar={p => void reconciliar(p)} aoRecomecar={() => { setRascunho(undefined); voltar(); void painel.recarregar(); }} />;
  }

  return (
    <div className="pagina deposito">
      <header className="pagina-cab">
        <Link className="voltar pequeno" to="/v2/financiador">{t('fin.titulo')}</Link>
        <h1>{t('dep.titulo')}</h1>
        <p className="lead">{t('dep.lead')}</p>
        <div className="linha"><span className="rotulo-dado real">{t('comum.testnet')}</span><span className="pequeno secundario">{t('dep.redeTexto')}</span></div>
      </header>
      <PassosTransacao passos={passos} rotulo={t('dep.titulo')} />
      <div className="grade">
        <Pendentes lista={lista} ocupado={ocupadoFluxo} aoVerificar={p => void reconciliar(p)} />
        <Cartao vidro className="c-7" semEntrada>{principal}</Cartao>
        {selecionada && selecionada.saldo.tipo === 'pronto' && (
          <Cartao className="c-5 cola" titulo={`${t('deposito.acordo')} ${rotuloAcordo(selecionada.acordo)}`} semEntrada>
            <dl className="dl">
              <dt>{t('comum.depositado')}</dt><dd className="num"><Hbar tinybar={selecionada.saldo.saldo.deposited} /></dd>
              <dt>{t('comum.saldoLivre')}</dt><dd className="num"><Hbar tinybar={selecionada.saldo.saldo.free} /></dd>
              <dt>{t('comum.valorPeriodo')}</dt><dd className="num"><Hbar tinybar={selecionada.saldo.saldo.periodAmount} /></dd>
              <dt>{t('comum.limiar')}</dt><dd>{selecionada.saldo.saldo.scoreThreshold}</dd>
            </dl>
            <p className="mini secundario">{t('saldo.fonte', { hora: dataHora(selecionada.saldo.saldo.readAt, t.idioma) })}</p>
          </Cartao>
        )}
      </div>
    </div>
  );
}

function ComCarteira() {
  const deps = useDependenciasCarteira();
  return <FluxoDeposito deps={deps} />;
}

export function Depositar() {
  return <SoFinanciador><ComCarteira /></SoFinanciador>;
}
