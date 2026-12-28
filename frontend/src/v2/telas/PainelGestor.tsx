/* Manager decisions through the CoorRe mandate: periods awaiting approval within their deadline, the decision
 * document shown before signing, signature in the delegate wallet, confirmation read from the ledger. */
import { ErroV2 } from '../app/ErroV2';
import { SemAcesso } from '../app/SemAcesso';
import './gestor.css';
import { useCallback, useEffect, useState } from 'react';
import { Botao, Cartao, Esqueleto, EstadoVisual, Hash, Modal, useT, type Chave } from '../ds';
import { useAuth } from '../../contexts/AuthContext';
import { useCarteira } from '../app/carteira';
import { Link } from 'react-router-dom';
import { leitorPendentes, listarPeriodosGestor, MOTIVO_MAX, MOTIVO_MIN, type PeriodoAEncerrar, type PeriodoPendente, type PeriodoReabrivel, type PeriodoReaberto, type Veredito } from '../dados/gestor';
import { useDecisao, useDependenciasDecisao, type DepsDecisao, type FaseDecisao } from '../dados/useDecisao';

type Lista = { tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'pronto'; itens: PeriodoPendente[]; aEncerrar: PeriodoAEncerrar[]; reabriveis: PeriodoReabrivel[]; reabertos: PeriodoReaberto[] };

const MENSAGEM: Record<string, Chave> = {
  WALLET_NOT_VERIFIED: 'gestor.erro.WALLET_NOT_VERIFIED', NOT_A_DELEGATE: 'gestor.erro.NOT_A_DELEGATE', OUT_OF_SCOPE: 'gestor.erro.OUT_OF_SCOPE',
  VERDICT_NOT_ALLOWED: 'gestor.erro.VERDICT_NOT_ALLOWED', MANDATE_NOT_ACTIVE: 'gestor.erro.MANDATE_NOT_ACTIVE', PERIOD_NOT_PENDING: 'gestor.erro.PERIOD_NOT_PENDING',
  DEADLINE_PASSED: 'gestor.erro.DEADLINE_PASSED', WOULD_REVERT: 'gestor.erro.WOULD_REVERT', TRANSACTION_FAILED: 'gestor.erro.TRANSACTION_FAILED',
  NOT_A_DECISION: 'gestor.erro.NOT_A_DECISION', DECISION_MISMATCH: 'gestor.erro.DECISION_MISMATCH', DECISION_NOT_FOUND: 'gestor.erro.DECISION_NOT_FOUND',
  AGREEMENT_NOT_FOUND: 'gestor.erro.AGREEMENT_NOT_FOUND', NOT_LINKED: 'gestor.erro.NOT_LINKED', LEDGER_UNAVAILABLE: 'gestor.erro.LEDGER_UNAVAILABLE',
  INTERNAL: 'gestor.erro.INTERNAL', DESCONHECIDO: 'gestor.erro.DESCONHECIDO',
  INVALID_REASON: 'gestor.erro.INVALID_REASON', PERIOD_NOT_BELOW_THRESHOLD: 'gestor.erro.PERIOD_NOT_BELOW_THRESHOLD', SUBMITTER_CANNOT_REOPEN: 'gestor.erro.SUBMITTER_CANNOT_REOPEN',
  REOPEN_LIMIT_REACHED: 'gestor.erro.REOPEN_LIMIT_REACHED', AGREEMENT_INACTIVE: 'gestor.erro.AGREEMENT_INACTIVE', CONTRACT_PAUSED: 'gestor.erro.CONTRACT_PAUSED',
};
const VERIFICACAO: Record<string, Chave> = {
  formato: 'gestor.verif.formato', escolha: 'gestor.verif.escolha', chamada: 'gestor.verif.chamada', evidencia: 'gestor.verif.evidencia', delegado: 'gestor.verif.delegado', motivo: 'gestor.verif.motivo',
};

function Decisao({ estado, motivo, assinar, tentarDeNovo, fechar }: { estado: FaseDecisao; motivo: string; assinar: () => void; tentarDeNovo: () => void; fechar: () => void }) {
  const t = useT();
  if (estado.fase === 'parado') return null;
  const reabrir = estado.veredito === 'reopen';
  const titulo = reabrir ? t('gestor.tituloReabrir') : estado.veredito === 'approve' ? t('gestor.tituloAprovar') : t('gestor.tituloRejeitar');
  let corpo; let acoes;
  if (estado.fase === 'preparando') corpo = <p role="status">{t(reabrir ? 'gestor.reabrir.preparando' : 'gestor.preparando')}</p>;
  else if (estado.fase === 'revisar' || estado.fase === 'assinando') {
    const d = estado.chamada.document;
    corpo = (
      <div className="pilha">
        <p>{t(reabrir ? 'gestor.reabrir.revisarTexto' : 'gestor.revisarTexto')}</p>
        <dl className="gestor-doc">
          <dt>{t('gestor.doc.veredito')}</dt><dd><strong>{d.verdict === 'approve' ? t('gestor.aprovar') : d.verdict === 'reopen' ? t('gestor.reabrir') : t('gestor.rejeitar')}</strong></dd>
          <dt>{t('gestor.doc.acordo')}</dt><dd className="mono">#{d.agreementId}</dd>
          <dt>{t('gestor.doc.periodo')}</dt><dd className="mono">{d.periodId}</dd>
          <dt>{t('gestor.doc.score')}</dt><dd className="mono">{d.score}</dd>
          <dt>{t('gestor.doc.hashAuditoria')}</dt><dd><Hash valor={d.auditHash} rotulo={t('gestor.doc.hashAuditoria')} curto /></dd>
          {d.verdict === 'reopen' && <><dt>{t('gestor.reabrir.motivoDoc')}</dt><dd>{motivo}</dd></>}
          <dt>{t('gestor.doc.mandato')}</dt><dd><Hash valor={d.mandateId} rotulo={t('gestor.doc.mandato')} curto /></dd>
          <dt>{t('gestor.doc.delegado')}</dt><dd><Hash valor={d.delegate} rotulo={t('gestor.doc.delegado')} curto /></dd>
          <dt>{t('gestor.doc.evidencia')}</dt><dd><Hash valor={estado.chamada.evidenceHash} rotulo={t('gestor.doc.evidencia')} curto /></dd>
        </dl>
        <p className="pequeno secundario">{t(reabrir ? 'gestor.reabrir.verificado' : 'gestor.verificado')}</p>
      </div>
    );
    acoes = <><Botao variante="secundario" onClick={fechar} disabled={estado.fase === 'assinando'}>{t('gestor.cancelar')}</Botao>
      <Botao onClick={assinar} ocupado={estado.fase === 'assinando'}>{t('gestor.assinar')}</Botao></>;
  } else if (estado.fase === 'confirmando') corpo = <p role="status">{t('gestor.confirmando', { n: estado.tentativa })}</p>;
  else if (estado.fase === 'concluido') {
    corpo = <div className="pilha"><p role="status">{estado.executada ? t(reabrir ? 'gestor.reabrir.concluidoExecutada' : 'gestor.concluidoExecutada') : t(reabrir ? 'gestor.reabrir.concluidoRegistrada' : 'gestor.concluidoRegistrada')}</p><Hash valor={estado.hash} rotulo={t('gestor.transacao')} curto /></div>;
    acoes = <Botao onClick={fechar}>{t('gestor.fechar')}</Botao>;
  } else if (estado.fase === 'aindaNaoVisivel') {
    corpo = <div className="pilha"><p role="alert">{t('gestor.aindaNaoVisivel')}</p><Hash valor={estado.hash} rotulo={t('gestor.transacao')} curto /></div>;
    acoes = <><Botao variante="secundario" onClick={fechar}>{t('gestor.fechar')}</Botao><Botao onClick={tentarDeNovo}>{t('gestor.tentarConfirmar')}</Botao></>;
  } else if (estado.fase === 'verificacao') {
    corpo = <p role="alert">{t(VERIFICACAO[estado.falha])}</p>;
    acoes = <Botao onClick={fechar}>{t('gestor.fechar')}</Botao>;
  } else if (estado.fase === 'carteira') {
    corpo = <p role="alert">{estado.recusou ? t('gestor.carteiraRecusou') : t('gestor.carteiraFalhou')}</p>;
    acoes = <Botao onClick={fechar}>{t('gestor.fechar')}</Botao>;
  } else {
    corpo = <div className="pilha"><p role="alert">{t(MENSAGEM[estado.codigo] ?? 'gestor.erro.DESCONHECIDO')}</p>
      {estado.motivo && <p className="pequeno secundario">{t('gestor.motivo')} <span className="mono">{estado.motivo}</span></p>}
      {estado.hash && <Hash valor={estado.hash} rotulo={t('gestor.transacao')} curto />}</div>;
    acoes = <Botao onClick={fechar}>{t('gestor.fechar')}</Botao>;
  }
  return <Modal aberto aoFechar={fechar} titulo={titulo} acoes={acoes}>{corpo}</Modal>;
}

/** Periods nobody can approve any more, or rejected / under review: each needs expire or closeNoPay on its agreement. */
function AEncerrar({ itens }: { itens: PeriodoAEncerrar[] }) {
  const t = useT();
  return (
    <Cartao className="c-12" titulo={t('gestor.aEncerrarTitulo', { n: itens.length })}>
      <div className="pilha">
        <p className="pequeno secundario">{t('gestor.aEncerrarTexto')}</p>
        <ul className="gestor-lista">
          {itens.map(p => (
            <li key={`${p.agreementId}-${p.periodId}`} className="gestor-item">
              <div className="gestor-info">
                <strong>{t('gestor.itemTitulo', { acordo: p.onchainId, periodo: p.periodId })}</strong>
                <span className="pequeno secundario">{p.producerName}{p.stationCode ? ` · ${p.stationCode}` : ''}</span>
                <span className="pequeno"><strong className="rotulo-vencido">{t(p.state === 'PendingApproval' ? 'gestor.aEncerrar.vencido' : p.state === 'Rejected' ? 'gestor.aEncerrar.rejeitado' : 'gestor.aEncerrar.revisao')}</strong></span>
                {p.state === 'PendingApproval' && p.approvalDeadline && <span className="pequeno">{t('gestor.prazo')} <time dateTime={p.approvalDeadline}>{new Date(p.approvalDeadline).toLocaleString(t.idioma === 'en' ? 'en-GB' : 'pt-BR', { timeZoneName: 'short' })}</time></span>}
              </div>
              <div className="gestor-acoes">
                <Link className="botao b-primario b-m" to={`/v2/administrar/${p.agreementId}`}><span className="b-nivel" aria-hidden="true" /><span className="b-sup">{t(p.state === 'PendingApproval' ? 'gestor.aEncerrar.irExpirar' : 'gestor.aEncerrar.irEncerrar')}</span></Link>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </Cartao>
  );
}

/** Scores below the threshold the manager may reopen. */
function Reabriveis({ itens, desabilitado, aoReabrir }: { itens: PeriodoReabrivel[]; desabilitado: boolean; aoReabrir: (p: PeriodoReabrivel) => void }) {
  const t = useT();
  return (
    <Cartao className="c-12" titulo={t('gestor.reabriveisTitulo', { n: itens.length })}>
      <div className="pilha">
        <p className="pequeno secundario">{t('gestor.reabriveisTexto')}</p>
        <ul className="gestor-lista">
          {itens.map(p => (
            <li key={`${p.agreementId}-${p.periodId}`} className="gestor-item">
              <div className="gestor-info">
                <strong>{t('gestor.itemTitulo', { acordo: p.onchainId, periodo: p.periodId })}</strong>
                <span className="pequeno secundario">{p.producerName}{p.stationCode ? ` · ${p.stationCode}` : ''}</span>
                <span className="pequeno">{t('gestor.itemScore', { score: p.score ?? '—', limiar: p.scoreThreshold ?? '—' })}</span>
                {(p.reopenings ?? 0) > 0 && <span className="pequeno">{t('gestor.reaberturas', { n: p.reopenings ?? 0 })}</span>}
              </div>
              <div className="gestor-acoes"><Botao variante="secundario" disabled={desabilitado} onClick={() => aoReabrir(p)}>{t('gestor.reabrir')}</Botao></div>
            </li>
          ))}
        </ul>
      </div>
    </Cartao>
  );
}

/** Periods the manager reopened: they wait for a new score, which is computed on the operation screen. */
function Reabertos({ itens }: { itens: PeriodoReaberto[] }) {
  const t = useT();
  return (
    <Cartao className="c-12" titulo={t('gestor.reabertosTitulo', { n: itens.length })}>
      <div className="pilha">
        <p className="pequeno secundario">{t('gestor.reabertosTexto')}</p>
        <ul className="gestor-lista">
          {itens.map(p => {
            const datas = p.de && p.ate ? `&de=${p.de}&ate=${p.ate}` : '';
            return (
              <li key={`${p.agreementId}-${p.periodId}`} className="gestor-item">
                <div className="gestor-info">
                  <strong>{t('gestor.itemTitulo', { acordo: p.onchainId, periodo: p.periodId })}</strong>
                  <span className="pequeno secundario">{p.producerName}{p.stationCode ? ` · ${p.stationCode}` : ''}</span>
                  <span className="pequeno">{t('gestor.reaberturas', { n: p.reopenings ?? 1 })}</span>
                </div>
                <div className="gestor-acoes">
                  <Link className="botao b-primario b-m" to={`/v2/operar/${p.agreementId}?reabrir=${p.periodId}${datas}`}><span className="b-nivel" aria-hidden="true" /><span className="b-sup">{t('gestor.novoScore')}</span></Link>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </Cartao>
  );
}

/** Asks the reason of a reopening; the text is checked here and again by the server. */
function MotivoReabertura({ item, aoPreparar, aoCancelar }: { item: PeriodoReabrivel; aoPreparar: (motivo: string) => void; aoCancelar: () => void }) {
  const t = useT();
  const [texto, setTexto] = useState(''); const [erro, setErro] = useState(false);
  const enviar = () => {
    const n = texto.trim().length;
    if (n < MOTIVO_MIN || n > MOTIVO_MAX) { setErro(true); return; }
    aoPreparar(texto);
  };
  return (
    <Modal aberto aoFechar={aoCancelar} titulo={t('gestor.reabrir.titulo')}
      acoes={<><Botao variante="secundario" onClick={aoCancelar}>{t('gestor.cancelar')}</Botao><Botao onClick={enviar}>{t('gestor.reabrir.preparar')}</Botao></>}>
      <div className="pilha">
        <p className="pequeno">{t('gestor.itemTitulo', { acordo: item.onchainId, periodo: item.periodId })} · {t('gestor.itemScore', { score: item.score ?? '—', limiar: item.scoreThreshold ?? '—' })}</p>
        <div className={`campo ${erro ? 'com-erro' : ''}`}>
          <label htmlFor="reabrir-motivo">{t('gestor.reabrir.campo')}</label>
          <textarea id="reabrir-motivo" className="gestor-motivo" rows={5} maxLength={MOTIVO_MAX + 200} value={texto} aria-invalid={erro ? true : undefined}
            aria-describedby="reabrir-motivo-a" onChange={e => { setTexto(e.target.value); setErro(false); }} />
          <p id="reabrir-motivo-a" className={erro ? 'campo-erro' : 'campo-ajuda'}><span>{erro ? t('gestor.reabrir.erro') : t('gestor.reabrir.ajuda')}</span></p>
        </div>
      </div>
    </Modal>
  );
}

export function PainelGestorCom({ deps, agora }: { deps: DepsDecisao; agora: () => number }) {
  const t = useT(); const { user } = useAuth(); const carteira = useCarteira();
  const [lista, setLista] = useState<Lista>({ tipo: 'carregando' });
  const delegado = user?.addressVerified ? user.address : undefined;
  const { estado, motivo, preparar, assinar, tentarConfirmarDeNovo, fechar } = useDecisao(deps, delegado);
  const [reabrindo, setReabrindo] = useState<PeriodoReabrivel | null>(null);

  const carregar = useCallback(async () => {
    setLista({ tipo: 'carregando' });
    try { const r = await listarPeriodosGestor(agora(), leitorPendentes); setLista({ tipo: 'pronto', itens: r.pendentes, aEncerrar: r.aEncerrar, reabriveis: r.reabriveis, reabertos: r.reabertos }); }
    catch (e) { console.error('Listing pending periods failed:', e); setLista({ tipo: 'erro' }); }
  }, [agora]);
  // Only managers decide: other roles see the notice below and the list is never requested
  const gestor = user?.role === 'MANAGER';
  useEffect(() => { if (gestor) void carregar(); }, [carregar, gestor]);
  const fecharERecarregar = () => { const fim = estado.fase === 'concluido'; fechar(); if (fim) void carregar(); };

  if (!gestor) return <SemAcesso papeis={['MANAGER']} />;

  // The delegate wallet must be linked by signature and be the one connected now
  let aviso: Chave | null = null;
  if (!delegado) aviso = 'gestor.semCarteiraVerificada';
  else if (carteira.estado !== 'conectada') aviso = 'gestor.conecteCarteira';
  else if ((carteira.endereco ?? '').toLowerCase() !== delegado.toLowerCase()) aviso = 'gestor.outraCarteira';

  let corpo;
  if (lista.tipo === 'carregando') corpo = <div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={4} /></div>;
  else if (lista.tipo === 'erro') corpo = <ErroV2 titulo={t('gestor.erroListaTitulo')} texto={t('gestor.erroListaTexto')} acao={<Botao onClick={() => void carregar()}>{t('acordos.tentarDeNovo')}</Botao>} />;
  else if (lista.itens.length === 0) corpo = <EstadoVisual tipo="vazio" titulo={t('gestor.vazioTitulo')} texto={t('gestor.vazioTexto')} />;
  else corpo = (
    <ul className="gestor-lista">
      {lista.itens.map(p => (
        <li key={`${p.agreementId}-${p.periodId}`} className="gestor-item">
          <div className="gestor-info">
            <strong>{t('gestor.itemTitulo', { acordo: p.onchainId, periodo: p.periodId })}</strong>
            <span className="pequeno secundario">{p.producerName}{p.stationCode ? ` · ${p.stationCode}` : ''}</span>
            <span className="pequeno">{t('gestor.itemScore', { score: p.score ?? '—', limiar: p.scoreThreshold ?? '—' })}</span>
            <span className="pequeno">{t('gestor.prazo')} <time dateTime={p.approvalDeadline}>{new Date(p.approvalDeadline).toLocaleString(t.idioma === 'en' ? 'en-GB' : 'pt-BR', { timeZoneName: 'short' })}</time></span>
          </div>
          <div className="gestor-acoes">
            <Botao variante="secundario" disabled={!!aviso} onClick={() => void preparar(p, 'reject' as Veredito)}>{t('gestor.rejeitar')}</Botao>
            <Botao disabled={!!aviso} onClick={() => void preparar(p, 'approve' as Veredito)}>{t('gestor.aprovar')}</Botao>
          </div>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="pagina">
      <header className="pagina-cab">
        <h1>{t('gestor.titulo')}</h1>
        <p className="lead">{t('gestor.lead')}</p>
        <div className="linha"><span className="rotulo-dado real">{t('comum.testnet')}</span></div>
      </header>
      {aviso && <p className="gestor-aviso" role="alert">{t(aviso)}</p>}
      <div className="grade">
        {lista.tipo === 'pronto' && lista.aEncerrar.length > 0 && <AEncerrar itens={lista.aEncerrar} />}
        {lista.tipo === 'pronto' && lista.reabriveis.length > 0 && <Reabriveis itens={lista.reabriveis} desabilitado={!!aviso} aoReabrir={setReabrindo} />}
        {lista.tipo === 'pronto' && lista.reabertos.length > 0 && <Reabertos itens={lista.reabertos} />}
        <Cartao className="c-12" titulo={t('gestor.pendentes')}>{corpo}</Cartao>
      </div>
      {reabrindo && <MotivoReabertura item={reabrindo} aoCancelar={() => setReabrindo(null)} aoPreparar={m => { const item = reabrindo; setReabrindo(null); void preparar(item, 'reopen', m); }} />}
      <Decisao estado={estado} motivo={motivo} assinar={() => void assinar()} tentarDeNovo={() => void tentarConfirmarDeNovo()} fechar={fecharERecarregar} />
    </div>
  );
}

export function PainelGestor() {
  const deps = useDependenciasDecisao();
  return <PainelGestorCom deps={deps} agora={Date.now} />;
}
