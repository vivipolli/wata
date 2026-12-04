/* Agreement list (read only). Shows what the backend stores today; balances per agreement come
 * from the contract and have no read route yet (decision D2), so they are not shown here. */
import { ErroV2 } from '../app/ErroV2';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Abas, Botao, Cartao, Esqueleto, EstadoVisual, Tabela, useT, fmtNum } from '../ds';
import { useAuth } from '../../contexts/AuthContext';
import { useAcordos, type AcordoApi } from '../dados/acordos';

type Filtro = 'todos' | 'vinculados' | 'semVinculo';
const vinculado = (a: AcordoApi) => a.blockchain_id != null;

export function filtrarAcordos(acordos: AcordoApi[], filtro: Filtro): AcordoApi[] {
  if (filtro === 'vinculados') return acordos.filter(vinculado);
  if (filtro === 'semVinculo') return acordos.filter(a => !vinculado(a));
  return acordos;
}

export function ListaAcordos() {
  const t = useT(); const { user } = useAuth(); const ir = useNavigate(); const gestor = user?.role === 'MANAGER';
  const { situacao, recarregar } = useAcordos(user?.role, user?.address);
  const [filtro, setFiltro] = useState<Filtro>('todos');
  const data = (iso: string) => new Date(iso).toLocaleDateString(t.idioma === 'en' ? 'en-GB' : 'pt-BR');
  const modo = (m?: string) => (m === 'HYBRID' ? t('comum.hibrido') : m === 'AUTO' ? t('comum.automatico') : m ?? '—');

  let corpo;
  if (situacao.tipo === 'carregando') corpo = <div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={5} /></div>;
  else if (situacao.tipo === 'erro') corpo = <ErroV2 titulo={t('acordos.erroTitulo')} texto={t('acordos.erroTexto')} acao={<Botao onClick={() => void recarregar()}>{t('acordos.tentarDeNovo')}</Botao>} />;
  else if (situacao.tipo === 'semEndereco') corpo = <EstadoVisual tipo="vazio" titulo={t('acordos.semEnderecoTitulo')} texto={t('acordos.semEnderecoTexto')} />;
  else if (situacao.acordos.length === 0) corpo = <EstadoVisual tipo="vazio" titulo={t('acordos.vazioTitulo')} texto={t('acordos.vazioTexto')} />;
  else {
    const linhas = filtrarAcordos(situacao.acordos, filtro);
    corpo = (
      <Tabela<AcordoApi> legenda={t('acordos.titulo')} chaveLinha={a => String(a.id)} linhas={linhas} aoAbrir={a => ir(`/v2/acordos/${a.id}`)}
        vazio={<p className="pequeno secundario">{t('acordos.filtroVazio')}</p>}
        colunas={[
          // The accessible name starts with the visible text (WCAG 2.5.3, label in name) and adds whose agreement it is
          { chave: 'id', titulo: t('acordos.id'), celula: a => { const visivel = vinculado(a) ? `#${a.blockchain_id}` : t('acordos.semVinculo');
            return <Link to={`/v2/acordos/${a.id}`} aria-label={`${visivel}, ${t('acordos.abrir').toLowerCase()} ${a.producer_name}`}>{vinculado(a) ? <span className="mono">{visivel}</span> : <span className="secundario">{visivel}</span>}</Link>; }, ordenar: a => a.blockchain_id ?? -1 },
          { chave: 'est', titulo: t('comum.estacao'), celula: a => <span className="mono">{a.station_code ?? '—'}</span>, ordenar: a => a.station_code ?? '' },
          { chave: 'prod', titulo: t('acordos.produtor'), celula: a => a.producer_name, ordenar: a => a.producer_name },
          { chave: 'ha', titulo: t('acordos.hectares'), celula: a => fmtNum(a.hectares, t.idioma, 0), ordenar: a => a.hectares, alinhar: 'fim' },
          { chave: 'modo', titulo: t('comum.modo'), celula: a => modo(a.governance_mode), ordenar: a => a.governance_mode ?? '' },
          { chave: 'lim', titulo: t('comum.limiar'), celula: a => (a.score_threshold != null ? a.score_threshold : '—'), ordenar: a => a.score_threshold ?? -1, alinhar: 'fim' },
          { chave: 'cri', titulo: t('acordos.criadoEm'), celula: a => data(a.created_at), ordenar: a => a.created_at },
          ...(gestor ? [{ chave: 'op', titulo: t('operar.acoes'), celula: (a: AcordoApi) => <Link to={`/v2/operar/${a.id}`} onClick={e => e.stopPropagation()}>{t('operar.operar')}</Link> }] : []),
        ]} />
    );
  }

  return (
    <div className="pagina">
      <header className="pagina-cab">
        <h1>{t('acordos.titulo')}</h1>
        <p className="lead">{t('acordos.leadReal')}</p>
        <div className="linha">
          <span className="rotulo-dado real">{t('comum.testnet')}</span>
          {gestor && <Link className="botao b-primario b-p" to="/v2/novo-acordo"><span className="b-nivel" aria-hidden="true" /><span className="b-sup">{t('nav.novoAcordo')}</span></Link>}
        </div>
      </header>
      <div className="grade">
        <Cartao className="c-12" titulo={t('acordos.titulo')}
          acao={situacao.tipo === 'pronto' && situacao.acordos.length > 0 ? (
            <Abas modo="radio" tamanho="p" rotulo={t('acordos.filtro')} valor={filtro} aoMudar={setFiltro}
              abas={[{ valor: 'todos', rotulo: t('acordos.todos') }, { valor: 'vinculados', rotulo: t('acordos.vinculados') }, { valor: 'semVinculo', rotulo: t('acordos.semVinculoFiltro') }]} />
          ) : undefined}>
          {corpo}
        </Cartao>
      </div>
    </div>
  );
}
