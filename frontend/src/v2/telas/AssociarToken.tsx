/* The producer's side of the NFT delivery (certificate detail, PRODUCER): where the minted serial is, and the
 * token association signed and paid in the producer's own wallet when the account needs it. Loads on demand,
 * only for a producer looking at a minted certificate. */
import '../ds/i18n-gestao';
import './gestao.css';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Botao, Cartao, Hash, Modal, useT, type Chave } from '../ds';
import { useAuth } from '../../contexts/AuthContext';
import { useCarteira } from '../app/carteira';
import { cancelada } from '../dados/detalhe';
import { lerFalha, registrarSeInesperada, type Falha } from '../dados/gestao';
import { lerEntregaDoCertificado, type Entrega } from '../dados/operacoes';
import { useAssociar, useDependenciasAssociar, type DepsAssociar, type EstadoAssociar } from '../dados/associacao';
import type { FalhaCarteira } from '../dados/deposito';
import { AvisoInline, Custo, MensagemFalha } from './gestaoComum';

const CARTEIRA: Record<FalhaCarteira, Chave> = {
  recusada: 'saque.carteira.recusada', redeErrada: 'dep.carteira.redeErradaTexto', semSaldo: 'saque.carteira.semSaldo',
  contaDiferente: 'dep.carteira.contaDiferenteTexto', incerta: 'assoc.incerta',
};

function Dialogo({ estado, entrega, assinar, fechar }: { estado: EstadoAssociar; entrega: Entrega; assinar: () => void; fechar: () => void }) {
  const t = useT();
  if (estado.fase === 'parado') return null;
  let corpo: ReactNode; let acoes: ReactNode = <Botao onClick={fechar}>{t('gestor.fechar')}</Botao>;
  switch (estado.fase) {
    case 'revisar': case 'assinando':
      corpo = (
        <div className="pilha">
          <p>{t('assoc.revisar')}</p>
          <dl className="gestor-doc">
            <div className="par"><dt>{t('certificado.token')}</dt><dd className="mono">{entrega.tokenId}</dd></div>
            <div className="par"><dt>{t('assoc.endereco')}</dt><dd><Hash valor={entrega.tokenEvmAddress} rotulo={t('assoc.endereco')} /></dd></div>
            <div className="par"><dt>{t('saque.funcao')}</dt><dd className="mono">associate()</dd></div>
          </dl>
          <Custo acao="nftAssociar" />
          {estado.fase === 'assinando' && <p role="status" className="pequeno">{t('saque.assinando')}</p>}
        </div>
      );
      acoes = <><Botao variante="secundario" onClick={fechar} disabled={estado.fase === 'assinando'}>{t('gestao.cancelar')}</Botao>
        <Botao onClick={assinar} ocupado={estado.fase === 'assinando'} disabled={estado.fase === 'assinando'}>{t('gestor.assinar')}</Botao></>;
      break;
    case 'aguardando': corpo = <div className="pilha"><p role="status">{t('saque.aguardando')}</p><Hash valor={estado.hash} rotulo={t('comum.transacao')} /></div>; acoes = null; break;
    case 'associado': corpo = <div className="pilha"><p role="status">{t('assoc.feito')}</p><Hash valor={estado.hash} rotulo={t('comum.transacao')} /></div>; break;
    case 'revertida': corpo = <div className="pilha"><p role="alert">{t('assoc.revertida')}</p><Hash valor={estado.hash} rotulo={t('comum.transacao')} /></div>; break;
    case 'tempo': corpo = <div className="pilha"><p role="alert">{t('assoc.tempo')}</p><Hash valor={estado.hash} rotulo={t('comum.transacao')} /></div>; break;
    case 'invalida': corpo = <p role="alert">{t('assoc.invalida')}</p>; break;
    case 'carteira': corpo = <p role="alert">{t(CARTEIRA[estado.motivo])}</p>; break;
  }
  return <Modal aberto aoFechar={fechar} titulo={t('assoc.titulo')} acoes={acoes}>{corpo}</Modal>;
}

export function EntregaDoProdutorCom({ certificadoId, deps }: { certificadoId: number; deps: DepsAssociar }) {
  const t = useT(); const { user } = useAuth(); const carteira = useCarteira();
  const [leitura, setLeitura] = useState<{ tipo: 'lendo' } | { tipo: 'pronto'; e: Entrega } | { tipo: 'falha'; falha: Falha }>({ tipo: 'lendo' });
  const carga = useRef<AbortController | null>(null);
  const ler = useCallback(async () => {
    carga.current?.abort(); const c = new AbortController(); carga.current = c;
    try { const e = await lerEntregaDoCertificado(certificadoId, c.signal); if (!c.signal.aborted) setLeitura({ tipo: 'pronto', e }); }
    catch (e) { if (c.signal.aborted || cancelada(e)) return; const f = lerFalha(e); registrarSeInesperada('Reading the certificate delivery', e, f); setLeitura({ tipo: 'falha', falha: f }); }
  }, [certificadoId]);
  useEffect(() => { void ler(); return () => carga.current?.abort(); }, [ler]);
  const entrega = leitura.tipo === 'pronto' ? leitura.e : null;
  const verificada = user?.addressVerified ? user.address : undefined;
  const { estado, abrir, assinar, fechar } = useAssociar(deps, entrega, carteira.estado === 'conectada' ? carteira.endereco : undefined, () => void ler());

  let corpo: ReactNode;
  if (leitura.tipo === 'lendo') corpo = <p role="status" className="pequeno">{t('entrega.lendo')}</p>;
  else if (leitura.tipo === 'falha') corpo = leitura.falha.codigo === 'NOT_CONFIGURED'
    ? <AvisoInline tipo="info" titulo={t('assoc.naoLigado')} />
    : <MensagemFalha falha={leitura.falha} mapa={{}} padrao="entrega.falhaLeitura" extra={<div><Botao tamanho="p" variante="secundario" onClick={() => void ler()}>{t('acordos.tentarDeNovo')}</Botao></div>} />;
  else {
    const e = leitura.e;
    if (e.delivered) corpo = <AvisoInline tipo="ok" titulo={t('assoc.naCarteira')}>{t('assoc.naCarteiraTexto', { token: e.tokenId, serial: e.serialNumber })}</AvisoInline>;
    else if (e.associated || e.autoAssociation) corpo = <AvisoInline tipo="info" titulo={t('assoc.aguardaEntrega')}>{t('assoc.aguardaEntregaTexto')}</AvisoInline>;
    else {
      let aviso: Chave | null = null;
      if (!verificada) aviso = 'saque.semCarteira';
      else if (carteira.estado !== 'conectada') aviso = 'saque.conecte';
      else if ((carteira.endereco ?? '').toLowerCase() !== e.producerAddress.toLowerCase()) aviso = 'assoc.outraCarteira';
      corpo = (
        <div className="pilha">
          <p>{t('assoc.texto')}</p>
          <Custo acao="nftAssociar" />
          <div><Botao onClick={abrir} disabled={!!aviso || estado.fase !== 'parado'}>{t('assoc.associar')}</Botao></div>
          {aviso && <p className="pequeno secundario">{t(aviso)}</p>}
        </div>
      );
    }
  }
  // The dialog outlives the reload that follows a signed association, so its outcome stays on screen
  return (
    <Cartao className="c-12" titulo={t('assoc.cartao')}>
      {corpo}
      {entrega && <Dialogo estado={estado} entrega={entrega} assinar={() => void assinar()} fechar={fechar} />}
    </Cartao>
  );
}

export function EntregaDoProdutor({ certificadoId }: { certificadoId: number }) {
  const deps = useDependenciasAssociar();
  return <EntregaDoProdutorCom certificadoId={certificadoId} deps={deps} />;
}
