/* Operation of one agreement (MANAGER): link it to the on-chain agreement the admin account created,
 * score a period (free preview first, then the paid submission), release the latest validated period,
 * retry a payment that failed and open the certificate issuance of a released one. Paid actions are
 * signed by the server's own accounts and go out only from the confirmation dialog, which states what
 * happens and the estimated cost. A release whose outcome is unknown is never retried blindly: the
 * screen sends the manager to reconcile it from the ledger. */
import '../ds/i18n-gestao';
import './telas.css';
import './gestao.css';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Botao, Campo, Cartao, Esqueleto, EstadoVisual, Hash, Tabela, fmtNum, useT, type Chave } from '../ds';
import { ErroV2 } from '../app/ErroV2';
import { useDetalheAcordo, type PagamentoApi } from '../dados/detalhe';
import type { AcordoApi } from '../dados/acordos';
import {
  calcularNota, conciliarPagamentos, lerFalha, liberarPagamento, podeCertificar, podeReprocessar, registrarSeInesperada, reprocessarPagamento,
  vincularAcordo, valida, type Conciliacao, type Falha, type RelatorioNota, type ResultadoLiberacao, type ResultadoNota,
} from '../dados/gestao';
import { AvisoInline, ConfirmarPaga, Hbar, MensagemFalha, Voltar } from './gestaoComum';

const FALHA_VINCULO: Record<string, Chave> = {
  INVALID_INPUT: 'operar.vinculo.falha.INVALID_INPUT', NOT_FOUND: 'operar.vinculo.falha.NOT_FOUND', ALREADY_LINKED: 'operar.vinculo.falha.ALREADY_LINKED',
  NO_ESCROW_TERMS: 'operar.vinculo.falha.NO_ESCROW_TERMS', NO_FUNDER: 'operar.vinculo.falha.NO_FUNDER', NOT_VISIBLE_YET: 'operar.vinculo.falha.NOT_VISIBLE_YET',
  TERMS_MISMATCH: 'operar.vinculo.falha.TERMS_MISMATCH', ONCHAIN_ALREADY_LINKED: 'operar.vinculo.falha.ONCHAIN_ALREADY_LINKED',
  LEDGER_UNAVAILABLE: 'gestao.falha.rede', FORBIDDEN_ROLE: 'gestao.falha.papel',
};
const FALHA_NOTA: Record<string, Chave> = {
  INVALID_PERIOD: 'operar.nota.falha.INVALID_PERIOD', NOT_FOUND: 'operar.nota.falha.NOT_FOUND', NOT_READY: 'operar.nota.falha.NOT_READY',
  OVERLAP: 'operar.nota.falha.OVERLAP', LEDGER: 'operar.nota.falha.LEDGER',
  NOT_REOPENED: 'operar.nota.falha.NOT_REOPENED', PERIOD_MISMATCH: 'operar.nota.falha.PERIOD_MISMATCH', NO_CHANGE: 'operar.nota.falha.NO_CHANGE', INTERNAL: 'gestao.falha.interna', FORBIDDEN_ROLE: 'gestao.falha.papel',
};
export const FALHA_LIBERACAO: Record<string, Chave> = {
  BELOW_THRESHOLD: 'operar.lib.falha.BELOW_THRESHOLD', NOT_RELEASABLE: 'operar.lib.falha.NOT_RELEASABLE', NOT_FOUND: 'operar.lib.falha.NOT_FOUND',
  NO_BATCH: 'operar.lib.falha.NO_BATCH', NOT_LINKED: 'operar.lib.falha.NOT_LINKED', NOT_SUBMITTED: 'operar.lib.falha.NOT_SUBMITTED',
  PAYMENT_EXISTS: 'operar.lib.falha.PAYMENT_EXISTS', PENDING_APPROVAL: 'operar.lib.falha.PENDING_APPROVAL', ALREADY_RELEASED: 'operar.lib.falha.ALREADY_RELEASED',
  REJECTED: 'operar.lib.falha.REJECTED', AUDIT_HASH_MISMATCH: 'operar.lib.falha.AUDIT_HASH_MISMATCH', WOULD_REVERT: 'operar.lib.falha.WOULD_REVERT',
  LEDGER_UNAVAILABLE: 'operar.lib.falha.LEDGER_UNAVAILABLE', TX_FAILED: 'operar.lib.falha.TX_FAILED', RELEASE_FAILED: 'operar.lib.falha.RELEASE_FAILED',
  NOT_RETRYABLE: 'operar.lib.falha.NOT_RETRYABLE', ALREADY_PROCESSING: 'operar.lib.falha.ALREADY_PROCESSING', INVALID_ID: 'operar.lib.falha.NOT_FOUND',
  FORBIDDEN_ROLE: 'gestao.falha.papel',
};
const CAMPOS_TERMO: Record<string, Chave> = {
  producer: 'acordos.produtor', funder: 'novoAcordo.financiador', periodAmount: 'comum.valorPeriodo', scoreThreshold: 'comum.limiar',
  governanceMode: 'novoAcordo.modo', active: 'operar.vinculo.ativo', periodCount: 'novoAcordo.periodosPermitidos',
};

// ------------------------------------------------------------------ on-chain link

function Vinculo({ acordo, aoVincular }: { acordo: AcordoApi; aoVincular: () => void }) {
  const t = useT();
  const [onchain, setOnchain] = useState(''); const [tx, setTx] = useState('');
  const [erros, setErros] = useState<{ onchain?: string; tx?: string }>({});
  const [estado, setEstado] = useState<{ fase: 'editar' | 'enviando' } | { fase: 'falha'; falha: Falha }>({ fase: 'editar' });
  const ocupado = useRef(false);
  if (acordo.blockchain_id != null) {
    return (
      <Cartao className="c-12" titulo={t('operar.vinculo.titulo')}>
        <AvisoInline tipo="ok" titulo={t('operar.vinculo.feito', { id: acordo.blockchain_id })}>{t('operar.vinculo.feitoTexto')}</AvisoInline>
      </Cartao>
    );
  }
  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (ocupado.current) return;
    const novos: typeof erros = {};
    if (!valida.inteiroNaoNegativo(onchain)) novos.onchain = t('operar.vinculo.erroId');
    if (tx.trim() !== '' && !valida.txId(tx)) novos.tx = t('operar.vinculo.erroTx');
    setErros(novos);
    if (novos.onchain) { document.getElementById('vinc-id')?.focus(); return; }
    if (novos.tx) { document.getElementById('vinc-tx')?.focus(); return; }
    ocupado.current = true; setEstado({ fase: 'enviando' });
    try {
      await vincularAcordo(acordo.id, Number(onchain), tx.trim() || undefined);
      aoVincular();
    } catch (err) {
      const f = lerFalha(err); registrarSeInesperada('Linking the agreement', err, f);
      setEstado({ fase: 'falha', falha: f });
    } finally { ocupado.current = false; }
  }
  const falha = estado.fase === 'falha' ? estado.falha : null;
  const divergentes = Array.isArray(falha?.dados.mismatches) ? (falha!.dados.mismatches as unknown[]).filter((m): m is string => typeof m === 'string') : [];
  return (
    <Cartao className="c-12" titulo={t('operar.vinculo.titulo')}>
      <form className="form-grade" onSubmit={enviar} noValidate aria-label={t('operar.vinculo.titulo')}>
        <p className="inteira pequeno secundario">{t('operar.vinculo.texto')}</p>
        <dl className="gestor-doc inteira">
          <div className="par"><dt>{t('acordos.produtor')}</dt><dd><Hash valor={acordo.producer_address} rotulo={t('acordos.produtor')} curto={false} /></dd></div>
          <div className="par"><dt>{t('novoAcordo.financiador')}</dt><dd>{(acordo as { investor_address?: string | null }).investor_address ? <Hash valor={(acordo as { investor_address?: string }).investor_address!} rotulo={t('novoAcordo.financiador')} curto={false} /> : '—'}</dd></div>
          <div className="par"><dt>{t('comum.valorPeriodo')}</dt><dd><Hbar tinybar={acordo.period_amount} /></dd></div>
          <div className="par"><dt>{t('comum.limiar')}</dt><dd className="mono">{acordo.score_threshold ?? '—'}</dd></div>
          <div className="par"><dt>{t('novoAcordo.modo')}</dt><dd className="mono">{acordo.governance_mode ?? '—'}</dd></div>
        </dl>
        <Campo id="vinc-id" rotulo={t('operar.vinculo.campoId')} value={onchain} onChange={e => setOnchain(e.target.value)} erro={erros.onchain} inputMode="numeric" mono />
        <Campo id="vinc-tx" rotulo={t('operar.vinculo.campoTx')} value={tx} onChange={e => setTx(e.target.value)} erro={erros.tx} mono spellCheck={false} ajuda={t('operar.vinculo.ajudaTx')} />
        <div className="inteira pilha">
          {falha && <MensagemFalha falha={falha} mapa={FALHA_VINCULO} padrao="operar.vinculo.falha.erro"
            extra={divergentes.length > 0 ? <p className="pequeno">{t('operar.vinculo.divergem')} {divergentes.map(d => (CAMPOS_TERMO[d] ? t(CAMPOS_TERMO[d]) : d)).join(', ')}</p> : undefined} />}
          <p className="pequeno secundario">{t('operar.vinculo.semCusto')}</p>
          <div className="form-acoes"><Botao type="submit" ocupado={estado.fase === 'enviando'} disabled={estado.fase === 'enviando'}>{t('operar.vinculo.vincular')}</Botao></div>
        </div>
      </form>
    </Cartao>
  );
}

// ------------------------------------------------------------------ score of a period

function Relatorio({ r, medicoes }: { r: RelatorioNota; medicoes?: number }) {
  const t = useT();
  const pct = (v: number | null) => (v == null ? '—' : `${fmtNum(v * 100, t.idioma, 1)}%`);
  return (
    <div className="pilha">
      <dl className="resumo-num">
        <div><dt>{t('operar.nota.score')}</dt><dd>{r.onchainScore ?? '—'}</dd></div>
        <div><dt>{t('operar.nota.cobertura')}</dt><dd>{pct(r.coverage)}</dd></div>
        <div><dt>{t('operar.nota.regra')}</dt><dd>v{r.ruleVersion}</dd></div>
        <div><dt>{t('operar.nota.medicoes')}</dt><dd>{medicoes ?? '—'}</dd></div>
      </dl>
      {r.status === 'insufficient_coverage' && <AvisoInline titulo={t('operar.nota.semCobertura')}>{t('operar.nota.semCoberturaTexto')}</AvisoInline>}
      {r.parameters.length > 0 && (
        <Tabela legenda={t('operar.nota.parametros')} chaveLinha={p => p.id} linhas={r.parameters}
          colunas={[
            { chave: 'id', titulo: t('operar.nota.parametro'), celula: p => <span className="mono">{p.id}</span> },
            { chave: 'peso', titulo: t('operar.nota.peso'), celula: p => fmtNum(p.weight, t.idioma, 2), alinhar: 'fim' },
            { chave: 'status', titulo: t('comum.estado'), celula: p => t(p.status === 'evaluated' ? 'operar.nota.avaliado' : p.status === 'insufficient' ? 'operar.nota.insuficiente' : 'operar.nota.naoAvaliavel') },
            { chave: 'conf', titulo: t('operar.nota.conformidade'), celula: p => pct(p.compliance), alinhar: 'fim' },
            { chave: 'n', titulo: t('operar.nota.amostras'), celula: p => `${p.compliant}/${p.compliant + p.nonCompliant}`, alinhar: 'fim' },
          ]} />
      )}
    </div>
  );
}

function Nota({ acordo, aoEnviar }: { acordo: AcordoApi; aoEnviar: () => void }) {
  const t = useT();
  // A reopened period is scored again over its own dates: the gestor panel links here with the period and its days
  const [busca] = useSearchParams();
  const dia = /^\d{4}-\d{2}-\d{2}$/;
  const reabrirBruto = busca.get('reabrir');
  const reabrir = reabrirBruto !== null && /^\d{1,15}$/.test(reabrirBruto) ? Number(reabrirBruto) : null;
  const deLink = reabrir !== null && dia.test(busca.get('de') ?? '') ? busca.get('de') as string : '';
  const ateLink = reabrir !== null && dia.test(busca.get('ate') ?? '') ? busca.get('ate') as string : '';
  const datasFixas = deLink !== '' && ateLink !== '';
  const [de, setDe] = useState(deLink); const [ate, setAte] = useState(ateLink);
  const [erro, setErro] = useState<string | null>(null);
  const [estado, setEstado] = useState<
    | { fase: 'editar' } | { fase: 'calculando' } | { fase: 'previa'; r: Extract<ResultadoNota, { status: 'preview' }>; de: string; ate: string }
    | { fase: 'confirmar' | 'enviando'; r: Extract<ResultadoNota, { status: 'preview' }>; de: string; ate: string }
    | { fase: 'enviado'; r: Extract<ResultadoNota, { status: 'submitted' }> } | { fase: 'semNota'; r: RelatorioNota }
    | { fase: 'falha'; falha: Falha; enviou: boolean }>({ fase: 'editar' });
  const ocupado = useRef(false);
  const pronto = acordo.blockchain_id != null && !!acordo.station_code;

  async function previa(e: FormEvent) {
    e.preventDefault();
    if (ocupado.current) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || de > ate) { setErro(t('operar.nota.erroDatas')); document.getElementById('nota-de')?.focus(); return; }
    setErro(null); ocupado.current = true; setEstado({ fase: 'calculando' });
    // The period covers whole days: from 00:00 of the first to the end of the last (UTC)
    const desde = `${de}T00:00:00Z`, ateFim = `${ate}T23:59:59Z`;
    try {
      const r = await calcularNota(acordo.id, desde, ateFim, true);
      if (r.status === 'preview') setEstado({ fase: 'previa', r, de: desde, ate: ateFim });
    } catch (err) {
      const f = lerFalha(err); registrarSeInesperada('Previewing the period score', err, f);
      setEstado({ fase: 'falha', falha: f, enviou: false });
    } finally { ocupado.current = false; }
  }

  async function submeter() {
    if (ocupado.current || estado.fase !== 'confirmar') return;
    ocupado.current = true; const { r, de: d, ate: a } = estado; setEstado({ fase: 'enviando', r, de: d, ate: a });
    try {
      const res = await calcularNota(acordo.id, d, a, false, reabrir ?? undefined);
      if (res.status === 'submitted') { setEstado({ fase: 'enviado', r: res }); aoEnviar(); }
      else if (res.status === 'no_score') setEstado({ fase: 'semNota', r: res.report });
    } catch (err) {
      const f = lerFalha(err); registrarSeInesperada('Submitting the period score', err, f);
      setEstado({ fase: 'falha', falha: f, enviou: true });
    } finally { ocupado.current = false; }
  }

  let resultado: ReactNode = null;
  if (estado.fase === 'calculando') resultado = <p role="status">{t('operar.nota.calculando')}</p>;
  else if (estado.fase === 'previa' || estado.fase === 'confirmar' || estado.fase === 'enviando') {
    const pode = estado.r.report.status === 'scored' && estado.r.report.onchainScore != null;
    resultado = (
      <div className="pilha">
        <h3 className="cert-sub">{t('operar.nota.previaTitulo')}</h3>
        <Relatorio r={estado.r.report} medicoes={estado.r.measurements} />
        {pode ? <div className="form-acoes"><Botao onClick={() => setEstado({ ...estado, fase: 'confirmar' })}>{t('operar.nota.enviar')}</Botao></div>
          : <p className="pequeno">{t('operar.nota.nadaAEnviar')}</p>}
      </div>
    );
  } else if (estado.fase === 'enviado') {
    const r = estado.r;
    resultado = (
      <AvisoInline tipo="ok" titulo={t('operar.nota.enviado', { periodo: r.periodId, score: r.onchainScore })}>
        <div className="pilha" style={{ gap: 4 }}>
          <span>{t('operar.nota.estadoContrato', { estado: r.onchainState })}</span>
          <Hash valor={r.transactionHash ?? r.transactionId} rotulo={t('comum.transacao')} />
        </div>
      </AvisoInline>
    );
  } else if (estado.fase === 'semNota') resultado = <div className="pilha"><AvisoInline titulo={t('operar.nota.semNota')}>{t('operar.nota.semNotaTexto')}</AvisoInline><Relatorio r={estado.r} /></div>;
  else if (estado.fase === 'falha') resultado = <MensagemFalha falha={estado.falha} mapa={FALHA_NOTA}
    padrao={estado.enviou ? 'operar.nota.falha.envio' : estado.falha.status === 404 && !estado.falha.codigo ? 'operar.nota.falha.semPrevia' : 'operar.nota.falha.erro'} />;

  const confirmando = estado.fase === 'confirmar' || estado.fase === 'enviando';
  return (
    <Cartao className="c-12" titulo={t('operar.nota.titulo')}>
      {!pronto ? <EstadoVisual tipo="vazio" titulo={t('operar.nota.naoProntoTitulo')} texto={t('operar.nota.naoProntoTexto')} /> : (
        <div className="pilha">
          <form className="form-grade" onSubmit={previa} noValidate aria-label={t('operar.nota.titulo')}>
            <p className="inteira pequeno secundario">{t('operar.nota.texto', { estacao: acordo.station_code ?? '' })}</p>
            {reabrir !== null && <div className="inteira"><AvisoInline tipo="info" titulo={t('operar.nota.reaberto', { periodo: reabrir })}>{t('operar.nota.reabertoTexto')}</AvisoInline></div>}
            <Campo id="nota-de" className="campo-data" type="date" rotulo={t('operar.nota.de')} value={de} onChange={e => setDe(e.target.value)} erro={erro} disabled={datasFixas} />
            <Campo id="nota-ate" className="campo-data" type="date" rotulo={t('operar.nota.ate')} value={ate} onChange={e => setAte(e.target.value)} disabled={datasFixas} />
            <div className="inteira form-acoes"><Botao type="submit" variante="secundario" ocupado={estado.fase === 'calculando'} disabled={estado.fase === 'calculando' || estado.fase === 'enviando'}>{t('operar.nota.previa')}</Botao>
              <span className="pequeno secundario">{t('operar.nota.previaSemCusto')}</span></div>
          </form>
          {resultado}
        </div>
      )}
      {confirmando && (
        <ConfirmarPaga aberto titulo={t('operar.nota.confirmarTitulo')} acao="nota" ocupado={estado.fase === 'enviando'}
          rotuloConfirmar={t('operar.nota.confirmar')} aoConfirmar={() => void submeter()} aoFechar={() => setEstado({ ...estado, fase: 'previa' })}
          itens={[
            [t('operar.nota.oQue'), t('operar.nota.oQueTexto')],
            [t('detalhe.titulo'), `#${acordo.blockchain_id}`],
            [t('comum.periodo'), `${estado.de.slice(0, 10)} → ${estado.ate.slice(0, 10)}`],
            [t('operar.nota.score'), String(estado.r.report.onchainScore)],
          ]}
          aviso={<p className="pequeno secundario">{t('operar.nota.avisoRepeticao')}</p>} />
      )}
    </Cartao>
  );
}

// ------------------------------------------------------------------ release and retry

export function ResultadoPagamento({ r, aoConciliar }: { r: ResultadoLiberacao; aoConciliar: () => void }) {
  const t = useT();
  if (r.tipo === 'desconhecido') {
    return (
      <AvisoInline titulo={t('operar.lib.desconhecido')}>
        <div className="pilha" style={{ gap: 6 }}>
          <span>{t('operar.lib.desconhecidoTexto')}</span>
          <Hash valor={r.transactionId} rotulo={t('comum.transacao')} />
          <div><Botao tamanho="p" variante="secundario" onClick={aoConciliar}>{t('pagamentos.conciliar')}</Botao></div>
        </div>
      </AvisoInline>
    );
  }
  return (
    <AvisoInline tipo="ok" titulo={t(r.tipo === 'liberado' ? 'operar.lib.liberado' : 'operar.lib.retido', { id: r.paymentId })}>
      <div className="pilha" style={{ gap: 4 }}>
        <span><Hbar tinybar={r.amount} /></span>
        <Hash valor={r.transactionHash ?? r.transactionId} rotulo={t('comum.transacao')} />
        {!r.hcs && <span>{t('operar.lib.semHcs')}</span>}
      </div>
    </AvisoInline>
  );
}

export function useConciliar(aoTerminar: () => void) {
  const [estado, setEstado] = useState<{ fase: 'parado' | 'lendo' } | { fase: 'feito'; itens: Conciliacao[] } | { fase: 'falha'; falha: Falha }>({ fase: 'parado' });
  const ocupado = useRef(false);
  const conciliar = async () => {
    if (ocupado.current) return;
    ocupado.current = true; setEstado({ fase: 'lendo' });
    try { setEstado({ fase: 'feito', itens: await conciliarPagamentos() }); aoTerminar(); }
    catch (e) { const f = lerFalha(e); registrarSeInesperada('Reconciling payments', e, f); setEstado({ fase: 'falha', falha: f }); }
    finally { ocupado.current = false; }
  };
  return { estado, conciliar };
}

export function ResultadoConciliacao({ estado }: { estado: ReturnType<typeof useConciliar>['estado'] }) {
  const t = useT();
  if (estado.fase === 'lendo') return <p role="status">{t('pagamentos.conciliando')}</p>;
  if (estado.fase === 'falha') return <MensagemFalha falha={estado.falha} mapa={{}} padrao="pagamentos.conciliarFalha" />;
  if (estado.fase !== 'feito') return null;
  if (estado.itens.length === 0) return <AvisoInline tipo="ok" titulo={t('pagamentos.nadaAConciliar')} />;
  return (
    <AvisoInline tipo="info" titulo={t('pagamentos.conciliado', { n: estado.itens.length })}>
      <ul className="lista-simples">{estado.itens.map(i => <li key={i.paymentId}>{t('pagamentos.conciliadoItem', { id: i.paymentId, acao: t(`pagamentos.acao.${i.action}` as Chave) })}</li>)}</ul>
    </AvisoInline>
  );
}

type Envio = { tipo: 'liberar' } | { tipo: 'reprocessar'; pagamento: PagamentoApi };

function Pagamentos({ acordo, pagamentos, aoMudar }: { acordo: AcordoApi; pagamentos: PagamentoApi[]; aoMudar: () => void }) {
  const t = useT();
  const [envio, setEnvio] = useState<Envio | null>(null);
  const [fase, setFase] = useState<{ tipo: 'parado' | 'enviando' } | { tipo: 'feito'; r: ResultadoLiberacao } | { tipo: 'falha'; falha: Falha }>({ tipo: 'parado' });
  const ocupado = useRef(false);
  const { estado: conc, conciliar } = useConciliar(aoMudar);
  const vinculado = acordo.blockchain_id != null;

  async function enviar() {
    if (ocupado.current || !envio) return;
    ocupado.current = true; setFase({ tipo: 'enviando' });
    try {
      const r = envio.tipo === 'liberar' ? await liberarPagamento(acordo.id) : await reprocessarPagamento(envio.pagamento.id);
      setFase({ tipo: 'feito', r }); setEnvio(null); aoMudar();
    } catch (err) {
      const f = lerFalha(err); registrarSeInesperada('Releasing the payment', err, f);
      setFase({ tipo: 'falha', falha: f }); setEnvio(null);
      if (f.dados.paymentId != null) aoMudar();
    } finally { ocupado.current = false; }
  }
  const situacao = (s: string) => (['pending', 'processing', 'completed', 'failed', 'deferred'].includes(s) ? t(`pagamentos.status.${s}` as Chave) : s);
  const falha = fase.tipo === 'falha' ? fase.falha : null;
  const extra = falha?.codigo === 'BELOW_THRESHOLD' && falha.dados.score != null ? <p className="pequeno">{t('operar.lib.scoreLimiar', { score: String(falha.dados.score), limiar: String(falha.dados.scoreThreshold ?? '—') })}</p>
    : falha?.codigo === 'PENDING_APPROVAL' ? <p className="pequeno"><Link to="/v2/gestor">{t('operar.lib.irAprovar')}</Link></p> : undefined;
  return (
    <>
      <Cartao className="c-12" titulo={t('operar.lib.titulo')}>
        <div className="pilha">
          <p className="pequeno secundario">{t('operar.lib.texto')}</p>
          <div className="form-acoes">
            <Botao disabled={!vinculado || fase.tipo === 'enviando'} onClick={() => { setFase({ tipo: 'parado' }); setEnvio({ tipo: 'liberar' }); }}>{t('operar.lib.liberar')}</Botao>
            {!vinculado && <span className="pequeno secundario">{t('operar.lib.precisaVinculo')}</span>}
          </div>
          {fase.tipo === 'feito' && <ResultadoPagamento r={fase.r} aoConciliar={() => void conciliar()} />}
          {falha && <MensagemFalha falha={falha} mapa={FALHA_LIBERACAO} padrao="operar.lib.falha.erro" extra={extra} />}
          <ResultadoConciliacao estado={conc} />
        </div>
      </Cartao>
      <Cartao className="c-12" titulo={t('pagamentos.titulo')}>
        {pagamentos.length === 0 ? <EstadoVisual tipo="vazio" titulo={t('pagamentos.vazioTitulo')} texto={t('pagamentos.vazioTexto')} /> : (
          <Tabela<PagamentoApi> legenda={t('pagamentos.titulo')} chaveLinha={p => String(p.id)} linhas={pagamentos}
            colunas={[
              { chave: 'id', titulo: '#', celula: p => <span className="mono">{p.id}</span> },
              { chave: 'per', titulo: t('comum.periodo'), celula: p => (p.period_id != null ? `#${p.period_id}` : '—') },
              { chave: 'valor', titulo: t('comum.valor'), celula: p => <Hbar tinybar={p.amount} />, alinhar: 'fim' },
              { chave: 'sit', titulo: t('pagamentos.situacao'), celula: p => situacao(p.status) },
              { chave: 'acao', titulo: t('operar.acoes'), celula: p => (
                <span className="rotulo-acao">
                  {podeReprocessar(p) && <Botao tamanho="p" variante="secundario" onClick={() => { setFase({ tipo: 'parado' }); setEnvio({ tipo: 'reprocessar', pagamento: p }); }}>{t('operar.lib.reprocessar')}</Botao>}
                  {p.status === 'processing' && <Botao tamanho="p" variante="secundario" onClick={() => void conciliar()}>{t('pagamentos.conciliar')}</Botao>}
                  {podeCertificar(p) && <Link className="pequeno" to={`/v2/emitir/${p.id}`}>{t('operar.emitir')}</Link>}
                </span>
              ) },
            ]} />
        )}
      </Cartao>
      {envio && (
        <ConfirmarPaga aberto titulo={t(envio.tipo === 'liberar' ? 'operar.lib.confirmarTitulo' : 'operar.lib.reprocessarTitulo')} acao="liberacao"
          ocupado={fase.tipo === 'enviando'} rotuloConfirmar={t('operar.lib.confirmar')} aoConfirmar={() => void enviar()} aoFechar={() => setEnvio(null)}
          itens={[
            [t('operar.nota.oQue'), t(envio.tipo === 'liberar' ? 'operar.lib.oQueLiberar' : 'operar.lib.oQueReprocessar')],
            [t('detalhe.titulo'), `#${acordo.blockchain_id}`],
            ...(envio.tipo === 'reprocessar' ? [[t('pagamentos.pagamento'), `#${envio.pagamento.id}`] as [string, ReactNode]] : []),
            [t('comum.valor'), envio.tipo === 'reprocessar' ? <Hbar tinybar={envio.pagamento.amount} /> : <Hbar tinybar={acordo.period_amount} />],
          ]}
          aviso={<p className="pequeno secundario">{t('operar.lib.avisoDesconhecido')}</p>} />
      )}
    </>
  );
}

export function OperarAcordo() {
  const t = useT(); const { id } = useParams();
  const num = id != null && /^\d+$/.test(id) ? Number(id) : -1;
  const { situacao, recarregar } = useDetalheAcordo(num);
  const voltar = <Voltar para="/v2/acordos" rotulo={t('acordos.titulo')} />;
  if (situacao.tipo === 'carregando') return <div className="pagina">{voltar}<div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={6} /></div></div>;
  if (situacao.tipo === 'naoEncontrado') return <div className="pagina">{voltar}<ErroV2 nivel={1} titulo={t('detalhe.naoEncontrado')} texto={t('detalhe.naoEncontradoTexto')} /></div>;
  if (situacao.tipo === 'erro') return <div className="pagina">{voltar}<ErroV2 nivel={1} titulo={t('detalhe.erroTitulo')} texto={t('acordos.erroTexto')} acao={<Botao onClick={() => void recarregar()}>{t('acordos.tentarDeNovo')}</Botao>} /></div>;
  const a = situacao.acordo;
  return (
    <div className="pagina">
      <header className="pagina-cab">
        {voltar}
        <h1>{t('operar.titulo', { id: a.id })}</h1>
        <p className="lead">{t('operar.lead')}</p>
        <div className="linha">
          <span className="rotulo-dado real">{t('comum.testnet')}</span>
          <span className="pequeno secundario">{a.producer_name}{a.station_code ? ` · ${a.station_code}` : ''}</span>
          <Link className="pequeno" to={`/v2/acordos/${a.id}`}>{t('operar.verDetalhe')}</Link>
          <Link className="pequeno" to={`/v2/administrar/${a.id}`}>{t('admin.abrir')}</Link>
        </div>
        {situacao.parcial && <p className="pequeno" role="status">{t('detalhe.parcial')}</p>}
      </header>
      <div className="grade">
        <Vinculo acordo={a} aoVincular={() => void recarregar(true)} />
        <Nota acordo={a} aoEnviar={() => void recarregar(true)} />
        <Pagamentos acordo={a} pagamentos={situacao.pagamentos} aoMudar={() => void recarregar(true)} />
      </div>
    </div>
  );
}
