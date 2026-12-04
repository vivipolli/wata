/* Funder overview: agreements where this account is the funder set in the contract, their balance
 * read from the contract (exact tinybar, shown as HBAR), and the recorded deposits and releases.
 * Every number comes from a backend route; anything that could not be read says so. */
import { ErroV2 } from '../app/ErroV2';
import './telas.css';
import './financiador.css';
import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Botao, Cartao, Esqueleto, EstadoVisual, Hash, Icone, Tabela, useT } from '../ds';
import { useAuth } from '../../contexts/AuthContext';
import { funderConfere, montarHistorico, somarSaldos, usePainelFinanciador, type Evento, type LinhaFinanciador, type Totais } from '../dados/financiador';
import { pendentes } from '../dados/deposito';
import { Hbar, SoFinanciador, dataHora, rotuloAcordo } from './financiadorComum';

// Share of the deposited amount, in hundredths of a percent, computed on BigInt. Drawing only.
const fatia = (v: bigint, total: bigint) => (total > 0n && v > 0n ? Number((v * 10000n) / total) / 100 : 0);

function Distribuicao({ totais }: { totais: Totais }) {
  const t = useT();
  const partes = [
    { chave: 'lib', rotulo: t('comum.liberado'), v: totais.released, classe: 'st-liberado' },
    { chave: 'res', rotulo: t('saldo.reservado'), v: totais.committed, classe: 'st-aprovado' },
    { chave: 'reemb', rotulo: t('saldo.reembolsado'), v: totais.refunded, classe: 'st-revisao' },
    { chave: 'livre', rotulo: t('comum.saldoLivre'), v: totais.free, classe: 'st-livre' },
  ];
  if (totais.deposited <= 0n) return null;
  return (
    <div className="distribuicao">
      <p className="pequeno secundario">{t('fin.distribuicao')}</p>
      <div className="dist-barra" aria-hidden="true">
        {partes.map(p => <span key={p.chave} className={p.classe} style={{ width: `${fatia(p.v, totais.deposited)}%` }} />)}
      </div>
      <ul className="dist-legenda">
        {partes.map(p => <li key={p.chave}><span className={`dist-gota ${p.classe}`} aria-hidden="true" />{p.rotulo}: <span className="num"><Hbar tinybar={p.v} /></span></li>)}
      </ul>
    </div>
  );
}

function Resumo({ linhas, conta }: { linhas: LinhaFinanciador[]; conta: string }) {
  const t = useT();
  const { totais, lidos, total } = useMemo(() => somarSaldos(linhas, conta), [linhas, conta]);
  const tiles: { chave: string; rotulo: string; v: bigint; destaque?: boolean }[] = [
    { chave: 'dep', rotulo: t('comum.depositado'), v: totais.deposited },
    { chave: 'lib', rotulo: t('comum.liberado'), v: totais.released },
    { chave: 'reemb', rotulo: t('saldo.reembolsado'), v: totais.refunded },
    { chave: 'res', rotulo: t('saldo.reservado'), v: totais.committed },
    { chave: 'livre', rotulo: t('comum.saldoLivre'), v: totais.free, destaque: true },
  ];
  return (
    <Cartao vidro className="c-12" titulo={t('fin.totais')}>
      {lidos === 0 ? <p className="pequeno" role="status">{t('fin.totaisNenhum')}</p> : (
        <div className="pilha">
          <dl className="saldos saldos-5">
            {tiles.map(x => <div key={x.chave} className={x.destaque ? 'destaque' : undefined}><dt>{x.rotulo}</dt><dd><Hbar tinybar={x.v} /></dd></div>)}
          </dl>
          {lidos < total && <p className="pequeno" role="status">{t('fin.totaisParcial', { lidos, total })}</p>}
          <Distribuicao totais={totais} />
        </div>
      )}
      <div className="linha fin-acoes">
        <Link className="botao b-primario b-m" to="/v2/depositar"><span className="b-nivel" aria-hidden="true" /><span className="b-sup"><Icone id="deposito" tamanho={20} />{t('fin.novoDeposito')}</span></Link>
      </div>
      <p className="mini secundario fin-nota">{t('fin.reembolsoNota')}</p>
    </Cartao>
  );
}

function SituacaoLinha({ l, conta }: { l: LinhaFinanciador; conta: string }) {
  const t = useT();
  if (l.saldo.tipo !== 'pronto') return <span className="pequeno secundario">{t('fin.saldoIndisponivel')}</span>;
  if (!funderConfere(l, conta)) return <span className="pequeno">{t('fin.funderMudou')}</span>;
  return l.saldo.saldo.active && l.acordo.is_active ? <span className="pequeno">{t('fin.ativo')}</span> : <strong className="pequeno">{t('fin.inativo')}</strong>;
}

function PorAcordo({ linhas, conta }: { linhas: LinhaFinanciador[]; conta: string }) {
  const t = useT();
  const valor = (l: LinhaFinanciador, c: 'deposited' | 'released' | 'free'): ReactNode =>
    (l.saldo.tipo === 'pronto' && funderConfere(l, conta) ? <span className="num"><Hbar tinybar={l.saldo.saldo[c]} /></span> : '—');
  return (
    <Cartao className="c-12" titulo={t('fin.porAcordo')}>
      <Tabela<LinhaFinanciador> legenda={t('fin.porAcordo')} chaveLinha={l => String(l.acordo.id)} linhas={linhas}
        colunas={[
          { chave: 'acordo', titulo: t('comum.acordo'), celula: l => <Link to={`/v2/acordos/${l.acordo.id}`}>{rotuloAcordo(l.acordo)}</Link> },
          { chave: 'dep', titulo: t('comum.depositado'), celula: l => valor(l, 'deposited'), alinhar: 'fim' },
          { chave: 'lib', titulo: t('comum.liberado'), celula: l => valor(l, 'released'), alinhar: 'fim' },
          { chave: 'livre', titulo: t('comum.saldoLivre'), celula: l => valor(l, 'free'), alinhar: 'fim' },
          { chave: 'estado', titulo: t('comum.estado'), celula: l => <SituacaoLinha l={l} conta={conta} /> },
        ]} />
    </Cartao>
  );
}

function Historico({ linhas, conta }: { linhas: LinhaFinanciador[]; conta: string }) {
  const t = useT();
  const eventos = useMemo(() => montarHistorico(linhas, conta), [linhas, conta]);
  const falhas = linhas.filter(l => l.depositos === null || l.liberacoes === null).length;
  return (
    <Cartao className="c-12" titulo={t('fin.historico')}>
      {falhas > 0 && <p className="pequeno" role="status">{t('fin.historicoParcial', { n: falhas })}</p>}
      {eventos.length === 0 ? <EstadoVisual tipo="vazio" titulo={t('fin.historicoVazioTitulo')} texto={t('fin.historicoVazioTexto')} /> : (
        <ol className="historico">
          {eventos.map((e: Evento) => (
            <li key={e.chave}>
              <span className={`hist-gota ${e.tipo === 'liberacao' ? 'st-liberado' : 'st-aprovado'}`} aria-hidden="true" />
              <span className="hist-txt">
                <strong>{e.tipo === 'deposito' ? t('fin.evDeposito') : t('fin.evLiberacao')} · {rotuloAcordo(e.acordo)}</strong>
                <span className="mini secundario">{dataHora(e.data, t.idioma)}</span>
              </span>
              {e.tx ? <Hash valor={e.tx} rotulo={t('comum.transacao')} /> : <span className="mini secundario">{t('fin.semTx')}</span>}
              <span className="hist-v num"><Hbar tinybar={e.tinybar} /></span>
            </li>
          ))}
        </ol>
      )}
    </Cartao>
  );
}

function Painel() {
  const t = useT(); const { user } = useAuth();
  const conta = user?.address && /^0x[0-9a-fA-F]{40}$/.test(user.address) ? user.address : undefined;
  const { situacao, recarregar } = usePainelFinanciador(conta);
  const nPendentes = user ? pendentes.listar(String(user.id)).length : 0;

  let corpo: ReactNode;
  if (situacao.tipo === 'semConta') corpo = <EstadoVisual tipo="vazio" icone="carteira" titulo={t('fin.semContaTitulo')} texto={t('fin.semContaTexto')} />;
  else if (situacao.tipo === 'carregando') corpo = <div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={6} /></div>;
  else if (situacao.tipo === 'erro') corpo = <ErroV2 titulo={t('fin.erroTitulo')} texto={t('fin.erroTexto')} acao={<Botao onClick={() => void recarregar()}>{t('acordos.tentarDeNovo')}</Botao>} />;
  else if (situacao.linhas.length === 0) corpo = <EstadoVisual tipo="vazio" icone="escrow" titulo={t('fin.vazioTitulo')} texto={t('fin.vazioTexto')} />;
  else corpo = (
    <div className="grade">
      <Resumo linhas={situacao.linhas} conta={conta!} />
      <PorAcordo linhas={situacao.linhas} conta={conta!} />
      <Historico linhas={situacao.linhas} conta={conta!} />
    </div>
  );
  return (
    <div className="pagina">
      <header className="pagina-cab">
        <h1>{t('fin.titulo')}</h1>
        <p className="lead">{t('fin.lead')}</p>
        <div className="linha">
          <span className="rotulo-dado real">{t('comum.testnet')}</span>
          {conta && <span className="pequeno secundario linha-conta">{t('fin.conta')} · <Hash valor={conta} rotulo={t('fin.conta')} /></span>}
        </div>
        {nPendentes > 0 && (
          <p className="aviso-inline pequeno" role="status"><Icone id="alerta" tamanho={16} /><span>{t('fin.pendentes', { n: nPendentes })} <Link to="/v2/depositar">{t('fin.verPendentes')}</Link></span></p>
        )}
      </header>
      {corpo}
    </div>
  );
}

export function PainelFinanciador() {
  return <SoFinanciador><Painel /></SoFinanciador>;
}
