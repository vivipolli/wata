/* Agreement detail (read only): stored terms, on-chain balance read from the contract, scored
 * periods with their audit trail, and payments. Only what the backend returns is shown; anything
 * without a data source gets an empty state instead of a made-up value. */
import { ErroV2 } from '../app/ErroV2';
import './telas.css';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Botao, Cartao, Esqueleto, EstadoVisual, Hash, Icone, LinhaDoTempoAcordo, MedidorScore, SeloEstado, Tabela, useT, fmtNum, type IconeId } from '../ds';
import { formatarHbar } from '../dados/hbar';
import { ehEstadoPeriodo, montarPeriodos, statusHttp, useDetalheAcordo, useSaldo, type PagamentoApi, type Periodo, type SaldoApi } from '../dados/detalhe';
import type { AcordoApi } from '../dados/acordos';
import { useAuth } from '../../contexts/AuthContext';
import { conferirDocumento, legivel, type Conferencia } from '../dados/auditoria';

function Voltar() {
  const t = useT();
  return (
    <Link className="voltar pequeno" to="/v2/acordos">
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      {t('acordos.titulo')}
    </Link>
  );
}

function Hbar({ tinybar }: { tinybar: string }) {
  const t = useT(); const v = formatarHbar(tinybar, t.idioma);
  return v == null ? <>—</> : <>{v}{'\u00a0'}<small>HBAR</small></>;
}

function Saldo({ acordo }: { acordo: AcordoApi }) {
  const t = useT();
  const vinculado = acordo.blockchain_id != null;
  const { situacao, recarregar } = useSaldo(acordo.id, vinculado);
  const hora = (iso: string) => new Date(iso).toLocaleString(t.idioma === 'en' ? 'en-GB' : 'pt-BR', { dateStyle: 'short', timeStyle: 'long' });
  let corpo: ReactNode;
  if (!vinculado || situacao.tipo === 'naoVinculado') corpo = <EstadoVisual tipo="vazio" titulo={t('saldo.naoVinculadoTitulo')} texto={t('saldo.naoVinculadoTexto')} />;
  else if (situacao.tipo === 'carregando') corpo = <div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={2} /></div>;
  else if (situacao.tipo === 'naoEncontrado') corpo = <ErroV2 titulo={t('saldo.naoEncontradoTitulo')} texto={t('saldo.naoEncontradoTexto')} />;
  else if (situacao.tipo === 'indisponivel') corpo = <EstadoVisual tipo="vazio" titulo={t('saldo.indisponivelTitulo')} texto={t('saldo.indisponivelTexto')} />;
  else if (situacao.tipo === 'semPermissao') corpo = <ErroV2 titulo={t('saldo.semPermissaoTitulo')} texto={t('saldo.semPermissaoTexto')} />;
  else if (situacao.tipo === 'erro') corpo = <ErroV2 titulo={t('saldo.erroTitulo')} texto={t('saldo.erroTexto')} acao={<Botao onClick={() => void recarregar()}>{t('acordos.tentarDeNovo')}</Botao>} />;
  else {
    const s: SaldoApi = situacao.saldo;
    const itens: { chave: string; rotulo: string; valor: string; destaque?: boolean }[] = [
      { chave: 'dep', rotulo: t('comum.depositado'), valor: s.deposited },
      { chave: 'lib', rotulo: t('comum.liberado'), valor: s.released },
      { chave: 'reemb', rotulo: t('saldo.reembolsado'), valor: s.refunded },
      { chave: 'res', rotulo: t('saldo.reservado'), valor: s.committed },
      { chave: 'livre', rotulo: t('comum.saldoLivre'), valor: s.free, destaque: true },
      { chave: 'per', rotulo: t('comum.valorPeriodo'), valor: s.periodAmount },
    ];
    corpo = (
      <>
        <dl className="saldos">
          {itens.map(i => <div key={i.chave} className={i.destaque ? 'destaque' : undefined}><dt>{i.rotulo}</dt><dd><Hbar tinybar={i.valor} /></dd></div>)}
        </dl>
        {s.periodCount != null && s.periodsOpened != null && <p className="pequeno">{t('saldo.periodosAbertos', { abertos: s.periodsOpened, total: s.periodCount })}</p>}
        <p className="fonte-saldo pequeno secundario">{t('saldo.fonte', { hora: hora(s.readAt) })}{!s.active && <> · <strong>{t('saldo.inativo')}</strong></>}</p>
      </>
    );
  }
  return <Cartao className="c-12" titulo={t('saldo.titulo')}>{corpo}</Cartao>;
}

function Trilha({ periodo }: { periodo: Periodo }) {
  const t = useT();
  const itens: { rotulo: string; valor: string | null | undefined; vazio: string; icone: IconeId }[] = [
    { rotulo: t('detalhe.envio'), valor: periodo.lote.transaction_hash, vazio: t('periodos.semEnvio'), icone: 'ledger' },
    { rotulo: t('detalhe.liberacao'), valor: periodo.pagamento?.transaction_hash ?? periodo.pagamento?.transaction_id, vazio: t('detalhe.semLiberacao'), icone: 'deposito' },
  ];
  return (
    <ol className="trilha" aria-label={t('detalhe.trilha')}>
      {itens.map(i => (
        <li key={i.rotulo} className={i.valor ? 'feito' : 'sem'}>
          <span className="trilha-no" aria-hidden="true"><Icone id={i.icone} tamanho={16} /></span>
          <div className="trilha-txt">
            <strong>{i.rotulo}</strong>
            {i.valor ? <Hash valor={i.valor} rotulo={i.rotulo} /> : <span className="pequeno secundario">{i.vazio}</span>}
          </div>
        </li>
      ))}
    </ol>
  );
}

// The stored audit document of the period, with its SHA-256 recomputed in the browser
function DocumentoAuditoria({ loteId }: { loteId: number }) {
  const t = useT();
  const [estado, setEstado] = useState<{ fase: 'parado' | 'lendo' | 'semDocumento' | 'erro' } | { fase: 'pronto'; c: Conferencia }>({ fase: 'parado' });
  useEffect(() => { setEstado({ fase: 'parado' }); }, [loteId]);
  const ler = async () => {
    setEstado({ fase: 'lendo' });
    try { setEstado({ fase: 'pronto', c: await conferirDocumento(loteId) }); }
    catch (e) {
      if (statusHttp(e) === 404) { setEstado({ fase: 'semDocumento' }); return; }
      console.error(`Reading the audit document of batch ${loteId} failed:`, e);
      setEstado({ fase: 'erro' });
    }
  };
  if (estado.fase === 'parado' || estado.fase === 'lendo') return <div><Botao tamanho="p" variante="secundario" onClick={() => void ler()} ocupado={estado.fase === 'lendo'} disabled={estado.fase === 'lendo'}>{t('auditoria.conferir')}</Botao></div>;
  if (estado.fase === 'semDocumento') return <p className="pequeno secundario">{t('auditoria.semDocumento')}</p>;
  if (estado.fase === 'erro') return <p className="pequeno" role="alert">{t('auditoria.erro')}</p>;
  if (estado.fase !== 'pronto') return null;
  const c = estado.c;
  return (
    <div className="pilha" style={{ gap: 6 }}>
      <p className="pequeno" role={c.tipo === 'confere' ? 'status' : 'alert'}><strong>{t(c.tipo === 'confere' ? 'auditoria.confere' : 'auditoria.diverge')}</strong></p>
      <span className="pequeno secundario">{t('auditoria.calculado')}</span><Hash valor={c.calculado} rotulo={t('auditoria.calculado')} />
      <details className="doc-auditoria"><summary className="pequeno">{t('auditoria.ver')}</summary><pre className="mono pequeno" tabIndex={0}>{legivel(c.documento)}</pre></details>
    </div>
  );
}

function Estado({ estado }: { estado: Periodo['estado'] }) {
  const t = useT();
  return estado ? <SeloEstado estado={estado} /> : <span className="pequeno secundario">{t('periodos.estadoNaoRegistrado')}</span>;
}

function Periodos({ acordo, periodos, limiar }: { acordo: AcordoApi; periodos: Periodo[]; limiar: number | null | undefined }) {
  const t = useT();
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => { setSel(periodos[periodos.length - 1]?.chave ?? null); }, [periodos]);
  if (periodos.length === 0) {
    return <Cartao className="c-12" titulo={t('detalhe.linha')}><EstadoVisual tipo="vazio" titulo={t('periodos.vazioTitulo')} texto={t('periodos.vazioTexto')} /></Cartao>;
  }
  const p = periodos.find(x => x.chave === sel) ?? periodos[periodos.length - 1];
  // The timeline needs a known state for every period; otherwise the table alone tells the truth.
  const todosConhecidos = periodos.every(x => x.estado !== null);
  return (
    <>
      <Cartao className="c-12" titulo={t('detalhe.linha')}>
        {todosConhecidos && (
          <LinhaDoTempoAcordo rotulo={`${t('detalhe.linha')} · ${t('detalhe.titulo')} ${acordo.blockchain_id ?? ''}`} selecionado={p.chave} aoSelecionar={setSel}
            periodos={periodos.map(x => ({ id: x.chave, rotulo: x.rotulo, score: x.score, estado: x.estado! }))} />
        )}
        <Tabela<Periodo> legenda={t('detalhe.linha')} chaveLinha={x => x.chave} linhas={periodos} selecionada={p.chave} aoAbrir={x => setSel(x.chave)}
          colunas={[
            { chave: 'per', titulo: t('comum.periodo'), celula: x => x.rotulo },
            { chave: 'score', titulo: t('comum.score'), celula: x => (x.score ?? '—'), ordenar: x => x.score ?? -1, alinhar: 'fim' },
            { chave: 'estado', titulo: t('comum.estado'), celula: x => <Estado estado={x.estado} /> },
            { chave: 'hash', titulo: t('comum.hashAuditoria'), celula: x => <Hash valor={x.lote.audit_hash} rotulo={t('comum.hashAuditoria')} copiar={false} /> },
          ]} />
      </Cartao>
      <Cartao className="c-12" titulo={`${t('detalhe.periodoSel')}: ${p.rotulo}`}>
        <div className="periodo-sel">
          {p.score != null && limiar != null && <div className="medidor"><MedidorScore score={p.score} limiar={limiar} rotulo={p.rotulo} /></div>}
          <div className="pilha">
            <div className="linha"><Estado estado={p.estado} />{p.lote.score_version != null && <span className="pequeno secundario">{t('periodos.versaoRegra', { v: p.lote.score_version })}</span>}</div>
            <div className="pilha" style={{ gap: 4 }}><span className="pequeno secundario">{t('comum.hashAuditoria')}</span><Hash valor={p.lote.audit_hash} rotulo={t('comum.hashAuditoria')} curto={false} /></div>
            <Trilha periodo={p} />
            <DocumentoAuditoria loteId={p.lote.id} />
          </div>
        </div>
      </Cartao>
    </>
  );
}

// Statuses the backend writes to payments; 'deferred' means the contract kept the amount for the producer to withdraw.
const SITUACOES = ['pending', 'processing', 'completed', 'failed', 'deferred'] as const;

function Pagamentos({ pagamentos }: { pagamentos: PagamentoApi[] }) {
  const t = useT();
  // Known backend statuses are translated; anything else is shown as is rather than guessed.
  const situacaoPagamento = (s: string) => ((SITUACOES as readonly string[]).includes(s) ? t(`pagamentos.status.${s as typeof SITUACOES[number]}`) : s);
  const data = (iso: string) => new Date(iso).toLocaleDateString(t.idioma === 'en' ? 'en-GB' : 'pt-BR');
  return (
    <Cartao className="c-12" titulo={t('pagamentos.titulo')}>
      {pagamentos.length === 0 ? <EstadoVisual tipo="vazio" titulo={t('pagamentos.vazioTitulo')} texto={t('pagamentos.vazioTexto')} /> : (
        <Tabela<PagamentoApi> legenda={t('pagamentos.titulo')} chaveLinha={x => String(x.id)} linhas={pagamentos}
          colunas={[
            { chave: 'data', titulo: t('comum.data'), celula: x => data(x.created_at), ordenar: x => x.created_at },
            { chave: 'valor', titulo: t('comum.valor'), celula: x => <span className="num"><Hbar tinybar={x.amount} /></span>, alinhar: 'fim' },
            { chave: 'situacao', titulo: t('pagamentos.situacao'), celula: x => situacaoPagamento(x.status) },
            { chave: 'estado', titulo: t('pagamentos.estadoOnchain'), celula: x => <Estado estado={ehEstadoPeriodo(x.onchain_state) ? x.onchain_state : null} /> },
            { chave: 'tx', titulo: t('comum.transacao'), celula: x => (x.transaction_hash ?? x.transaction_id ? <Hash valor={(x.transaction_hash ?? x.transaction_id)!} rotulo={t('comum.transacao')} /> : '—') },
          ]} />
      )}
    </Cartao>
  );
}

export function DetalheAcordo() {
  const t = useT(); const { id } = useParams(); const { user } = useAuth();
  const num = id != null && /^\d+$/.test(id) ? Number(id) : -1;
  const { situacao, recarregar } = useDetalheAcordo(num);
  const periodos = useMemo(() => (situacao.tipo === 'pronto' ? montarPeriodos(situacao.lotes, situacao.pagamentos, t.idioma) : []), [situacao, t.idioma]);

  if (situacao.tipo === 'carregando') return <div className="pagina"><Voltar /><div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={6} /></div></div>;
  if (situacao.tipo === 'naoEncontrado') return <div className="pagina"><Voltar /><ErroV2 nivel={1} titulo={t('detalhe.naoEncontrado')} texto={t('detalhe.naoEncontradoTexto')} /></div>;
  if (situacao.tipo === 'erro') return <div className="pagina"><Voltar /><ErroV2 nivel={1} titulo={t('detalhe.erroTitulo')} texto={t('acordos.erroTexto')} acao={<Botao onClick={() => void recarregar()}>{t('acordos.tentarDeNovo')}</Botao>} /></div>;

  const a = situacao.acordo;
  const modo = a.governance_mode === 'HYBRID' ? t('comum.hibrido') : a.governance_mode === 'AUTO' ? t('comum.automatico') : a.governance_mode;
  const titulo = a.blockchain_id != null ? `${t('detalhe.titulo')} #${a.blockchain_id}` : `${t('detalhe.titulo')} (${t('acordos.semVinculo')})`;
  return (
    <div className="pagina">
      <header className="pagina-cab">
        <Voltar />
        <h1>{titulo}{a.station_code ? <> · <span className="mono">{a.station_code}</span></> : null}</h1>
        <div className="linha">
          <span className="rotulo-dado real">{t('comum.testnet')}</span>
          {user?.role === 'MANAGER' && <Link className="pequeno" to={`/v2/operar/${a.id}`}>{t('operar.operarEste')}</Link>}
          <span className="pequeno secundario">
            {a.producer_name} · {fmtNum(a.hectares, t.idioma, 0)} ha{modo ? ` · ${modo}` : ''}{a.score_threshold != null ? ` · ${t('comum.limiar').toLowerCase()} ${a.score_threshold}` : ''}
          </span>
        </div>
        {situacao.parcial && <p className="pequeno" role="status">{t('detalhe.parcial')}</p>}
      </header>
      <div className="grade">
        <Saldo acordo={a} />
        <Periodos acordo={a} periodos={periodos} limiar={a.score_threshold} />
        <Pagamentos pagamentos={situacao.pagamentos} />
      </div>
    </div>
  );
}
