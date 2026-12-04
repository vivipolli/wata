/* Administration of one linked agreement (MANAGER): the periods as the contract holds them, with
 *  - expire for a HYBRID period whose approval window passed without a decision: any account may call it, the
 *    server's account sends it (paid) and only from the confirmation dialog, which states the cost;
 *  - closeNoPay for a rejected or in-review period;
 * and the other admin-only calls: refund of free balance, funder correction (before the first deposit) and
 * deactivation. Admin calls are signed by the 2-of-3 admin account: the server checks the request against the
 * contract, simulates it as the admin and answers the exact call, which the browser decodes and compares with
 * the request before showing it. Nothing admin is sent from here. */
import '../ds/i18n-gestao';
import './telas.css';
import './gestao.css';
import './gestor.css';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Botao, Campo, Cartao, Esqueleto, EstadoVisual, Hash, SeloEstado, Tabela, useT, type Chave } from '../ds';
import { ErroV2 } from '../app/ErroV2';
import { cancelada, ehEstadoPeriodo, useDetalheAcordo, useSaldo } from '../dados/detalhe';
import type { AcordoApi } from '../dados/acordos';
import { lerFalha, registrarSeInesperada, valida, type Falha } from '../dados/gestao';
import { hbarParaTinybar } from '../dados/unidades';
import {
  ChamadaDivergente, expirarPeriodo, periodosDoContrato, podeEncerrarSemPagamento, prepararChamadaAdmin, sincronizarFinanciador,
  type ChamadaAdmin, type PedidoAdmin, type PeriodoContrato, type ResultadoExpirar,
} from '../dados/operacoes';
import { AvisoInline, ConfirmarPaga, Hbar, MensagemFalha, Voltar, dataHoraCurta } from './gestaoComum';

export const FALHA_ADMIN: Record<string, Chave> = {
  NOT_LINKED: 'admin.falha.NOT_LINKED', INVALID_STATE: 'admin.falha.INVALID_STATE', EXCEEDS_FREE: 'admin.falha.EXCEEDS_FREE',
  SAME_ACCOUNT: 'admin.falha.SAME_ACCOUNT', UNCHANGED: 'admin.falha.UNCHANGED', ALREADY_INACTIVE: 'admin.falha.ALREADY_INACTIVE',
  WOULD_REVERT: 'admin.falha.WOULD_REVERT', INVALID_INPUT: 'admin.falha.INVALID_INPUT', NOT_PENDING: 'admin.falha.NOT_PENDING',
  DEADLINE_NOT_REACHED: 'admin.falha.DEADLINE_NOT_REACHED', TX_FAILED: 'admin.falha.TX_FAILED', NOT_FOUND: 'admin.falha.NOT_FOUND',
  LEDGER_UNAVAILABLE: 'gestao.falha.rede', FORBIDDEN_ROLE: 'gestao.falha.papel', INTERNAL: 'gestao.falha.interna',
};

// A period past its deadline that was not expired yet gets its own message: the next step is expire, not closeNoPay
const mapaComExpirado = (f: Falha) => (f.codigo === 'INVALID_STATE' && f.dados.expired === true ? { ...FALHA_ADMIN, INVALID_STATE: 'admin.falha.INVALID_STATE_EXPIRADO' as Chave } : FALHA_ADMIN);

type Preparo =
  | { fase: 'parado' } | { fase: 'preparando'; pedido: PedidoAdmin }
  | { fase: 'pronta'; pedido: PedidoAdmin; chamada: ChamadaAdmin }
  | { fase: 'falha'; pedido: PedidoAdmin; falha: Falha } | { fase: 'divergente'; pedido: PedidoAdmin };

/** Prepares admin calls one at a time; each answer is decoded and compared with the request before it shows. */
function usePreparo(acordo: AcordoApi) {
  const [estado, setEstado] = useState<Preparo>({ fase: 'parado' });
  const ocupado = useRef(false);
  const preparar = async (pedido: PedidoAdmin) => {
    if (ocupado.current || acordo.blockchain_id == null) return;
    ocupado.current = true; setEstado({ fase: 'preparando', pedido });
    try {
      setEstado({ fase: 'pronta', pedido, chamada: await prepararChamadaAdmin(acordo.id, acordo.blockchain_id, pedido) });
    } catch (e) {
      if (e instanceof ChamadaDivergente) { console.error(e); setEstado({ fase: 'divergente', pedido }); }
      else { const f = lerFalha(e); registrarSeInesperada('Preparing the admin call', e, f); setEstado({ fase: 'falha', pedido, falha: f }); }
    } finally { ocupado.current = false; }
  };
  return { estado, preparar };
}

const ROTULO_ARG: Record<string, Chave> = {
  agreementId: 'admin.argAcordo', periodId: 'comum.periodo', amount: 'comum.valor', newFunder: 'admin.novoFinanciador',
};

/** The exact call the admin account signs: function, contract, signer, decoded arguments and the raw call data. */
export function ChamadaParaAssinar({ chamada }: { chamada: ChamadaAdmin }) {
  const t = useT(); const titulo = useRef<HTMLHeadingElement>(null);
  useEffect(() => { titulo.current?.focus(); }, [chamada]);
  return (
    <div className="pilha chamada-admin" role="region" aria-labelledby="chamada-admin-titulo">
      <h3 className="cert-sub" id="chamada-admin-titulo" tabIndex={-1} ref={titulo}>{t('admin.chamadaTitulo')}</h3>
      <p className="pequeno secundario">{t('admin.chamadaTexto')}</p>
      <dl className="gestor-doc">
        <div className="par"><dt>{t('admin.funcao')}</dt><dd className="mono">{chamada.function}</dd></div>
        {Object.entries(chamada.args).map(([k, v]) => (
          <div className="par" key={k}><dt>{ROTULO_ARG[k] ? t(ROTULO_ARG[k]) : k}</dt><dd>
            {k === 'newFunder' ? <Hash valor={String(v)} rotulo={t('admin.novoFinanciador')} curto={false} />
              : k === 'amount' ? <span className="mono">{String(v)} tinybar (<Hbar tinybar={String(v)} />)</span>
              : <span className="mono">{String(v)}</span>}
          </dd></div>
        ))}
        <div className="par"><dt>{t('admin.contrato')}</dt><dd><Hash valor={chamada.to} rotulo={t('admin.contrato')} curto={false} /></dd></div>
        <div className="par"><dt>{t('admin.assinante')}</dt><dd><Hash valor={chamada.signer} rotulo={t('admin.assinante')} curto={false} /></dd></div>
        <div className="par"><dt>{t('admin.dados')}</dt><dd><Hash valor={chamada.callData} rotulo={t('admin.dados')} /></dd></div>
      </dl>
    </div>
  );
}

function ResultadoPreparo({ estado, funcao }: { estado: Preparo; funcao: PedidoAdmin['function'] }) {
  const t = useT();
  if (estado.fase === 'parado' || estado.pedido.function !== funcao) return null;
  if (estado.fase === 'preparando') return <p role="status" className="pequeno">{t('comum.carregando')}</p>;
  if (estado.fase === 'divergente') return <AvisoInline titulo={t('admin.divergente')} />;
  if (estado.fase === 'falha') {
    const livre = estado.falha.codigo === 'EXCEEDS_FREE' && typeof estado.falha.dados.free === 'string' ? <p className="pequeno">{t('admin.saldoLivre')}: <Hbar tinybar={estado.falha.dados.free} /></p> : undefined;
    return <MensagemFalha falha={estado.falha} mapa={mapaComExpirado(estado.falha)} padrao="admin.falha.erro" extra={livre} />;
  }
  return <ChamadaParaAssinar chamada={estado.chamada} />;
}

// ------------------------------------------------------------------ periods: expire and closeNoPay

function Periodos({ acordo, preparo }: { acordo: AcordoApi; preparo: ReturnType<typeof usePreparo> }) {
  const t = useT();
  const [lista, setLista] = useState<{ tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'pronto'; periodos: PeriodoContrato[] }>({ tipo: 'carregando' });
  const [alvo, setAlvo] = useState<PeriodoContrato | null>(null);
  const [envio, setEnvio] = useState<{ fase: 'parado' | 'enviando' } | { fase: 'feito'; periodo: number; r: ResultadoExpirar } | { fase: 'falha'; falha: Falha }>({ fase: 'parado' });
  const ocupado = useRef(false); const carga = useRef<AbortController | null>(null);

  const carregar = useCallback(async () => {
    carga.current?.abort(); const c = new AbortController(); carga.current = c;
    try { const periodos = await periodosDoContrato(acordo.id, c.signal); if (!c.signal.aborted) setLista({ tipo: 'pronto', periodos }); }
    catch (e) { if (c.signal.aborted || cancelada(e)) return; console.error('Reading the contract periods failed:', e); setLista({ tipo: 'erro' }); }
  }, [acordo.id]);
  useEffect(() => { void carregar(); return () => carga.current?.abort(); }, [carregar]);

  async function expirar() {
    if (ocupado.current || !alvo) return;
    ocupado.current = true; setEnvio({ fase: 'enviando' }); const periodo = alvo.periodId;
    try { const r = await expirarPeriodo(acordo.id, periodo); setEnvio({ fase: 'feito', periodo, r }); setAlvo(null); void carregar(); }
    catch (e) { const f = lerFalha(e); registrarSeInesperada('Expiring the period', e, f); setEnvio({ fase: 'falha', falha: f }); setAlvo(null); }
    finally { ocupado.current = false; }
  }

  let corpo: ReactNode;
  if (lista.tipo === 'carregando') corpo = <div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={3} /></div>;
  else if (lista.tipo === 'erro') corpo = <ErroV2 titulo={t('admin.periodosErro')} texto={t('acordos.erroTexto')} acao={<Botao onClick={() => void carregar()}>{t('acordos.tentarDeNovo')}</Botao>} />;
  else if (lista.periodos.length === 0) corpo = <EstadoVisual tipo="vazio" titulo={t('admin.periodosVazio')} texto={t('admin.periodosVazioTexto')} />;
  else corpo = (
    <Tabela<PeriodoContrato> legenda={t('admin.periodosTitulo')} chaveLinha={p => String(p.periodId)} linhas={lista.periodos}
      colunas={[
        { chave: 'per', titulo: t('comum.periodo'), celula: p => <span className="mono">#{p.periodId}</span> },
        { chave: 'est', titulo: t('comum.estado'), celula: p => (ehEstadoPeriodo(p.state) ? <SeloEstado estado={p.state} /> : <span className="mono">{p.state}</span>) },
        { chave: 'nota', titulo: t('comum.score'), celula: p => (p.score == null ? '—' : String(p.score)), alinhar: 'fim' },
        { chave: 'prazo', titulo: t('admin.prazo'), celula: p => (
          <span className="pilha" style={{ gap: 2 }}>
            <span>{dataHoraCurta(p.approvalDeadline, t.idioma) ?? '—'}</span>
            {p.expired && <strong className="rotulo-vencido">{t('admin.vencido')}</strong>}
          </span>
        ) },
        { chave: 'acao', titulo: t('operar.acoes'), celula: p => (
          <span className="rotulo-acao">
            {p.expired && <Botao tamanho="p" onClick={() => { setEnvio({ fase: 'parado' }); setAlvo(p); }}>{t('admin.expirar')}</Botao>}
            {podeEncerrarSemPagamento(p) && <Botao tamanho="p" variante="secundario" ocupado={preparo.estado.fase === 'preparando' && preparo.estado.pedido.function === 'closeNoPay' && preparo.estado.pedido.periodId === p.periodId}
              onClick={() => void preparo.preparar({ function: 'closeNoPay', periodId: p.periodId })}>{t('admin.encerrar')}</Botao>}
          </span>
        ) },
      ]} />
  );

  const r = envio.fase === 'feito' ? envio.r : null;
  return (
    <Cartao className="c-12" titulo={t('admin.periodosTitulo')}>
      <div className="pilha">
        <p className="pequeno secundario">{t('admin.periodosTexto')}</p>
        {corpo}
        {r && r.tipo !== 'desconhecido' && envio.fase === 'feito' && (
          <AvisoInline tipo="ok" titulo={t(r.tipo === 'expirado' ? 'admin.expirado' : 'admin.jaExpirado', { periodo: envio.periodo })}>
            {r.tipo === 'expirado' && <Hash valor={r.transactionHash ?? r.transactionId} rotulo={t('comum.transacao')} />}
          </AvisoInline>
        )}
        {r?.tipo === 'desconhecido' && envio.fase === 'feito' && (
          <AvisoInline titulo={t('admin.expirarDesconhecido')}>
            <div className="pilha" style={{ gap: 6 }}>
              <span>{t('admin.expirarDesconhecidoTexto')}</span>
              <Hash valor={r.transactionId} rotulo={t('comum.transacao')} />
              <div><Botao tamanho="p" variante="secundario" onClick={() => {
                const p = lista.tipo === 'pronto' ? lista.periodos.find(x => x.periodId === envio.periodo) : undefined;
                setAlvo(p ?? { periodId: envio.periodo, state: 'PendingApproval', score: null, auditHash: null, approvalDeadline: null, expired: true });
              }}>{t('admin.conferir')}</Botao></div>
            </div>
          </AvisoInline>
        )}
        {envio.fase === 'falha' && <MensagemFalha falha={envio.falha} mapa={FALHA_ADMIN} padrao="admin.falha.erro" />}
        <ResultadoPreparo estado={preparo.estado} funcao="closeNoPay" />
      </div>
      {alvo && (
        <ConfirmarPaga aberto titulo={t('admin.expirarTitulo')} acao="expirar" ocupado={envio.fase === 'enviando'}
          rotuloConfirmar={t('admin.expirarConfirmar')} aoConfirmar={() => void expirar()} aoFechar={() => setAlvo(null)}
          itens={[
            [t('operar.nota.oQue'), t('admin.expirarOQue')],
            [t('detalhe.titulo'), `#${acordo.blockchain_id}`],
            [t('comum.periodo'), `#${alvo.periodId}`],
            [t('admin.prazo'), dataHoraCurta(alvo.approvalDeadline, t.idioma) ?? '—'],
          ]}
          aviso={<p className="pequeno secundario">{t('admin.expirarAviso')}</p>} />
      )}
    </Cartao>
  );
}

// ------------------------------------------------------------------ admin calls: refund, setFunder, deactivate

function Administracao({ acordo, preparo }: { acordo: AcordoApi; preparo: ReturnType<typeof usePreparo> }) {
  const t = useT();
  const { situacao: saldo, recarregar: recarregarSaldo } = useSaldo(acordo.id, true);
  const [valor, setValor] = useState(''); const [erroValor, setErroValor] = useState<string | null>(null);
  const [financiador, setFinanciador] = useState(''); const [erroFin, setErroFin] = useState<string | null>(null);
  const [sinc, setSinc] = useState<{ fase: 'parado' | 'lendo' } | { fase: 'feito'; changed: boolean } | { fase: 'falha'; falha: Falha }>({ fase: 'parado' });
  const livre = saldo.tipo === 'pronto' ? saldo.saldo.free : null;

  function devolver(e: FormEvent) {
    e.preventDefault();
    const v = hbarParaTinybar(valor, t.idioma);
    if (!v.ok) { setErroValor(t(`novoAcordo.erro.valor.${v.erro}` as Chave)); document.getElementById('adm-valor')?.focus(); return; }
    if (livre != null && BigInt(v.tinybar) > BigInt(livre)) { setErroValor(t('admin.erroValorLivre')); document.getElementById('adm-valor')?.focus(); return; }
    setErroValor(null); void preparo.preparar({ function: 'refund', amount: v.tinybar });
  }
  function corrigir(e: FormEvent) {
    e.preventDefault();
    if (!valida.evm(financiador)) { setErroFin(t('novoAcordo.erro.endereco')); document.getElementById('adm-fin')?.focus(); return; }
    if (financiador.trim().toLowerCase() === acordo.producer_address.toLowerCase()) { setErroFin(t('novoAcordo.erro.mesmaConta')); document.getElementById('adm-fin')?.focus(); return; }
    setErroFin(null); void preparo.preparar({ function: 'setFunder', newFunder: financiador.trim() });
  }
  async function sincronizar() {
    if (sinc.fase === 'lendo') return;
    setSinc({ fase: 'lendo' });
    try { const r = await sincronizarFinanciador(acordo.id); setSinc({ fase: 'feito', changed: r.changed }); void recarregarSaldo(); }
    catch (e) { const f = lerFalha(e); registrarSeInesperada('Syncing the funder', e, f); setSinc({ fase: 'falha', falha: f }); }
  }
  const preparando = (f: PedidoAdmin['function']) => preparo.estado.fase === 'preparando' && preparo.estado.pedido.function === f;

  return (
    <Cartao className="c-12" titulo={t('admin.chamadasTitulo')}>
      <div className="pilha">
        <p className="pequeno secundario">{t('admin.chamadasTexto')}</p>
        {saldo.tipo === 'pronto' ? (
          <dl className="resumo-num">
            <div><dt>{t('admin.saldoLivre')}</dt><dd><Hbar tinybar={saldo.saldo.free} /></dd></div>
            <div><dt>{t('admin.depositado')}</dt><dd><Hbar tinybar={saldo.saldo.deposited} /></dd></div>
            <div><dt>{t('admin.ativo')}</dt><dd>{t(saldo.saldo.active ? 'admin.sim' : 'admin.nao')}</dd></div>
            {saldo.saldo.funder && <div><dt>{t('admin.financiadorAtual')}</dt><dd><Hash valor={saldo.saldo.funder} rotulo={t('admin.financiadorAtual')} /></dd></div>}
          </dl>
        ) : saldo.tipo === 'carregando' ? <div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={1} /></div>
          : <p className="pequeno" role="status">{t('admin.periodosErro')}</p>}

        <form className="form-grade" onSubmit={devolver} noValidate aria-labelledby="adm-devolver">
          <h3 className="form-secao" id="adm-devolver">{t('admin.devolverTitulo')}</h3>
          <p className="inteira pequeno secundario">{t('admin.devolverTexto')}</p>
          <Campo id="adm-valor" rotulo={t('admin.valor')} value={valor} onChange={e => setValor(e.target.value)} erro={erroValor} inputMode="decimal" sufixo="HBAR" />
          <div className="inteira form-acoes"><Botao type="submit" variante="secundario" ocupado={preparando('refund')} disabled={preparando('refund')}>{t('admin.preparar')}</Botao>
            <span className="pequeno secundario">{t('admin.semCusto')}</span></div>
          <div className="inteira"><ResultadoPreparo estado={preparo.estado} funcao="refund" /></div>
        </form>

        <form className="form-grade" onSubmit={corrigir} noValidate aria-labelledby="adm-financiador">
          <h3 className="form-secao" id="adm-financiador">{t('admin.financiadorTitulo')}</h3>
          <p className="inteira pequeno secundario">{t('admin.financiadorTexto')}</p>
          <Campo id="adm-fin" rotulo={t('admin.novoFinanciador')} value={financiador} onChange={e => setFinanciador(e.target.value)} erro={erroFin} mono autoComplete="off" spellCheck={false} />
          <div className="inteira form-acoes"><Botao type="submit" variante="secundario" ocupado={preparando('setFunder')} disabled={preparando('setFunder')}>{t('admin.preparar')}</Botao>
            <span className="pequeno secundario">{t('admin.semCusto')}</span></div>
          <div className="inteira"><ResultadoPreparo estado={preparo.estado} funcao="setFunder" /></div>
          <div className="inteira pilha">
            <div className="form-acoes"><Botao type="button" variante="secundario" onClick={() => void sincronizar()} ocupado={sinc.fase === 'lendo'} disabled={sinc.fase === 'lendo'}>{t('admin.sincronizar')}</Botao>
              <span className="pequeno secundario">{t('admin.sincronizarTexto')}</span></div>
            {sinc.fase === 'feito' && <AvisoInline tipo={sinc.changed ? 'ok' : 'info'} titulo={t(sinc.changed ? 'admin.sincronizado' : 'admin.semMudanca')} />}
            {sinc.fase === 'falha' && <MensagemFalha falha={sinc.falha} mapa={FALHA_ADMIN} padrao="admin.sincronizarFalha" />}
          </div>
        </form>

        <div className="form-grade">
          <h3 className="form-secao" id="adm-desativar">{t('admin.desativarTitulo')}</h3>
          <p className="inteira pequeno secundario">{t('admin.desativarTexto')}</p>
          <div className="inteira form-acoes"><Botao variante="secundario" aria-describedby="adm-desativar" ocupado={preparando('deactivateAgreement')} disabled={preparando('deactivateAgreement')}
            onClick={() => void preparo.preparar({ function: 'deactivateAgreement' })}>{t('admin.preparar')}</Botao>
            <span className="pequeno secundario">{t('admin.semCusto')}</span></div>
          <div className="inteira"><ResultadoPreparo estado={preparo.estado} funcao="deactivateAgreement" /></div>
        </div>
      </div>
    </Cartao>
  );
}

function Telas({ acordo }: { acordo: AcordoApi }) {
  const preparo = usePreparo(acordo);
  return <><Periodos acordo={acordo} preparo={preparo} /><Administracao acordo={acordo} preparo={preparo} /></>;
}

export function AdministrarAcordo() {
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
        <h1>{t('admin.titulo', { id: a.id })}</h1>
        <p className="lead">{t('admin.lead')}</p>
        <div className="linha">
          <span className="rotulo-dado real">{t('comum.testnet')}</span>
          <span className="pequeno secundario">{a.producer_name}{a.station_code ? ` · ${a.station_code}` : ''}</span>
          <Link className="pequeno" to={`/v2/operar/${a.id}`}>{t('operar.titulo', { id: a.id })}</Link>
        </div>
      </header>
      <div className="grade">
        {a.blockchain_id == null
          ? <Cartao className="c-12"><EstadoVisual tipo="vazio" titulo={t('admin.naoVinculado')} texto={t('admin.naoVinculadoTexto')} /></Cartao>
          : <Telas acordo={a} />}
      </div>
    </div>
  );
}
