/* Wallet-to-account notice in the v2 shell. Linking is always an explicit action: the wallet signs a
 * one-time message from the backend; no transaction is sent and nothing is charged. */
import { Botao, Icone, encurtar, useT, type Chave } from '../ds';
import { useAuth } from '../../contexts/AuthContext';
import { useWallet } from '../../contexts/WalletContext';
import { vinculoEmCurso, type CodigoVinculo } from '../../contexts/walletLink';

const ERRO: Record<CodigoVinculo, Chave> = {
  cancelado: 'vinculo.erro.cancelado', expirado: 'vinculo.erro.expirado', emUso: 'vinculo.erro.emUso',
  bloqueado: 'vinculo.erro.bloqueado', limite: 'vinculo.erro.limite', falha: 'vinculo.erro.falha',
};
// Errors where trying again cannot help until something else changes.
const SEM_NOVA_TENTATIVA = new Set<CodigoVinculo>(['emUso', 'bloqueado', 'limite']);

export function AvisoCarteira() {
  const t = useT(); const { user } = useAuth();
  const { addressStatus, linkState, linkWalletToAccount, connectedAddress } = useWallet();
  if (linkState.tipo === 'vinculado') {
    return <div className="faixa-prototipo" role="status"><Icone id="aprovado" tamanho={16} /><span>{t('vinculo.ok')}</span></div>;
  }
  if (addressStatus !== 'semEndereco' && addressStatus !== 'diferente') return null;
  const emCurso = vinculoEmCurso(linkState);
  const texto = linkState.tipo === 'erro' ? t(ERRO[linkState.codigo])
    : linkState.tipo === 'preparando' || linkState.tipo === 'assinando' ? t('vinculo.assinando')
    : linkState.tipo === 'enviando' ? t('vinculo.enviando')
    : addressStatus === 'diferente' ? t('vinculo.diferente', { carteira: encurtar(connectedAddress ?? ''), conta: encurtar(user?.address ?? '') })
    : t('vinculo.semEndereco');
  const podeTentar = !(linkState.tipo === 'erro' && SEM_NOVA_TENTATIVA.has(linkState.codigo));
  return (
    <div className="faixa-prototipo" role={linkState.tipo === 'erro' ? 'alert' : 'status'}>
      <Icone id="carteira" tamanho={16} />
      <span>{texto}</span>
      {podeTentar && (
        <Botao variante="secundario" tamanho="p" ocupado={emCurso} disabled={emCurso} onClick={() => { void linkWalletToAccount(); }}>
          {linkState.tipo === 'erro' ? t('vinculo.tentarDeNovo') : t('vinculo.acao')}
        </Botao>
      )}
    </div>
  );
}
