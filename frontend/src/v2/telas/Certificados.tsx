/* NFT certificates of released payments (read only). The list shows what the signed-in user may
 * read; the detail renders the plate from the stored HIP-412 metadata plus the ledger record
 * (token id, serial, schedule, mint). HashScan links appear only for ids in the ledger's formats.
 * Every value comes from the backend; a missing one shows a dash or an explicit state. */
import { ErroV2 } from '../app/ErroV2';
import './telas.css';
import './certificados.css';
import { lazy, Suspense, type ReactNode } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Botao, Cartao, CertificadoNFT, Esqueleto, EstadoVisual, Hash, Tabela, useT, type Chave, type DadosCertificado } from '../ds';
import { scoreOnchain } from '../dados/detalhe';
import { CONFIG } from '../config';
import { formatarHbar } from '../dados/hbar';
import {
  anoDoPeriodo, emitido, lerMetadados, linkNft, linkToken, linkTransacao, useCertificado, useCertificados,
  type CertificadoApi,
} from '../dados/certificados';

// Statuses the backend writes to certificates (prepared -> scheduled -> minted, or failed)
const STATUS = ['prepared', 'scheduled', 'minted', 'failed'] as const;
type Status = typeof STATUS[number];
const ehStatus = (s: string): s is Status => (STATUS as readonly string[]).includes(s);

function StatusCert({ status }: { status: string }) {
  const t = useT();
  // Unknown statuses are shown as is rather than guessed
  return <span className={`cert-status ${ehStatus(status) ? status : ''}`}>{ehStatus(status) ? t(`certificado.status.${status}`) : status}</span>;
}

function LinkExterno({ href, children }: { href: string; children: ReactNode }) {
  const t = useT();
  return (
    <a className="link-externo" href={href} target="_blank" rel="noopener noreferrer">
      {children}{' '}<span className="sr">({t('certificado.novaAba')})</span>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5h5v5M9.5 2.5 3 9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </a>
  );
}

const dataHora = (iso: string | null, idioma: 'pt' | 'en') => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString(idioma === 'en' ? 'en-GB' : 'pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';
};

/** Plate data from the certificate; null fields show a dash on the plate. */
export function dadosDoCertificado(c: CertificadoApi, idioma: 'pt' | 'en'): DadosCertificado {
  const m = lerMetadados(c.metadata);
  return {
    estacao: c.stationCode, ano: anoDoPeriodo(c.periodStart), score: m.score, limiar: c.scoreThreshold,
    auditHash: m.auditHash, txLiberacao: m.txLiberacao, txHcs: m.txHcs, produtor: m.produtor,
    valor: m.valorTinybar != null ? formatarHbar(m.valorTinybar, idioma) : null,
    idAcordo: m.idAcordoOnchain, idPeriodo: m.idPeriodo, uri: c.metadataUri, simbolo: CONFIG.SIMBOLO,
  };
}

function Voltar() {
  const t = useT();
  return (
    <Link className="voltar pequeno" to="/v2/certificado">
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      {t('certificado.listaTitulo')}
    </Link>
  );
}

function Campo({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return <div><dt>{rotulo}</dt><dd>{children}</dd></div>;
}

function Registro({ c }: { c: CertificadoApi }) {
  const t = useT(); const sem = <span className="secundario">—</span>;
  const token = linkToken(c.tokenId); const nft = linkNft(c.tokenId, c.serialNumber); const mint = linkTransacao(c.mintTransactionHash);
  const ok = emitido(c);
  return (
    <Cartao className="c-6" titulo={t('certificado.registroTitulo')}>
      <p className="pequeno secundario">{t(ok ? 'certificado.emitidoTexto' : ehStatus(c.status) ? `certificado.explica.${c.status}` : 'certificado.explica.desconhecido')}</p>
      <dl className="cert-campos">
        <Campo rotulo={t('comum.estado')}><StatusCert status={c.status} /></Campo>
        <Campo rotulo={t('certificado.serial')}>{c.serialNumber != null ? (nft ? <LinkExterno href={nft}><span className="mono">#{c.serialNumber}</span></LinkExterno> : <span className="mono">#{c.serialNumber}</span>) : sem}</Campo>
        <Campo rotulo={t('certificado.preparadoEm')}>{dataHora(c.createdAt, t.idioma) ?? sem}</Campo>
        <Campo rotulo={t('certificado.emitidoEm')}>{dataHora(c.mintedAt, t.idioma) ?? sem}</Campo>
        {c.deliveredAt && <Campo rotulo={t('certificado.entregueEm')}>{dataHora(c.deliveredAt, t.idioma)}</Campo>}
      </dl>
      <details className="cert-tecnico">
        <summary>{t('certificado.detalhesTecnicos')}</summary>
        <dl className="cert-campos">
          <Campo rotulo={t('certificado.token')}>{c.tokenId ? (token ? <LinkExterno href={token}><span className="mono">{c.tokenId}</span></LinkExterno> : <span className="mono">{c.tokenId}</span>) : sem}</Campo>
          <Campo rotulo={t('certificado.mint')}>{c.mintTransactionHash ? <><Hash valor={c.mintTransactionHash} rotulo={t('certificado.mint')} />{mint && <LinkExterno href={mint}>{t('certificado.verHashscan')}</LinkExterno>}</> : sem}</Campo>
          <Campo rotulo={t('certificado.agendamento')}>{c.scheduleId ? <Hash valor={c.scheduleId} rotulo={t('certificado.agendamento')} curto={false} /> : sem}</Campo>
          <Campo rotulo={t('certificado.uri')}>{c.metadataUri ? <Hash valor={c.metadataUri} rotulo={t('certificado.uri')} /> : sem}</Campo>
          <Campo rotulo={t('certificado.sha256')}><Hash valor={c.metadataSha256} rotulo={t('certificado.sha256')} /></Campo>
        </dl>
      </details>
    </Cartao>
  );
}

// Properties the reader understands, in this order, with a translated label; everything else is technical
const LEGIVEIS = ['onchainAgreementId', 'periodId', 'producerAddress', 'amountTinybar', 'score', 'releasedAt'] as const;
const TECNICAS: Record<string, Chave> = {
  agreementId: 'certificado.prop.agreementId', auditHash: 'comum.hashAuditoria', releaseTransactionId: 'certificado.prop.releaseTransactionId',
  releaseTransactionHash: 'certificado.prop.releaseTransactionHash', hcsTransactionId: 'certificado.prop.hcsTransactionId',
};
const RESULTADOS: Record<string, Chave> = { completed: 'certificado.resultado.completed', deferred: 'certificado.resultado.deferred' };
const ATRIBUTOS: Record<string, Chave> = { period: 'comum.periodo', outcome: 'certificado.atributo.outcome' };

/** One property shown for people: translated label and a formatted value; null when the value has no readable form. */
export function propriedadeLegivel(chave: string, valor: unknown, idioma: 'pt' | 'en', t: ReturnType<typeof useT>): [string, ReactNode] | null {
  switch (chave) {
    case 'onchainAgreementId': return typeof valor === 'number' ? [t('certificado.prop.onchainAgreementId'), `#${valor}`] : null;
    case 'periodId': return typeof valor === 'number' ? [t('comum.periodo'), `#${valor}`] : null;
    case 'producerAddress': return typeof valor === 'string' && valor ? [t('cert.produtor'), <Hash valor={valor} rotulo={t('cert.produtor')} />] : null;
    case 'amountTinybar': { const v = typeof valor === 'string' ? formatarHbar(valor, idioma) : null; return v ? [t('certificado.prop.amountTinybar'), <span className="num">{v} <small>HBAR</small></span>] : null; }
    case 'score': { const n = scoreOnchain(valor); return n == null ? null : [t('comum.score'), `${n} / 100`]; }
    case 'releasedAt': { const d = dataLocal(valor, idioma); return d ? [t('certificado.prop.releasedAt'), d] : null; }
    default: return null;
  }
}

const dataLocal = (v: unknown, idioma: 'pt' | 'en') => {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString(idioma === 'en' ? 'en-GB' : 'pt-BR', { dateStyle: 'long', timeStyle: 'short' });
};

function Metadados({ c }: { c: CertificadoApi }) {
  const t = useT(); const m = lerMetadados(c.metadata); const sem = <span className="secundario">—</span>;
  const props = (objetoDe(objetoDe(c.metadata)?.properties)) ?? {};
  const liberacao = linkTransacao(m.txLiberacao);
  const legiveis = LEGIVEIS.flatMap(k => { const r = propriedadeLegivel(k, props[k], t.idioma, t); return r ? [[k, r] as const] : []; });
  const mostradas = new Set(legiveis.map(([k]) => k));
  // Technical or unknown keys, and readable keys whose value did not parse, stay available as recorded
  const tecnicas = m.propriedades.filter(([k]) => !mostradas.has(k as typeof LEGIVEIS[number]));
  // Name and description in the screen's language, built from the recorded fields; the recorded English text is under the technical details
  const nome = m.idAcordoOnchain != null && m.idPeriodo != null ? t('certificado.nomeLegivel', { acordo: m.idAcordoOnchain, periodo: m.idPeriodo }) : m.nome;
  const descricao = m.descricao ? t('certificado.descricaoLegivel') : null;
  return (
    <Cartao className="c-6" titulo={t('certificado.metadadosTitulo')}>
      <dl className="cert-campos">
        <Campo rotulo={t('certificado.nome')}>{nome ? <span className="quebra">{nome}</span> : sem}</Campo>
        <Campo rotulo={t('certificado.criador')}>{m.criador ? <span className="quebra">{m.criador}</span> : sem}</Campo>
        <div className="inteira"><dt>{t('certificado.descricao')}</dt><dd>{descricao ? <span className="quebra">{descricao}</span> : sem}</dd></div>
      </dl>
      <h3 className="cert-sub">{t('certificado.propriedades')}</h3>
      {legiveis.length === 0 ? <p className="pequeno secundario">{t('certificado.semCampos')}</p> : (
        <dl className="cert-campos">{legiveis.map(([k, [rotulo, v]]) => <Campo key={k} rotulo={rotulo}>{v}</Campo>)}</dl>
      )}
      {m.atributos.length > 0 && (
        <dl className="cert-campos">{m.atributos.map(([k, v], i) => (
          <Campo key={`${k}-${i}`} rotulo={ATRIBUTOS[k] ? t(ATRIBUTOS[k]) : k}>
            <span className="quebra">{k === 'outcome' && RESULTADOS[v] ? t(RESULTADOS[v]) : k === 'period' ? `#${v}` : v}</span>
          </Campo>
        ))}</dl>
      )}
      {liberacao && <p className="pequeno"><LinkExterno href={liberacao}>{t('certificado.verLiberacao')}</LinkExterno></p>}
      <details className="cert-tecnico">
        <summary>{t('certificado.detalhesTecnicos')}</summary>
        <p className="pequeno secundario">{t('cert.padrao')}</p>
        <dl className="cert-campos">
          <Campo rotulo={t('certificado.textoGravado')}><span className="quebra">{m.nome ?? '—'}</span></Campo>
          <Campo rotulo={t('certificado.formato')}>{m.formato ? <span className="mono">{m.formato}</span> : sem}</Campo>
          <div className="inteira"><dt>{t('certificado.descricaoGravada')}</dt><dd><span className="quebra">{m.descricao ?? '—'}</span></dd></div>
          <Campo rotulo={t('certificado.imagem')}>{m.imagem ? <Hash valor={m.imagem} rotulo={t('certificado.imagem')} /> : sem}</Campo>
          <Campo rotulo={t('certificado.tipoImagem')}>{m.tipo ? <span className="mono">{m.tipo}</span> : sem}</Campo>
        </dl>
        {tecnicas.length > 0 && (
          <dl className="cert-campos">{tecnicas.map(([k, v]) => (
            <Campo key={k} rotulo={TECNICAS[k] ? t(TECNICAS[k]) : k}>{v.length > 24 ? <Hash valor={v} rotulo={TECNICAS[k] ? t(TECNICAS[k]) : k} /> : <span className="mono quebra">{v}</span>}</Campo>
          ))}</dl>
        )}
      </details>
    </Cartao>
  );
}

const objetoDe = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

// The producer's delivery card (association in the wallet) loads on demand: only producers of a minted certificate need it
const EntregaDoProdutor = lazy(() => import('./AssociarToken').then(m => ({ default: m.EntregaDoProdutor })));

export function CertificadoDetalhe({ paymentId }: { paymentId: string }) {
  const t = useT(); const { user } = useAuth(); const produtor = user?.role === 'PRODUCER';
  const num = /^\d+$/.test(paymentId) ? Number(paymentId) : -1;
  const { situacao, recarregar } = useCertificado(num);
  if (situacao.tipo === 'carregando') return <div className="pagina"><Voltar /><div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={6} /></div></div>;
  if (situacao.tipo === 'naoEncontrado') return <div className="pagina"><Voltar /><ErroV2 nivel={1} titulo={t('certificado.naoEncontradoTitulo')} texto={t('certificado.naoEncontradoTexto')} /></div>;
  if (situacao.tipo === 'enderecoNaoVerificado') return <div className="pagina"><Voltar /><EstadoVisual tipo="vazio" nivel={1} titulo={t('certificado.enderecoTitulo')} texto={t('certificado.enderecoTexto')} /></div>;
  if (situacao.tipo === 'integridade') return <div className="pagina"><Voltar /><ErroV2 nivel={1} titulo={t('certificado.integridadeTitulo')} texto={t('certificado.integridadeTexto')} /></div>;
  if (situacao.tipo === 'naoEmitido') return <div className="pagina"><Voltar /><EstadoVisual tipo="vazio" nivel={1} titulo={t('certificado.naoEmitidoTitulo')} texto={t('certificado.naoEmitidoTexto')} /></div>;
  if (situacao.tipo === 'indisponivel') return <div className="pagina"><Voltar /><EstadoVisual tipo="vazio" nivel={1} titulo={t('certificado.indisponivelTitulo')} texto={t('certificado.indisponivelTexto')} /></div>;
  if (situacao.tipo === 'erro') return <div className="pagina"><Voltar /><ErroV2 nivel={1} titulo={t('certificado.erroTitulo')} texto={t('certificado.erroTexto')} acao={<Botao onClick={() => void recarregar()}>{t('acordos.tentarDeNovo')}</Botao>} /></div>;
  const c = situacao.certificado;
  return (
    <div className="pagina">
      <header className="pagina-cab">
        <Voltar />
        <h1>{t('cert.titulo')}</h1>
        <div className="linha">
          <span className="rotulo-dado real">{t('comum.testnet')}</span>
          <Link className="pequeno" to={`/v2/acordos/${c.agreementId}`}>{t('certificado.abrirAcordo')}</Link>
        </div>
      </header>
      <div className="grade">
        <Cartao className="c-12" titulo={t('certificado.placa')}>
          <CertificadoNFT d={dadosDoCertificado(c, t.idioma)} emitido={emitido(c)} />
          <p className="pequeno secundario cert-nota">{t('certificado.fonteCampos')}</p>
        </Cartao>
        {produtor && emitido(c) && <Suspense fallback={<div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={2} /></div>}><EntregaDoProdutor certificadoId={c.id} /></Suspense>}
        <Registro c={c} />
        <Metadados c={c} />
      </div>
    </div>
  );
}

function AvisoIlegiveis({ ids }: { ids: number[] }) {
  const t = useT();
  if (ids.length === 0) return null;
  return (
    <div className="cert-aviso" role="alert">
      <strong>{t('certificado.ilegiveisTitulo', { n: ids.length })}</strong>{' '}
      <span>{t('certificado.ilegiveisTexto', { ids: ids.map(id => `#${id}`).join(', ') })}</span>
    </div>
  );
}

export function CertificadosLista() {
  const t = useT(); const ir = useNavigate();
  const { situacao, recarregar, carregarMais } = useCertificados();
  let corpo: ReactNode;
  if (situacao.tipo === 'carregando') corpo = <div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={4} /></div>;
  else if (situacao.tipo === 'indisponivel') corpo = <EstadoVisual tipo="vazio" titulo={t('certificado.indisponivelTitulo')} texto={t('certificado.indisponivelTexto')} />;
  else if (situacao.tipo === 'enderecoNaoVerificado') corpo = <EstadoVisual tipo="vazio" titulo={t('certificado.enderecoTitulo')} texto={t('certificado.enderecoTexto')} />;
  else if (situacao.tipo === 'erro') corpo = <ErroV2 titulo={t('certificado.listaErroTitulo')} texto={t('certificado.erroTexto')} acao={<Botao onClick={() => void recarregar()}>{t('acordos.tentarDeNovo')}</Botao>} />;
  else if (situacao.certificados.length === 0 && situacao.ilegiveis.length === 0 && situacao.proximo == null) corpo = <EstadoVisual tipo="vazio" titulo={t('certificado.vazioTitulo')} texto={t('certificado.vazioTexto')} />;
  else {
    corpo = (
      <>
        <AvisoIlegiveis ids={situacao.ilegiveis.map(c => c.paymentId)} />
        {situacao.certificados.length > 0 && (
          <Tabela<CertificadoApi> legenda={t('certificado.listaTitulo')} chaveLinha={c => String(c.id)} linhas={situacao.certificados}
            aoAbrir={c => ir(`/v2/certificado/${c.paymentId}`)}
            colunas={[
              { chave: 'cert', titulo: t('certificado.colCertificado'), celula: c => <Link to={`/v2/certificado/${c.paymentId}`}>{t('certificado.doPagamento', { id: c.paymentId })}</Link> },
              { chave: 'acordo', titulo: t('acordos.id'), celula: c => { const v = lerMetadados(c.metadata).idAcordoOnchain; return v == null ? '—' : `#${v}`; } },
              { chave: 'periodo', titulo: t('comum.periodo'), celula: c => { const v = lerMetadados(c.metadata).idPeriodo; return v == null ? '—' : `#${v}`; } },
              { chave: 'valor', titulo: t('comum.valor'), alinhar: 'fim', celula: c => {
                const v = lerMetadados(c.metadata).valorTinybar; const f = v != null ? formatarHbar(v, t.idioma) : null;
                return f == null ? '—' : <span className="num">{f}{' '}<small>HBAR</small></span>;
              } },
              { chave: 'estado', titulo: t('comum.estado'), celula: c => <StatusCert status={c.status} /> },
              { chave: 'nft', titulo: t('certificado.serial'), celula: c => (emitido(c) ? <span className="mono">{c.tokenId} #{c.serialNumber}</span> : '—') },
            ]} />
        )}
        {situacao.proximo != null && (
          <div className="cert-mais">
            {situacao.mais === 'erro' && <p className="pequeno" role="alert">{t('certificado.maisErro')}</p>}
            <Botao onClick={() => void carregarMais()} disabled={situacao.mais === 'carregando'}>
              {t(situacao.mais === 'carregando' ? 'certificado.maisCarregando' : situacao.mais === 'erro' ? 'acordos.tentarDeNovo' : 'certificado.mais')}
            </Botao>
          </div>
        )}
      </>
    );
  }
  return (
    <div className="pagina">
      <header className="pagina-cab">
        <h1>{t('certificado.listaTitulo')}</h1>
        <div className="linha"><span className="rotulo-dado real">{t('comum.testnet')}</span><span className="pequeno secundario">{t('certificado.listaLead')}</span></div>
      </header>
      <div className="grade"><Cartao className="c-12">{corpo}</Cartao></div>
    </div>
  );
}

/** /v2/certificado lists; /v2/certificado/:paymentId shows one. */
export function TelaCertificado() {
  const { paymentId } = useParams();
  return paymentId == null ? <CertificadosLista /> : <CertificadoDetalhe key={paymentId} paymentId={paymentId} />;
}
