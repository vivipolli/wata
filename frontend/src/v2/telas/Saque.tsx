/* Withdraw button and dialog of the producer dashboard: the producer's wallet signs withdrawPending() on
 * the escrow. The dialog shows the amount, the contract and that the wallet shows the network fee before
 * signing; nothing is sent before "sign in the wallet". */
import type { ReactNode } from 'react';
import { Botao, Hash, Modal, useT, type Chave } from '../ds';
import { useAuth } from '../../contexts/AuthContext';
import { useCarteira } from '../app/carteira';
import { formatarHbar } from '../dados/hbar';
import { useDependenciasSaque, useSaque, type DepsSaque, type EstadoSaque } from '../dados/saque';
import type { FalhaCarteira } from '../dados/deposito';
import { MensagemFalha } from './gestaoComum';

const CARTEIRA: Record<FalhaCarteira, Chave> = {
  recusada: 'saque.carteira.recusada', redeErrada: 'dep.carteira.redeErradaTexto', semSaldo: 'saque.carteira.semSaldo',
  contaDiferente: 'dep.carteira.contaDiferenteTexto', incerta: 'saque.carteira.incerta',
};
const FALHA_PREPARO: Record<string, Chave> = {
  no_wallet: 'saque.falha.no_wallet', nothing_to_withdraw: 'saque.falha.nothing_to_withdraw', ledger_unavailable: 'saque.falha.ledger_unavailable',
  FORBIDDEN_ROLE: 'gestao.falha.papel',
};

function Dialogo({ estado, assinar, fechar }: { estado: EstadoSaque; assinar: () => void; fechar: () => void }) {
  const t = useT();
  if (estado.fase === 'parado') return null;
  const valor = 'chamada' in estado ? formatarHbar(estado.chamada.amountTinybar, t.idioma) : null;
  let corpo: ReactNode; let acoes: ReactNode = <Botao onClick={fechar}>{t('gestor.fechar')}</Botao>;
  switch (estado.fase) {
    case 'preparando': corpo = <p role="status">{t('saque.preparando')}</p>; acoes = null; break;
    case 'revisar': case 'assinando':
      corpo = (
        <div className="pilha">
          <p>{t('saque.revisar')}</p>
          <dl className="gestor-doc">
            <div className="par"><dt>{t('comum.valor')}</dt><dd><strong className="num">{valor} HBAR</strong></dd></div>
            <div className="par"><dt>{t('saque.contrato')}</dt><dd><Hash valor={estado.chamada.contract} rotulo={t('saque.contrato')} curto /></dd></div>
            <div className="par"><dt>{t('saque.funcao')}</dt><dd className="mono">withdrawPending()</dd></div>
            <div className="par"><dt>{t('saque.destino')}</dt><dd><Hash valor={estado.chamada.signer} rotulo={t('saque.destino')} curto /></dd></div>
          </dl>
          <p className="pequeno secundario">{t('saque.taxa')}</p>
          {estado.fase === 'assinando' && <p role="status" className="pequeno">{t('saque.assinando')}</p>}
        </div>
      );
      acoes = <><Botao variante="secundario" onClick={fechar} disabled={estado.fase === 'assinando'}>{t('gestao.cancelar')}</Botao>
        <Botao onClick={assinar} ocupado={estado.fase === 'assinando'} disabled={estado.fase === 'assinando'}>{t('gestor.assinar')}</Botao></>;
      break;
    case 'aguardando': corpo = <div className="pilha"><p role="status">{t('saque.aguardando')}</p><Hash valor={estado.hash} rotulo={t('comum.transacao')} curto /></div>; acoes = null; break;
    case 'sacado': corpo = <div className="pilha"><p role="status">{t('saque.sacado', { valor: valor ?? '—' })}</p><Hash valor={estado.hash} rotulo={t('comum.transacao')} curto /></div>; break;
    case 'revertida': corpo = <div className="pilha"><p role="alert">{t('saque.revertida')}</p><Hash valor={estado.hash} rotulo={t('comum.transacao')} curto /></div>; break;
    case 'tempo': corpo = <div className="pilha"><p role="alert">{t('saque.tempo')}</p><Hash valor={estado.hash} rotulo={t('comum.transacao')} curto /></div>; break;
    case 'invalida': corpo = <p role="alert">{t('saque.invalida')}</p>; break;
    case 'carteira': corpo = <p role="alert">{t(CARTEIRA[estado.motivo])}</p>; break;
    case 'falhaPreparo': corpo = <MensagemFalha falha={estado.falha} mapa={FALHA_PREPARO} padrao="saque.falha.erro" />; break;
  }
  return <Modal aberto aoFechar={fechar} titulo={t('saque.titulo')} acoes={acoes}>{corpo}</Modal>;
}

export function SaqueCom({ deps, aoTerminar }: { deps: DepsSaque; aoTerminar: () => void }) {
  const t = useT(); const { user } = useAuth(); const carteira = useCarteira();
  const verificada = user?.addressVerified ? user.address : undefined;
  const { estado, preparar, assinar, fechar } = useSaque(deps, verificada, aoTerminar);
  let aviso: Chave | null = null;
  if (!verificada) aviso = 'saque.semCarteira';
  else if (carteira.estado !== 'conectada') aviso = 'saque.conecte';
  else if ((carteira.endereco ?? '').toLowerCase() !== verificada.toLowerCase()) aviso = 'saque.outraCarteira';
  return (
    <div className="pilha" style={{ gap: 6 }}>
      <div><Botao onClick={() => void preparar()} disabled={!!aviso || estado.fase !== 'parado'}>{t('saque.sacar')}</Botao></div>
      {aviso && <p className="pequeno secundario">{t(aviso)}</p>}
      <Dialogo estado={estado} assinar={() => void assinar()} fechar={fechar} />
    </div>
  );
}

export function Saque({ aoTerminar }: { aoTerminar: () => void }) {
  const deps = useDependenciasSaque();
  return <SaqueCom deps={deps} aoTerminar={aoTerminar} />;
}
