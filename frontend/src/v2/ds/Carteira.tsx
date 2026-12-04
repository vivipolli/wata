/* Wallet connection. Signing always happens in the wallet; this component never asks for a key.
 * Personality: the wallet flap lifts when it connects and a single glint crosses the glass pill;
 * while waiting, a small vessel fills (only while really waiting). Wrong network is explicit. */
import { useEffect, useRef } from 'react';
import { Icone, type IconeRef } from './Icone';
import { Botao } from './Botao';
import { animar, CURVA } from './movimento';
import { useT } from './i18n';

export type EstadoCarteira = 'desconectada' | 'conectando' | 'conectada' | 'redeErrada';
interface Props { estado: EstadoCarteira; conta?: string; aoConectar: () => void; aoDesconectar: () => void; aoTrocarRede?: () => void; compacta?: boolean }

export function ConexaoCarteira({ estado, conta, aoConectar, aoDesconectar, aoTrocarRede, compacta }: Props) {
  const t = useT(); const ic = useRef<IconeRef>(null); const brilho = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (estado !== 'conectada') return;
    ic.current?.animar();
    animar(brilho.current, [{ transform: 'translateX(-120%) skewX(-18deg)', opacity: 0 }, { opacity: .9, offset: .3 }, { transform: 'translateX(320%) skewX(-18deg)', opacity: 0 }], { duration: 900, easing: CURVA.mare });
  }, [estado]);
  if (estado === 'desconectada') return <Botao variante="vidro" icone="carteira" onClick={aoConectar} tamanho={compacta ? 'p' : 'm'}>{t('carteira.conectar')}</Botao>;
  if (estado === 'conectando') return (
    <span className="carteira vidro aguardando" role="status" aria-busy="true">
      <svg className="carteira-vaso" viewBox="0 0 16 20" width="16" height="20" aria-hidden="true"><path className="borda" d="M3 2h10l-1.2 15a1.6 1.6 0 0 1-1.6 1.5H5.8a1.6 1.6 0 0 1-1.6-1.5z" /><rect className="nivel" x="3" y="2" width="10" height="17" /></svg>
      <span>{t('carteira.conectando')}</span>
    </span>
  );
  if (estado === 'redeErrada') return (
    <span className="carteira rede-errada" role="alert">
      <Icone id="alerta" tamanho={20} animarEm="montar" />
      <span className="carteira-txt"><strong>{t('carteira.redeErrada')}</strong>{!compacta && <small>{t('carteira.redeErradaTexto')}</small>}</span>
      <Botao variante="secundario" tamanho="p" onClick={aoTrocarRede}>{t('carteira.trocarRede')}</Botao>
    </span>
  );
  return (
    <span className="carteira vidro conectada">
      <span ref={brilho} className="carteira-brilho" aria-hidden="true" />
      <span className="carteira-ic"><Icone ref={ic} id="carteira" tamanho={20} animarEm="nunca" /></span>
      <span className="carteira-txt"><span className="mono">{conta}</span>{!compacta && <small>{t('carteira.contaTeste')}</small>}</span>
      <span className="chip-rede">{t(compacta ? 'carteira.redeCurta' : 'comum.testnet')}</span>
      <button type="button" className="carteira-sair" onClick={aoDesconectar} aria-label={t('carteira.desconectar')}>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
      </button>
    </span>
  );
}
