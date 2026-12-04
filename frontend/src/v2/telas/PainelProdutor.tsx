/* Producer dashboard (read only): the producer's own agreements and, for the chosen one, the
 * payouts (released by the contract, pending withdrawal), the on-chain state of each period, the
 * station measurements and the certificates of released payments. Every number has a source in
 * the backend or the contract; without one, an explicit empty or error state is shown. */
import { ErroV2 } from '../app/ErroV2';
import './telas.css';
import './produtor.css';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Botao, Cartao, Esqueleto, EstadoVisual, Hash, LinhaDoTempoAcordo, SeloEstado, Seletor, SerieTemporal, Tabela,
  ESTADOS, encurtar, fmtNum, useT, type Chave,
} from '../ds';
import { useAuth } from '../../contexts/AuthContext';
import { SemAcesso } from '../app/SemAcesso';
import { Saque } from './Saque';
import { useAcordos, type AcordoApi } from '../dados/acordos';
import { useSaldo } from '../dados/detalhe';
import { formatarHbar } from '../dados/hbar';
import {
  agruparMedicoes, dominioDe, montarLinhas, pagamentoLiberado, useCertificados, useMedicoes, usePagamentos, usePeriodosOnchain,
  type ItemCertificado, type LinhaPeriodo, type SituacaoPagamentos, type SituacaoPeriodos,
} from '../dados/produtor';

const vinculado = (a: AcordoApi) => a.blockchain_id != null;

function Hbar({ tinybar }: { tinybar: string }) {
  const t = useT(); const v = formatarHbar(tinybar, t.idioma);
  return v == null ? <>—</> : <>{v}{' '}<small>HBAR</small></>;
}

const Carregando = ({ linhas = 3 }: { linhas?: number }) => {
  const t = useT();
  return <div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={linhas} /></div>;
};

const hora = (iso: string, idioma: 'pt' | 'en') => new Date(iso).toLocaleString(idioma === 'en' ? 'en-GB' : 'pt-BR', { dateStyle: 'short', timeStyle: 'long' });
const data = (iso: string, idioma: 'pt' | 'en') => new Date(iso).toLocaleDateString(idioma === 'en' ? 'en-GB' : 'pt-BR', { timeZone: 'UTC' });

// States of the period read that are not a ready answer, shared by the cards that depend on it.
function EstadoPeriodos({ situacao, recarregar }: { situacao: Exclude<SituacaoPeriodos, { tipo: 'pronto' }>; recarregar: () => void }) {
  const t = useT();
  switch (situacao.tipo) {
    case 'carregando': return <Carregando />;
    case 'naoVinculado': return <EstadoVisual tipo="vazio" titulo={t('saldo.naoVinculadoTitulo')} texto={t('painelProd.periodosNaoVinculadoTexto')} />;
    case 'semPermissao': return <ErroV2 titulo={t('saldo.semPermissaoTitulo')} texto={t('saldo.semPermissaoTexto')} />;
    case 'naoEncontrado': return <ErroV2 titulo={t('saldo.naoEncontradoTitulo')} texto={t('saldo.naoEncontradoTexto')} />;
    case 'indisponivel': return <EstadoVisual tipo="vazio" titulo={t('painelProd.periodosIndisponivelTitulo')} texto={t('painelProd.periodosIndisponivelTexto')} />;
    default: return <ErroV2 titulo={t('painelProd.periodosErroTitulo')} texto={t('painelProd.periodosErroTexto')} acao={<Botao onClick={recarregar}>{t('acordos.tentarDeNovo')}</Botao>} />;
  }
}

function Recebimentos({ acordo, periodos, recarregarPeriodos }: { acordo: AcordoApi; periodos: SituacaoPeriodos; recarregarPeriodos: () => void }) {
  const t = useT();
  const { situacao: saldo, recarregar } = useSaldo(acordo.id, vinculado(acordo));
  let liberado: ReactNode;
  if (!vinculado(acordo) || saldo.tipo === 'naoVinculado') liberado = <EstadoVisual tipo="vazio" titulo={t('saldo.naoVinculadoTitulo')} texto={t('saldo.naoVinculadoTexto')} />;
  else if (saldo.tipo === 'carregando') liberado = <Carregando linhas={2} />;
  else if (saldo.tipo === 'semPermissao') liberado = <ErroV2 titulo={t('saldo.semPermissaoTitulo')} texto={t('saldo.semPermissaoTexto')} />;
  else if (saldo.tipo === 'naoEncontrado') liberado = <ErroV2 titulo={t('saldo.naoEncontradoTitulo')} texto={t('saldo.naoEncontradoTexto')} />;
  else if (saldo.tipo === 'indisponivel') liberado = <EstadoVisual tipo="vazio" titulo={t('saldo.indisponivelTitulo')} texto={t('saldo.indisponivelTexto')} />;
  else if (saldo.tipo === 'erro') liberado = <ErroV2 titulo={t('saldo.erroTitulo')} texto={t('saldo.erroTexto')} acao={<Botao onClick={() => void recarregar()}>{t('acordos.tentarDeNovo')}</Botao>} />;
  else {
    const s = saldo.saldo;
    const lista = periodos.tipo === 'pronto' ? periodos.dados.periods : null;
    // A truncated list is not the agreement's whole history, so the count says which periods it covers
    const rotuloContagem = periodos.tipo === 'pronto' && periodos.dados.truncated
      ? t('painelProd.periodosLiberadosRecentes', { n: periodos.dados.periods.length }) : t('painelProd.periodosLiberados');
    liberado = (
      <>
        <dl className="saldos prod-saldos">
          <div className="destaque"><dt>{t('painelProd.liberadoContrato')}</dt><dd><Hbar tinybar={s.released} /></dd></div>
          <div><dt>{t('comum.valorPeriodo')}</dt><dd><Hbar tinybar={s.periodAmount} /></dd></div>
          {lista && (
            <div><dt>{rotuloContagem}</dt>
              <dd>{t('painelProd.nDeTotal', { n: lista.filter(p => p.state === 'Released').length, total: lista.length })}</dd></div>
          )}
        </dl>
        <p className="fonte-saldo pequeno secundario">{t('painelProd.liberadoNota')} {t('saldo.fonte', { hora: hora(s.readAt, t.idioma) })}</p>
      </>
    );
  }

  let pendente: ReactNode;
  if (periodos.tipo !== 'pronto') pendente = <EstadoPeriodos situacao={periodos} recarregar={recarregarPeriodos} />;
  else {
    const p = periodos.dados.pendingWithdrawal;
    // The contract pays its own producer address; a different stored address is said, never hidden
    const aviso = p.matchesRegistered ? null : (
      <p className="pequeno prod-aviso" role="alert">{t('painelProd.saqueOutroEndereco', { endereco: encurtar(p.address), cadastrado: encurtar(acordo.producer_address) })}</p>
    );
    if (p.amount === '0') pendente = <div className="pilha" style={{ gap: 6 }}><p className="pequeno">{t('painelProd.semSaque', { endereco: encurtar(p.address) })}</p>{aviso}</div>;
    else pendente = (
      <div className="pilha" style={{ gap: 6 }}>
        <p className="valor-grande prod-valor"><Hbar tinybar={p.amount} /></p>
        <p className="pequeno secundario">{t('painelProd.saqueNota', { endereco: encurtar(p.address) })}</p>
        {aviso}
        {/* Only the address the contract pays can withdraw, and only from its own wallet */}
        {p.matchesRegistered && <Saque aoTerminar={recarregarPeriodos} />}
      </div>
    );
  }

  return (
    <>
      <Cartao className="c-8" titulo={t('painelProd.recebimentos')}>{liberado}</Cartao>
      <Cartao className="c-4" titulo={t('painelProd.saquePendente')}>{pendente}</Cartao>
    </>
  );
}

function Legenda() {
  const t = useT();
  return (
    <details className="prod-legenda">
      <summary>{t('painelProd.legenda')}</summary>
      <dl>
        {ESTADOS.map(e => (
          <div key={e}><dt><SeloEstado estado={e} /></dt><dd className="pequeno">{t(`painelProd.estadoDesc.${e}` as Chave)}</dd></div>
        ))}
      </dl>
    </details>
  );
}

function Periodos({ acordo, periodos, pags, recarregar, recarregarPags }: {
  acordo: AcordoApi; periodos: SituacaoPeriodos; pags: SituacaoPagamentos; recarregar: () => void; recarregarPags: () => void;
}) {
  const t = useT();
  // Without the payments the states still come from the contract; the payment column stays empty
  const linhas = useMemo(() => (periodos.tipo === 'pronto' && pags.tipo !== 'carregando'
    ? montarLinhas(periodos.dados.periods, pags.tipo === 'pronto' ? pags.pagamentos : [], t.idioma) : null), [periodos, pags, t.idioma]);
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => { setSel(linhas?.[linhas.length - 1]?.chave ?? null); }, [linhas]);

  let corpo: ReactNode;
  if (periodos.tipo !== 'pronto') corpo = <EstadoPeriodos situacao={periodos} recarregar={recarregar} />;
  else if (!linhas) corpo = <Carregando />;
  else if (linhas.length === 0) corpo = <EstadoVisual tipo="vazio" titulo={t('painelProd.semPeriodosTitulo')} texto={t('painelProd.semPeriodosTexto')} />;
  else {
    const atual = sel ?? linhas[linhas.length - 1].chave;
    const valor = (l: LinhaPeriodo) => (l.estado === 'Released' && l.pagamento && pagamentoLiberado(l.pagamento)
      ? <span className="num"><Hbar tinybar={l.pagamento.amount} /></span> : '—');
    corpo = (
      <>
        <LinhaDoTempoAcordo rotulo={`${t('painelProd.periodosTitulo')} · ${t('detalhe.titulo')} #${acordo.blockchain_id}`} selecionado={atual} aoSelecionar={setSel}
          periodos={linhas.map(l => ({ id: l.chave, rotulo: l.rotulo, score: l.score, estado: l.estado }))} />
        <Tabela<LinhaPeriodo> legenda={t('painelProd.periodosTitulo')} chaveLinha={l => l.chave} linhas={linhas} selecionada={atual} aoAbrir={l => setSel(l.chave)}
          colunas={[
            { chave: 'per', titulo: t('comum.periodo'), celula: l => l.rotulo },
            { chave: 'score', titulo: t('comum.score'), celula: l => l.score ?? '—', ordenar: l => l.score ?? -1, alinhar: 'fim' },
            { chave: 'estado', titulo: t('comum.estado'), celula: l => <SeloEstado estado={l.estado} /> },
            { chave: 'prazo', titulo: t('painelProd.prazo'), celula: l => (l.prazo && l.estado === 'PendingApproval' ? hora(l.prazo, t.idioma) : '—') },
            { chave: 'valor', titulo: t('painelProd.valorLiberado'), celula: valor, alinhar: 'fim' },
            { chave: 'hash', titulo: t('comum.hashAuditoria'), celula: l => (l.auditHash ? <Hash valor={l.auditHash} rotulo={t('comum.hashAuditoria')} copiar={false} /> : '—') },
          ]} />
        <p className="pequeno secundario">
          {t('painelProd.periodosFonte', { hora: hora(periodos.dados.readAt, t.idioma) })}
          {periodos.dados.truncated && <> {t('painelProd.truncado', { n: linhas.length })}</>}
        </p>
        {pags.tipo === 'erro' && (
          <div className="linha prod-aviso" role="alert">
            <p className="pequeno">{t('painelProd.pagamentosFalhou')}</p>
            <Botao onClick={recarregarPags}>{t('acordos.tentarDeNovo')}</Botao>
          </div>
        )}
      </>
    );
  }
  return <Cartao className="c-12" titulo={t('painelProd.periodosTitulo')}>{corpo}<Legenda /></Cartao>;
}

function Medicoes({ acordo }: { acordo: AcordoApi }) {
  const t = useT();
  const { situacao, recarregar } = useMedicoes(acordo.station_code);
  const grupos = useMemo(() => (situacao.tipo === 'pronto' ? agruparMedicoes(situacao.medicoes) : []), [situacao]);
  const [escolha, setEscolha] = useState<string | null>(null);
  useEffect(() => {
    setEscolha(grupos.find(g => g.parametro === 'turbidez_UNT' && g.pontos.length > 0)?.chave ?? grupos.find(g => g.pontos.length > 0)?.chave ?? grupos[0]?.chave ?? null);
  }, [grupos]);

  let corpo: ReactNode;
  if (situacao.tipo === 'semEstacao') corpo = <EstadoVisual tipo="vazio" titulo={t('painelProd.semEstacaoTitulo')} texto={t('painelProd.semEstacaoTexto')} />;
  else if (situacao.tipo === 'carregando') corpo = <Carregando linhas={4} />;
  else if (situacao.tipo === 'erro') corpo = <ErroV2 titulo={t('painelProd.medicoesErroTitulo')} texto={t('painelProd.medicoesErroTexto')} acao={<Botao onClick={() => void recarregar()}>{t('acordos.tentarDeNovo')}</Botao>} />;
  else if (grupos.length === 0) corpo = <EstadoVisual tipo="vazio" titulo={t('painelProd.semMedicoesTitulo')} texto={t('painelProd.semMedicoesTexto', { estacao: acordo.station_code ?? '' })} />;
  else {
    const g = grupos.find(x => x.chave === escolha) ?? grupos[0];
    const fontes = [...new Set(situacao.medicoes.filter(m => `${m.parameter}|${m.unit}` === g.chave).map(m => m.source))].join(', ');
    const notas = [
      t('painelProd.medicoesNota', { fonte: fontes, n: g.pontos.length }),
      g.censuradas > 0 ? t('painelProd.censuradas', { n: g.censuradas }) : '',
      g.semValor > 0 ? t('painelProd.semValor', { n: g.semValor }) : '',
    ].filter(Boolean).join(' ');
    corpo = (
      <div className="pilha">
        <Seletor rotulo={t('painelProd.parametro')} valor={g.chave} aoMudar={setEscolha} className="prod-seletor"
          opcoes={grupos.map(x => ({ valor: x.chave, rotulo: `${x.parametro} (${x.unidade})`, descricao: t('painelProd.medicoesNoGrafico', { n: x.pontos.length }) }))} />
        {g.pontos.length > 0 ? (
          <SerieTemporal titulo={t('painelProd.serieTitulo', { parametro: g.parametro, estacao: acordo.station_code ?? '' })}
            unidade={g.unidade} dominio={dominioDe(g.pontos)} nota={notas}
            series={[{ id: g.chave, nome: g.parametro, cor: 'var(--c-acento)', pontos: g.pontos }]} />
        ) : (
          <>
            <p className="pequeno">{t('painelProd.serieVazia')}</p>
            <p className="pequeno secundario">{notas}</p>
          </>
        )}
      </div>
    );
  }
  return <Cartao className="c-12" titulo={`${t('painelProd.medicoes')}${acordo.station_code ? ` · ${acordo.station_code}` : ''}`}>{corpo}</Cartao>;
}

const STATUS_CERT = ['prepared', 'scheduled', 'minted', 'failed'] as const;

function Certificados({ pags, recarregarPags }: { pags: SituacaoPagamentos; recarregarPags: () => void }) {
  const t = useT();
  const liberados = useMemo(() => (pags.tipo === 'pronto' ? pags.pagamentos.filter(pagamentoLiberado) : null), [pags]);
  const { situacao, recarregar } = useCertificados(liberados);
  const rotuloStatus = (s: string | undefined) => (s == null ? t('painelProd.cert.nenhum')
    : (STATUS_CERT as readonly string[]).includes(s) ? t(`painelProd.cert.${s as typeof STATUS_CERT[number]}`) : s);

  let corpo: ReactNode;
  // A failed payments read is an error, never "no released payment"
  if (pags.tipo === 'erro') corpo = <ErroV2 titulo={t('painelProd.pagamentosErroTitulo')} texto={t('painelProd.pagamentosErroTexto')} acao={<Botao onClick={recarregarPags}>{t('acordos.tentarDeNovo')}</Botao>} />;
  else if (liberados == null || situacao.tipo === 'carregando') corpo = <Carregando />;
  else if (liberados.length === 0) corpo = <EstadoVisual tipo="vazio" titulo={t('painelProd.certVazioTitulo')} texto={t('painelProd.certVazioTexto')} />;
  else if (situacao.tipo === 'erro') corpo = <ErroV2 titulo={t('painelProd.certErroTitulo')} texto={t('painelProd.certErroTexto')} acao={<Botao onClick={() => void recarregar()}>{t('acordos.tentarDeNovo')}</Botao>} />;
  else {
    corpo = (
      <>
        <Tabela<ItemCertificado> legenda={t('painelProd.certificados')} chaveLinha={i => String(i.pagamento.id)} linhas={situacao.itens}
          colunas={[
            { chave: 'pag', titulo: t('cert.pagamento'), celula: (i: ItemCertificado) => `#${i.pagamento.id} · ${data(i.pagamento.created_at, t.idioma)}` },
            { chave: 'valor', titulo: t('comum.valor'), celula: (i: ItemCertificado) => <span className="num"><Hbar tinybar={i.pagamento.amount} /></span>, alinhar: 'fim' },
            { chave: 'cert', titulo: t('painelProd.certificado'), celula: (i: ItemCertificado) => rotuloStatus(i.certificado?.status) },
            { chave: 'serie', titulo: t('painelProd.serie'), celula: (i: ItemCertificado) => (i.certificado?.tokenId && i.certificado.serialNumber != null ? <span className="mono">{i.certificado.tokenId} #{i.certificado.serialNumber}</span> : '—') },
            { chave: 'mint', titulo: t('painelProd.mint'), celula: (i: ItemCertificado) => (i.certificado?.mintTransactionHash ? <Hash valor={i.certificado.mintTransactionHash} rotulo={t('painelProd.mint')} /> : '—') },
          ]} />
        {situacao.omitidos > 0 && <p className="pequeno secundario">{t('painelProd.certOmitidos', { n: situacao.itens.length })}</p>}
      </>
    );
  }
  return <Cartao className="c-12" titulo={t('painelProd.certificados')}>{corpo}</Cartao>;
}

function Acordo({ acordo }: { acordo: AcordoApi }) {
  const { situacao, recarregar } = usePeriodosOnchain(acordo.id, vinculado(acordo));
  // Payments are loaded once and shared by the periods and the certificates
  const { situacao: pags, recarregar: recarregarPagamentos } = usePagamentos(acordo.id);
  const r = () => void recarregar();
  const rp = () => void recarregarPagamentos();
  return (
    <>
      <Recebimentos acordo={acordo} periodos={situacao} recarregarPeriodos={r} />
      <Periodos acordo={acordo} periodos={situacao} pags={pags} recarregar={r} recarregarPags={rp} />
      <Medicoes acordo={acordo} />
      <Certificados pags={pags} recarregarPags={rp} />
    </>
  );
}

function Cabecalho({ endereco, nome }: { endereco?: string; nome?: string }) {
  const t = useT();
  return (
    <header className="pagina-cab">
      <h1>{t('painelProd.titulo')}</h1>
      <p className="lead">{t('painelProd.lead')}</p>
      <div className="linha">
        <span className="rotulo-dado real">{t('comum.testnet')}</span>
        {endereco && <span className="pequeno secundario">{nome} · <span className="mono">{encurtar(endereco)}</span></span>}
      </div>
    </header>
  );
}

// Only producer accounts have "own" agreements: another role gets an explicit state and no request
// is made, so this screen never loads agreement data for a non-producer.
export function PainelProdutor() {
  const { user } = useAuth();
  if (user?.role === 'PRODUCER') return <PainelDoProdutor endereco={user.address} nome={user.name} />;
  return <SemAcesso papeis={['PRODUCER']} />;
}

function PainelDoProdutor({ endereco, nome }: { endereco?: string; nome?: string }) {
  const t = useT();
  const { situacao, recarregar } = useAcordos('PRODUCER', endereco);
  const [sel, setSel] = useState<number | null>(null);
  const acordos = situacao.tipo === 'pronto' ? situacao.acordos : [];
  const escolhido = acordos.find(a => a.id === sel) ?? acordos[0];
  const modo = (m?: string) => (m === 'HYBRID' ? t('comum.hibrido') : m === 'AUTO' ? t('comum.automatico') : m ?? '—');

  const cab = <Cabecalho endereco={endereco} nome={nome} />;

  let corpo: ReactNode;
  if (situacao.tipo === 'carregando') corpo = <Carregando linhas={5} />;
  else if (situacao.tipo === 'semEndereco') corpo = <EstadoVisual tipo="vazio" titulo={t('acordos.semEnderecoTitulo')} texto={t('acordos.semEnderecoTexto')} />;
  else if (situacao.tipo === 'erro') corpo = <ErroV2 titulo={t('acordos.erroTitulo')} texto={t('acordos.erroTexto')} acao={<Botao onClick={() => void recarregar()}>{t('acordos.tentarDeNovo')}</Botao>} />;
  else if (acordos.length === 0) corpo = <EstadoVisual tipo="vazio" titulo={t('vazio.titulo')} texto={t('vazio.texto')} />;

  if (corpo) return <div className="pagina painel-produtor">{cab}<div className="grade"><Cartao className="c-12" titulo={t('painelProd.seusAcordos')}>{corpo}</Cartao></div></div>;

  return (
    <div className="pagina painel-produtor">
      {cab}
      <div className="grade">
        <Cartao className="c-12" titulo={t('painelProd.seusAcordos')}>
          <Tabela<AcordoApi> legenda={t('painelProd.seusAcordos')} chaveLinha={a => String(a.id)} linhas={acordos} selecionada={escolhido ? String(escolhido.id) : undefined} aoAbrir={a => setSel(a.id)}
            colunas={[
              { chave: 'id', titulo: t('acordos.id'), celula: a => (vinculado(a) ? <span className="mono">#{a.blockchain_id}</span> : <span className="secundario">{t('acordos.semVinculo')}</span>), ordenar: a => a.blockchain_id ?? -1 },
              { chave: 'est', titulo: t('comum.estacao'), celula: a => <span className="mono">{a.station_code ?? '—'}</span> },
              { chave: 'ha', titulo: t('acordos.hectares'), celula: a => fmtNum(a.hectares, t.idioma, 0), alinhar: 'fim' },
              { chave: 'modo', titulo: t('comum.modo'), celula: a => modo(a.governance_mode) },
              { chave: 'lim', titulo: t('comum.limiar'), celula: a => a.score_threshold ?? '—', alinhar: 'fim' },
              { chave: 'ver', titulo: t('comum.abrir'), celula: a => <Link to={`/v2/acordos/${a.id}`}>{t('comum.ver')}<span className="sr"> · {t('painelProd.abrirDetalhe')} {a.station_code ?? a.id}</span></Link> },
            ]} />
          {acordos.length > 1 && <p className="pequeno secundario">{t('painelProd.escolherNota')}</p>}
          {escolhido && <p className="pequeno" role="status">{t('painelProd.exibido')}: <strong>{vinculado(escolhido) ? `#${escolhido.blockchain_id}` : t('acordos.semVinculo')}{escolhido.station_code ? ` · ${escolhido.station_code}` : ''}</strong></p>}
        </Cartao>
        {escolhido && <Acordo key={escolhido.id} acordo={escolhido} />}
      </div>
    </div>
  );
}
