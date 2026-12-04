/* Payments across all agreements (MANAGER and INVESTOR: the global lists are open to funders for escrow
 * transparency): pending totals, the payment history and the oracle activity. The manager also
 * reconciles lost release outcomes from the ledger (free, nothing is sent), retries a failed payment
 * (paid by the server's account, after confirmation) and opens the certificate issuance of a released
 * one. Read failures of one block never hide the others. */
import '../ds/i18n-gestao';
import './telas.css';
import './gestao.css';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Botao, Cartao, Esqueleto, EstadoVisual, Hash, Tabela, useT, type Chave } from '../ds';
import { useAuth } from '../../contexts/AuthContext';
import { ErroV2 } from '../app/ErroV2';
import type { PagamentoApi } from '../dados/detalhe';
import {
  leitorPagamentos, lerFalha, podeCertificar, podeReprocessar, registrarSeInesperada, reprocessarPagamento,
  type Estatisticas, type EstatisticasOraculo, type Falha, type LogOraculo, type ResultadoLiberacao,
} from '../dados/gestao';
import { ConfirmarPaga, Hbar, MensagemFalha, dataHoraCurta } from './gestaoComum';
import { FALHA_LIBERACAO, ResultadoConciliacao, ResultadoPagamento, useConciliar } from './OperarAcordo';

type Bloco<T> = { tipo: 'carregando' } | { tipo: 'erro' } | { tipo: 'pronto'; dados: T };

function useBloco<T>(ler: () => Promise<T>, contexto: string) {
  const [b, setB] = useState<Bloco<T>>({ tipo: 'carregando' });
  const carregar = useCallback(async (silencioso = false) => {
    if (!silencioso) setB({ tipo: 'carregando' });
    try { setB({ tipo: 'pronto', dados: await ler() }); }
    catch (e) { console.error(`${contexto} failed:`, e); setB({ tipo: 'erro' }); }
  }, [ler, contexto]);
  useEffect(() => { void carregar(); }, [carregar]);
  return { b, carregar };
}

function Corpo<T>({ b, recarregar, erro, children }: { b: Bloco<T>; recarregar: () => void; erro: Chave; children: (d: T) => ReactNode }) {
  const t = useT();
  if (b.tipo === 'carregando') return <div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={3} /></div>;
  if (b.tipo === 'erro') return <ErroV2 titulo={t(erro)} texto={t('acordos.erroTexto')} acao={<Botao onClick={recarregar}>{t('acordos.tentarDeNovo')}</Botao>} />;
  return <>{children(b.dados)}</>;
}

const ler = { estatisticas: () => leitorPagamentos.estatisticas(), historico: () => leitorPagamentos.historico(50), oraculo: () => leitorPagamentos.oraculo(), logs: () => leitorPagamentos.logs(20) };

export function Pagamentos() {
  const t = useT(); const { user } = useAuth(); const gestor = user?.role === 'MANAGER';
  const est = useBloco<Estatisticas>(ler.estatisticas, 'Reading payment statistics');
  const hist = useBloco<PagamentoApi[]>(ler.historico, 'Reading the payment history');
  const orc = useBloco<EstatisticasOraculo>(ler.oraculo, 'Reading oracle statistics');
  const logs = useBloco<LogOraculo[]>(ler.logs, 'Reading oracle logs');
  const recarregarTudo = () => { void est.carregar(true); void hist.carregar(true); void orc.carregar(true); void logs.carregar(true); };
  const { estado: conc, conciliar } = useConciliar(recarregarTudo);
  const [alvo, setAlvo] = useState<PagamentoApi | null>(null);
  const [fase, setFase] = useState<{ tipo: 'parado' | 'enviando' } | { tipo: 'feito'; r: ResultadoLiberacao } | { tipo: 'falha'; falha: Falha }>({ tipo: 'parado' });
  const ocupado = useRef(false);

  async function reprocessar() {
    if (ocupado.current || !alvo) return;
    ocupado.current = true; setFase({ tipo: 'enviando' });
    try { setFase({ tipo: 'feito', r: await reprocessarPagamento(alvo.id) }); }
    catch (e) { const f = lerFalha(e); registrarSeInesperada('Retrying the payment', e, f); setFase({ tipo: 'falha', falha: f }); }
    finally { ocupado.current = false; setAlvo(null); recarregarTudo(); }
  }
  const situacao = (s: string) => (['pending', 'processing', 'completed', 'failed', 'deferred'].includes(s) ? t(`pagamentos.status.${s}` as Chave) : s);

  return (
    <div className="pagina">
      <header className="pagina-cab">
        <h1>{t('pagamentos.tituloTela')}</h1>
        <p className="lead">{t(gestor ? 'pagamentos.leadGestor' : 'pagamentos.leadFinanciador')}</p>
        <div className="linha"><span className="rotulo-dado real">{t('comum.testnet')}</span></div>
      </header>
      <div className="grade">
        <Cartao className="c-6" titulo={t('pagamentos.pendentes')}>
          <Corpo b={est.b} recarregar={() => void est.carregar()} erro="pagamentos.erroEstatisticas">{d => (
            <dl className="resumo-num" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
              <div><dt>{t('pagamentos.qtdPendentes')}</dt><dd>{d.pendingPayments}</dd></div>
              <div><dt>{t('pagamentos.valorPendente')}</dt><dd><Hbar tinybar={d.totalPendingAmount} /></dd></div>
            </dl>
          )}</Corpo>
        </Cartao>
        <Cartao className="c-6" titulo={t('pagamentos.oraculo')}>
          <Corpo b={orc.b} recarregar={() => void orc.carregar()} erro="pagamentos.erroOraculo">{d => (
            <dl className="resumo-num" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
              <div><dt>{t('pagamentos.lotesPendentes')}</dt><dd>{d.pendingBatches}</dd></div>
              <div><dt>{t('pagamentos.envios')}</dt><dd>{d.recentSubmissions}</dd></div>
              <div style={{ gridColumn: '1 / -1' }}><dt>{t('pagamentos.ultimaAtividade')}</dt><dd className="pequeno">{dataHoraCurta(d.lastActivity, t.idioma) ?? '—'}</dd></div>
            </dl>
          )}</Corpo>
        </Cartao>
        {gestor && (
          <Cartao className="c-12" titulo={t('pagamentos.conciliarTitulo')}>
            <div className="pilha">
              <p className="pequeno secundario">{t('pagamentos.conciliarTexto')}</p>
              <div className="form-acoes"><Botao variante="secundario" onClick={() => void conciliar()} ocupado={conc.fase === 'lendo'} disabled={conc.fase === 'lendo'}>{t('pagamentos.conciliar')}</Botao>
                <span className="pequeno secundario">{t('pagamentos.conciliarSemCusto')}</span></div>
              <ResultadoConciliacao estado={conc} />
              {fase.tipo === 'feito' && <ResultadoPagamento r={fase.r} aoConciliar={() => void conciliar()} />}
              {fase.tipo === 'falha' && <MensagemFalha falha={fase.falha} mapa={FALHA_LIBERACAO} padrao="operar.lib.falha.erro" />}
            </div>
          </Cartao>
        )}
        <Cartao className="c-12" titulo={t('pagamentos.historico')}>
          <Corpo b={hist.b} recarregar={() => void hist.carregar()} erro="pagamentos.erroHistorico">{lista => (lista.length === 0
            ? <EstadoVisual tipo="vazio" titulo={t('pagamentos.vazioTitulo')} texto={t('pagamentos.vazioGlobal')} />
            : <Tabela<PagamentoApi> legenda={t('pagamentos.historico')} chaveLinha={p => String(p.id)} linhas={lista}
              colunas={[
                { chave: 'd', titulo: t('comum.data'), celula: p => dataHoraCurta(p.created_at, t.idioma) ?? '—', ordenar: p => p.created_at },
                { chave: 'a', titulo: t('acordos.id'), celula: p => <Link to={`/v2/acordos/${p.agreement_id}`}>#{p.agreement_id}</Link> },
                { chave: 'per', titulo: t('comum.periodo'), celula: p => (p.period_id != null ? `#${p.period_id}` : '—') },
                { chave: 'v', titulo: t('comum.valor'), celula: p => <Hbar tinybar={p.amount} />, alinhar: 'fim' },
                { chave: 's', titulo: t('pagamentos.situacao'), celula: p => situacao(p.status) },
                { chave: 'tx', titulo: t('comum.transacao'), celula: p => (p.transaction_hash ?? p.transaction_id ? <Hash valor={(p.transaction_hash ?? p.transaction_id)!} rotulo={t('comum.transacao')} /> : '—') },
                ...(gestor ? [{ chave: 'acao', titulo: t('operar.acoes'), celula: (p: PagamentoApi) => (
                  <span className="rotulo-acao">
                    {podeReprocessar(p) && <Botao tamanho="p" variante="secundario" onClick={() => { setFase({ tipo: 'parado' }); setAlvo(p); }}>{t('operar.lib.reprocessar')}</Botao>}
                    {podeCertificar(p) && <Link className="pequeno" to={`/v2/emitir/${p.id}`}>{t('operar.emitir')}</Link>}
                    {!podeReprocessar(p) && !podeCertificar(p) && '—'}
                  </span>
                ) }] : []),
              ]} />)}</Corpo>
        </Cartao>
        <Cartao className="c-12" titulo={t('pagamentos.logs')}>
          <Corpo b={logs.b} recarregar={() => void logs.carregar()} erro="pagamentos.erroLogs">{lista => (lista.length === 0
            ? <EstadoVisual tipo="vazio" titulo={t('pagamentos.logsVazio')} texto={t('pagamentos.logsVazioTexto')} />
            : <Tabela<LogOraculo> legenda={t('pagamentos.logs')} chaveLinha={l => String(l.id)} linhas={lista}
              colunas={[
                { chave: 'd', titulo: t('comum.data'), celula: l => dataHoraCurta(l.timestamp, t.idioma) ?? '—' },
                { chave: 'a', titulo: t('pagamentos.acaoLog'), celula: l => <span className="mono">{l.action}</span> },
                { chave: 'l', titulo: t('pagamentos.lote'), celula: l => (l.batch_id != null ? `#${l.batch_id}` : '—') },
                { chave: 'tx', titulo: t('comum.transacao'), celula: l => (l.transaction_hash ? <Hash valor={l.transaction_hash} rotulo={t('comum.transacao')} /> : '—') },
              ]} />)}</Corpo>
        </Cartao>
      </div>
      {alvo && (
        <ConfirmarPaga aberto titulo={t('operar.lib.reprocessarTitulo')} acao="liberacao" ocupado={fase.tipo === 'enviando'}
          rotuloConfirmar={t('operar.lib.confirmar')} aoConfirmar={() => void reprocessar()} aoFechar={() => setAlvo(null)}
          itens={[[t('operar.nota.oQue'), t('operar.lib.oQueReprocessar')], [t('pagamentos.pagamento'), `#${alvo.id}`], [t('acordos.id'), `#${alvo.agreement_id}`], [t('comum.valor'), <Hbar tinybar={alvo.amount} />]]}
          aviso={<p className="pequeno secundario">{t('operar.lib.avisoDesconhecido')}</p>} />
      )}
    </div>
  );
}
