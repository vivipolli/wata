/* Issuance of the NFT certificate of a released payment (MANAGER): prepare (metadata and the scheduled
 * mint, paid by the server's account) -> signatures of 2 of the 3 supply-key holders in their Hedera
 * wallets -> confirm from the ledger (free). Each step says what happens and what it costs; nothing is
 * sent before the confirmation button. Where issuance is not configured on the server, the screen says
 * so and offers nothing to send. */
import '../ds/i18n-gestao';
import './telas.css';
import './gestao.css';
import './certificados.css';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Botao, Cartao, CertificadoNFT, Esqueleto, Hash, PassosTransacao, Progresso, useT, type Chave, type PassoTx } from '../ds';
import { ErroV2 } from '../app/ErroV2';
import { emitido as estaEmitido, linkNft } from '../dados/certificados';
import { conferirCertificado, etapaDoPagamento, linkAgenda, prepararCertificado, type Conferencia, type Etapa } from '../dados/emissao';
import { lerFalha, registrarSeInesperada, type Falha } from '../dados/gestao';
import { dadosDoCertificado } from './Certificados';
import { entregarCertificado, lerAssinaturas, lerEntregaDoCertificado, type Assinaturas, type Entrega, type ResultadoEntrega } from '../dados/operacoes';
import { cancelada } from '../dados/detalhe';
import { AvisoInline, ConfirmarPaga, Custo, MensagemFalha, Voltar, dataHoraCurta } from './gestaoComum';

const FALHAS: Record<string, Chave> = {
  NOT_CONFIGURED: 'emitir.falha.NOT_CONFIGURED', NOT_FOUND: 'emitir.falha.NOT_FOUND', NOT_RELEASED: 'emitir.falha.NOT_RELEASED',
  ALREADY_EXISTS: 'emitir.falha.ALREADY_EXISTS', INVALID_STATE: 'emitir.falha.INVALID_STATE', LEDGER_MISMATCH: 'emitir.falha.LEDGER_MISMATCH',
  INVALID_CID: 'emitir.falha.INVALID_CID', METADATA_TOO_LONG: 'emitir.falha.METADATA_TOO_LONG', FORBIDDEN_ROLE: 'gestao.falha.papel',
};

function LinkExterno({ href, children }: { href: string; children: ReactNode }) {
  const t = useT();
  return <a className="link-externo" href={href} target="_blank" rel="noopener noreferrer">{children} <span className="sr">({t('certificado.novaAba')})</span></a>;
}

const FALHA_ENTREGA: Record<string, Chave> = {
  NOT_MINTED: 'entrega.falha.NOT_MINTED', NOT_ASSOCIATED: 'entrega.falha.NOT_ASSOCIATED', NOT_IN_TREASURY: 'entrega.falha.NOT_IN_TREASURY',
  NO_PRODUCER_ACCOUNT: 'entrega.falha.NO_PRODUCER_ACCOUNT', TRANSFER_FAILED: 'entrega.falha.TRANSFER_FAILED', TREASURY_NOT_OPERATOR: 'entrega.falha.TREASURY_NOT_OPERATOR',
  NOT_CONFIGURED: 'emitir.falha.NOT_CONFIGURED', LEDGER_UNAVAILABLE: 'gestao.falha.rede', NOT_FOUND: 'emitir.falha.NOT_FOUND', FORBIDDEN_ROLE: 'gestao.falha.papel',
};

const quando = (unix: number | null | undefined, iso: string | null | undefined, idioma: 'pt' | 'en') =>
  dataHoraCurta(unix != null ? new Date(unix * 1000).toISOString() : iso ?? null, idioma);

/** "1 of 2" from the schedule on the Mirror Node (free): only signatures of the supply-key threshold count. */
export function ContadorAssinaturas({ certificadoId, prazoIso, aoVencer, aoExecutar }: { certificadoId: number; prazoIso: string | null | undefined; aoVencer: () => void; aoExecutar: () => void }) {
  const t = useT();
  const [s, setS] = useState<{ tipo: 'lendo' } | { tipo: 'pronto'; a: Assinaturas } | { tipo: 'falha' }>({ tipo: 'lendo' });
  const carga = useRef<AbortController | null>(null);
  const ler = useCallback(async () => {
    carga.current?.abort(); const c = new AbortController(); carga.current = c; setS({ tipo: 'lendo' });
    try { const a = await lerAssinaturas(certificadoId, c.signal); if (!c.signal.aborted) setS({ tipo: 'pronto', a }); }
    catch (e) { if (c.signal.aborted || cancelada(e)) return; console.error('Reading the schedule signatures failed:', e); setS({ tipo: 'falha' }); }
  }, [certificadoId]);
  useEffect(() => { void ler(); return () => carga.current?.abort(); }, [ler]);
  if (s.tipo === 'lendo') return <p role="status" className="pequeno">{t('comum.carregando')}</p>;
  if (s.tipo === 'falha') return <AvisoInline titulo={t('emitir.contadorFalha')}><Botao tamanho="p" variante="secundario" onClick={() => void ler()}>{t('emitir.contadorLer')}</Botao></AvisoInline>;
  const a = s.a; const prazo = quando(a.expiresAt, prazoIso, t.idioma);
  if (a.expired || a.deleted) return (
    <AvisoInline titulo={t('emitir.vencida')}><div className="pilha" style={{ gap: 6 }}><span>{t('emitir.vencidaTexto')}</span>
      <div><Botao tamanho="p" onClick={aoVencer}>{t('emitir.prepararDeNovo')}</Botao></div></div></AvisoInline>
  );
  return (
    <div className="pilha" role="group" aria-label={t('emitir.contadorTitulo')}>
      <div className="contador-assinaturas">
        <strong aria-live="polite">{t('emitir.contador', { n: a.collected, total: a.required })}</strong>
        <Botao tamanho="p" variante="secundario" onClick={() => void ler()}>{t('emitir.contadorLer')}</Botao>
      </div>
      <Progresso valor={a.collected} max={a.required} rotulo={t('emitir.contadorTitulo')} texto={t('emitir.contador', { n: a.collected, total: a.required })} />
      <p className="pequeno secundario">{prazo ? t('emitir.expiraEm', { quando: prazo }) : t('emitir.semPrazo')} {t('emitir.contadorFonte')}</p>
      {a.executed && <AvisoInline tipo="info" titulo={t('emitir.executada')}><Botao tamanho="p" onClick={aoExecutar}>{t('emitir.conferir')}</Botao></AvisoInline>}
    </div>
  );
}

/** Delivery of a minted serial from the treasury to the producer (manager side). Reads are free; the transfer is
 * paid by the server's account and sent only from the confirmation. An unknown outcome is checked, never resent blindly. */
export function EntregaAoProdutor({ certificadoId }: { certificadoId: number }) {
  const t = useT();
  const [leitura, setLeitura] = useState<{ tipo: 'lendo' } | { tipo: 'pronto'; e: Entrega } | { tipo: 'falha'; falha: Falha }>({ tipo: 'lendo' });
  const [confirmar, setConfirmar] = useState(false);
  const [envio, setEnvio] = useState<{ fase: 'parado' | 'enviando' } | { fase: 'feito'; r: ResultadoEntrega } | { fase: 'falha'; falha: Falha }>({ fase: 'parado' });
  const ocupado = useRef(false); const carga = useRef<AbortController | null>(null);
  const ler = useCallback(async () => {
    carga.current?.abort(); const c = new AbortController(); carga.current = c;
    try { const e = await lerEntregaDoCertificado(certificadoId, c.signal); if (!c.signal.aborted) setLeitura({ tipo: 'pronto', e }); }
    catch (e) { if (c.signal.aborted || cancelada(e)) return; const f = lerFalha(e); registrarSeInesperada('Reading the certificate delivery', e, f); setLeitura({ tipo: 'falha', falha: f }); }
  }, [certificadoId]);
  useEffect(() => { void ler(); return () => carga.current?.abort(); }, [ler]);
  async function entregar() {
    if (ocupado.current) return;
    ocupado.current = true; setEnvio({ fase: 'enviando' });
    try { const r = await entregarCertificado(certificadoId); setEnvio({ fase: 'feito', r }); setConfirmar(false); void ler(); }
    catch (e) { const f = lerFalha(e); registrarSeInesperada('Delivering the certificate', e, f); setEnvio({ fase: 'falha', falha: f }); setConfirmar(false); void ler(); }
    finally { ocupado.current = false; }
  }
  let corpo: ReactNode;
  if (leitura.tipo === 'lendo') corpo = <p role="status" className="pequeno">{t('entrega.lendo')}</p>;
  else if (leitura.tipo === 'falha') corpo = leitura.falha.codigo === 'NOT_CONFIGURED'
    ? <AvisoInline tipo="info" titulo={t('emitir.naoLigadoTitulo')}>{t('emitir.naoLigadoTexto')}</AvisoInline>
    : <MensagemFalha falha={leitura.falha} mapa={FALHA_ENTREGA} padrao="entrega.falhaLeitura" extra={<div><Botao tamanho="p" variante="secundario" onClick={() => void ler()}>{t('acordos.tentarDeNovo')}</Botao></div>} />;
  else {
    const e = leitura.e; const pode = !e.delivered && !!e.producerAccountId && (e.associated || e.autoAssociation);
    corpo = (
      <div className="pilha">
        <dl className="gestor-doc">
          <div className="par"><dt>{t('entrega.produtor')}</dt><dd>{e.producerAccountId ? <span className="mono">{e.producerAccountId}</span> : t('entrega.semConta')}{' '}<Hash valor={e.producerAddress} rotulo={t('acordos.produtor')} /></dd></div>
          <div className="par"><dt>{t('entrega.associacao')}</dt><dd>{t(e.associated ? 'entrega.associado' : e.autoAssociation ? 'entrega.automatica' : 'entrega.naoAssociado')}</dd></div>
          <div className="par"><dt>{t('entrega.dono')}</dt><dd>{t(e.delivered ? 'entrega.comProdutor' : 'entrega.naTesouraria')}{e.owner ? <> · <span className="mono">{e.owner}</span></> : null}</dd></div>
        </dl>
        {!e.delivered && !pode && e.producerAccountId && <p className="pequeno">{t('entrega.aguardaAssociacao')}</p>}
        {!e.delivered && <div className="form-acoes"><Botao disabled={!pode || envio.fase === 'enviando'} onClick={() => { setEnvio({ fase: 'parado' }); setConfirmar(true); }}>{t('entrega.entregar')}</Botao></div>}
        {confirmar && (
          <ConfirmarPaga aberto titulo={t('entrega.confirmarTitulo')} acao={e.associated ? 'nftEntrega' : 'nftEntregaAuto'} ocupado={envio.fase === 'enviando'}
            rotuloConfirmar={t('entrega.confirmar')} aoConfirmar={() => void entregar()} aoFechar={() => setConfirmar(false)}
            itens={[[t('operar.nota.oQue'), t('entrega.oQue')], [t('certificado.serial'), `${e.tokenId} #${e.serialNumber}`], [t('entrega.produtor'), e.producerAccountId ?? '—']]}
            aviso={<p className="pequeno secundario">{t('entrega.avisoDesconhecido')}</p>} />
        )}
      </div>
    );
  }
  const r = envio.fase === 'feito' ? envio.r : null;
  return (
    <Cartao className="c-12" titulo={t('entrega.titulo')}>
      <div className="pilha">
        <p className="pequeno secundario">{t('entrega.texto')}</p>
        {corpo}
        {r && r.tipo !== 'desconhecido' && <AvisoInline tipo="ok" titulo={t(r.tipo === 'entregue' ? 'entrega.entregue' : 'entrega.ja')}>{r.tipo === 'entregue' && <Hash valor={r.transactionHash ?? r.transactionId} rotulo={t('comum.transacao')} />}</AvisoInline>}
        {r?.tipo === 'desconhecido' && (
          <AvisoInline titulo={t('entrega.desconhecido')}><div className="pilha" style={{ gap: 6 }}><span>{t('entrega.desconhecidoTexto')}</span>
            <Hash valor={r.transactionId} rotulo={t('comum.transacao')} />
            <div><Botao tamanho="p" variante="secundario" onClick={() => setConfirmar(true)}>{t('entrega.conferir')}</Botao></div></div></AvisoInline>
        )}
        {envio.fase === 'falha' && <MensagemFalha falha={envio.falha} mapa={FALHA_ENTREGA} padrao="entrega.falha.erro" />}
      </div>
    </Cartao>
  );
}

function passos(etapa: Etapa, t: ReturnType<typeof useT>): PassoTx[] {
  const r = [t('emitir.passo1'), t('emitir.passo2'), t('emitir.passo3')];
  const i = etapa.tipo === 'preparar' ? 0 : etapa.tipo === 'assinaturas' ? 1 : etapa.tipo === 'emitido' ? 3 : etapa.tipo === 'falhou' ? 1 : 0;
  return r.map((rotulo, k) => ({ rotulo, estado: etapa.tipo === 'falhou' && k === 1 ? 'falha' : k < i ? 'feito' : k === i ? 'atual' : 'futuro' }));
}

export function EmitirCertificado() {
  const t = useT(); const { paymentId } = useParams();
  const num = paymentId != null && /^\d+$/.test(paymentId) ? Number(paymentId) : -1;
  const [etapa, setEtapa] = useState<Etapa>({ tipo: 'carregando' });
  const [confirmar, setConfirmar] = useState(false);
  const [envio, setEnvio] = useState<{ fase: 'parado' | 'enviando' | 'conferindo' } | { fase: 'falha'; falha: Falha } | { fase: 'conferido'; c: Conferencia }>({ fase: 'parado' });
  const ocupado = useRef(false);

  const carregar = useCallback(async (silencioso = false) => {
    if (num < 0) { setEtapa({ tipo: 'pagamentoNaoEncontrado' }); return; }
    if (!silencioso) setEtapa({ tipo: 'carregando' });
    setEtapa(await etapaDoPagamento(num));
  }, [num]);
  useEffect(() => { void carregar(); }, [carregar]);

  async function preparar() {
    if (ocupado.current) return;
    ocupado.current = true; setEnvio({ fase: 'enviando' });
    try { await prepararCertificado(num); setEnvio({ fase: 'parado' }); setConfirmar(false); await carregar(true); }
    catch (e) { const f = lerFalha(e); registrarSeInesperada('Preparing the certificate', e, f); setEnvio({ fase: 'falha', falha: f }); setConfirmar(false); }
    finally { ocupado.current = false; }
  }
  async function conferir(certificateId: number) {
    if (ocupado.current) return;
    ocupado.current = true; setEnvio({ fase: 'conferindo' });
    try { const c = await conferirCertificado(certificateId); setEnvio({ fase: 'conferido', c }); if (c.status !== 'awaiting_signatures') await carregar(true); }
    catch (e) { const f = lerFalha(e); registrarSeInesperada('Confirming the certificate', e, f); setEnvio({ fase: 'falha', falha: f }); }
    finally { ocupado.current = false; }
  }

  const voltar = <Voltar para="/v2/pagamentos" rotulo={t('pagamentos.tituloTela')} />;
  if (etapa.tipo === 'carregando') return <div className="pagina">{voltar}<div role="status" aria-label={t('comum.carregando')}><Esqueleto linhas={6} /></div></div>;
  if (etapa.tipo === 'pagamentoNaoEncontrado') return <div className="pagina">{voltar}<ErroV2 nivel={1} titulo={t('emitir.naoEncontradoTitulo')} texto={t('emitir.naoEncontradoTexto')} /></div>;
  if (etapa.tipo === 'integridade') return <div className="pagina">{voltar}<ErroV2 nivel={1} titulo={t('certificado.integridadeTitulo')} texto={t('certificado.integridadeTexto')} /></div>;
  if (etapa.tipo === 'erro') return <div className="pagina">{voltar}<ErroV2 nivel={1} titulo={t('emitir.erroTitulo')} texto={t('acordos.erroTexto')} acao={<Botao onClick={() => void carregar()}>{t('acordos.tentarDeNovo')}</Botao>} /></div>;

  const falha = envio.fase === 'falha' ? envio.falha : null;
  const naoConfigurado = falha?.codigo === 'NOT_CONFIGURED';
  let corpo: ReactNode;
  if (etapa.tipo === 'preparar' || etapa.tipo === 'falhou') {
    corpo = (
      <Cartao className="c-12" titulo={t(etapa.tipo === 'falhou' ? 'emitir.falhouTitulo' : 'emitir.prepararTitulo')}>
        <div className="pilha">
          {etapa.tipo === 'falhou' && <AvisoInline titulo={t('emitir.falhouAviso')}>{t('emitir.falhouTexto')}
            {envio.fase === 'conferido' && envio.c.status === 'failed' && <> {t('emitir.motivo')} <span className="mono">{envio.c.reason}</span></>}</AvisoInline>}
          <p>{t('emitir.prepararTexto')}</p>
          <Custo acao="nftPreparar" />
          <p className="pequeno secundario">{t('emitir.armazenamento')}</p>
          {naoConfigurado ? <AvisoInline tipo="info" titulo={t('emitir.naoLigadoTitulo')}>{t('emitir.naoLigadoTexto')}</AvisoInline>
            : falha && <MensagemFalha falha={falha} mapa={FALHAS} padrao="emitir.falha.erro"
              extra={falha.codigo === 'ALREADY_EXISTS' && typeof falha.dados.expiresAt === 'number' ? <p className="pequeno">{t('emitir.jaAgendada', { quando: quando(falha.dados.expiresAt, null, t.idioma) ?? '—' })}</p> : undefined} />}
          <div className="form-acoes"><Botao onClick={() => { setEnvio({ fase: 'parado' }); setConfirmar(true); }} disabled={envio.fase === 'enviando'}>{t(etapa.tipo === 'falhou' ? 'emitir.prepararDeNovo' : 'emitir.preparar')}</Botao></div>
        </div>
      </Cartao>
    );
  } else if (etapa.tipo === 'assinaturas') {
    const c = etapa.certificado; const agenda = linkAgenda(c.scheduleId);
    const conferido = envio.fase === 'conferido' ? envio.c : null;
    corpo = (
      <Cartao className="c-12" titulo={t('emitir.assinaturasTitulo')}>
        <div className="pilha">
          <p>{t('emitir.assinaturasTexto')}</p>
          <dl className="gestor-doc">
            <div className="par"><dt>{t('certificado.agendamento')}</dt><dd>{c.scheduleId ? <><Hash valor={c.scheduleId} rotulo={t('certificado.agendamento')} curto={false} />{agenda && <> <LinkExterno href={agenda}>{t('certificado.verHashscan')}</LinkExterno></>}</> : '—'}</dd></div>
            <div className="par"><dt>{t('certificado.token')}</dt><dd className="mono">{c.tokenId ?? '—'}</dd></div>
            <div className="par"><dt>{t('certificado.uri')}</dt><dd>{c.metadataUri ? <Hash valor={c.metadataUri} rotulo={t('certificado.uri')} /> : '—'}</dd></div>
            <div className="par"><dt>{t('certificado.sha256')}</dt><dd><Hash valor={c.metadataSha256} rotulo={t('certificado.sha256')} /></dd></div>
            <div className="par"><dt>{t('certificado.preparadoEm')}</dt><dd>{dataHoraCurta(c.createdAt, t.idioma) ?? '—'}</dd></div>
            <div className="par"><dt>{t('certificado.venceEm')}</dt><dd>{dataHoraCurta(c.scheduleExpiresAt ?? null, t.idioma) ?? '—'}</dd></div>
          </dl>
          <ContadorAssinaturas certificadoId={c.id} prazoIso={c.scheduleExpiresAt} aoVencer={() => { setEnvio({ fase: 'parado' }); setConfirmar(true); }} aoExecutar={() => void conferir(c.id)} />
          <ol className="lista-simples">
            <li>{t('emitir.instrucao1')}</li>
            <li>{t('emitir.instrucao2')}</li>
            <li>{t('emitir.instrucao3')}</li>
          </ol>
          <Custo acao="nftAssinatura" />
          <Custo acao="nftCunhagem" />
          <div className="form-acoes"><Botao variante="secundario" onClick={() => void conferir(c.id)} ocupado={envio.fase === 'conferindo'} disabled={envio.fase === 'conferindo'}>{t('emitir.conferir')}</Botao>
            <span className="pequeno secundario">{t('emitir.conferirSemCusto')}</span></div>
          {conferido?.status === 'awaiting_signatures' && <AvisoInline tipo="info" titulo={t('emitir.aguardando')}>{conferido.expiresAt ? t('emitir.expiraEm', { quando: dataHoraCurta(new Date(conferido.expiresAt * 1000).toISOString(), t.idioma) ?? '—' }) : t('emitir.semPrazo')}</AvisoInline>}
          {falha && <MensagemFalha falha={falha} mapa={FALHAS} padrao="emitir.falha.erro" />}
        </div>
      </Cartao>
    );
  } else {
    const c = etapa.certificado; const nft = linkNft(c.tokenId, c.serialNumber);
    corpo = (
      <>
        <Cartao className="c-12" titulo={t('certificado.placa')}>
          <CertificadoNFT d={dadosDoCertificado(c, t.idioma)} emitido={estaEmitido(c)} />
        </Cartao>
        <Cartao className="c-12">
          <AvisoInline tipo="ok" titulo={t('emitir.emitido', { serial: c.serialNumber ?? '—' })}>
            <span className="rotulo-acao">
              <Link to={`/v2/certificado/${c.paymentId}`}>{t('emitir.verCertificado')}</Link>
              {nft && <LinkExterno href={nft}>{t('certificado.verHashscan')}</LinkExterno>}
            </span>
          </AvisoInline>
        </Cartao>
        <EntregaAoProdutor certificadoId={c.id} />
      </>
    );
  }

  const ultimo = etapa.tipo === 'assinaturas' || etapa.tipo === 'emitido' || etapa.tipo === 'falhou' ? etapa.certificado : null;
  return (
    <div className="pagina">
      <header className="pagina-cab">
        {voltar}
        <h1>{t('emitir.titulo', { id: num })}</h1>
        <p className="lead">{t('emitir.lead')}</p>
        <div className="linha">
          <span className="rotulo-dado real">{t('comum.testnet')}</span>
          {ultimo && <Link className="pequeno" to={`/v2/acordos/${ultimo.agreementId}`}>{t('certificado.abrirAcordo')}</Link>}
        </div>
      </header>
      <div className="grade">
        <Cartao className="c-12"><PassosTransacao rotulo={t('emitir.passos')} passos={passos(etapa, t)} /></Cartao>
        {corpo}
      </div>
      {confirmar && (
        <ConfirmarPaga aberto titulo={t('emitir.confirmarTitulo')} acao="nftPreparar" ocupado={envio.fase === 'enviando'}
          rotuloConfirmar={t('emitir.confirmar')} aoConfirmar={() => void preparar()} aoFechar={() => setConfirmar(false)}
          itens={[[t('operar.nota.oQue'), t('emitir.oQue')], [t('pagamentos.pagamento'), `#${num}`], [t('emitir.depois'), t('emitir.depoisTexto')]]}
          aviso={<p className="pequeno secundario">{t('emitir.armazenamento')}</p>} />
      )}
    </div>
  );
}
