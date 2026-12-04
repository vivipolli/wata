/* State of one manager decision: prepare on the backend, check in the browser, show the document, sign in the
 * wallet only on an explicit action, then confirm from the ledger (retrying while the Mirror Node catches up). */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useConfig, useSendTransaction } from 'wagmi';
import { getGasPrice } from 'wagmi/actions';
import { APP_CHAIN } from '../../config/rede';
import { enviarPeloRelay } from '../app/relay';
import {
  clienteDecisao, codigoDaFalha, verificarChamada, valido, TENTATIVAS_CONFIRMACAO,
  type ChamadaDecisao, type CodigoDecisao, type FalhaVerificacao, type PeriodoPendente, type Veredito,
} from './gestor';

export interface DepsDecisao {
  preparar: (agreementId: number, periodId: number, veredito: Veredito) => Promise<unknown>;
  enviar: (tx: { to: `0x${string}`; data: `0x${string}`; account: `0x${string}` }) => Promise<`0x${string}`>;
  confirmar: (evidenceHash: string, transactionHash: string) => Promise<{ status: string; executedOnEscrow: boolean }>;
  esperar: (ms: number) => Promise<void>;
}

export type FaseDecisao =
  | { fase: 'parado' }
  | { fase: 'preparando'; item: PeriodoPendente; veredito: Veredito }
  | { fase: 'revisar'; item: PeriodoPendente; veredito: Veredito; chamada: ChamadaDecisao }
  | { fase: 'assinando'; item: PeriodoPendente; veredito: Veredito; chamada: ChamadaDecisao }
  | { fase: 'confirmando'; item: PeriodoPendente; veredito: Veredito; chamada: ChamadaDecisao; hash: `0x${string}`; tentativa: number }
  | { fase: 'concluido'; item: PeriodoPendente; veredito: Veredito; hash: `0x${string}`; executada: boolean }
  | { fase: 'aindaNaoVisivel'; item: PeriodoPendente; veredito: Veredito; chamada: ChamadaDecisao; hash: `0x${string}` }
  | { fase: 'verificacao'; item: PeriodoPendente; veredito: Veredito; falha: FalhaVerificacao }
  | { fase: 'carteira'; item: PeriodoPendente; veredito: Veredito; recusou: boolean }
  | { fase: 'falha'; item: PeriodoPendente; veredito: Veredito; codigo: CodigoDecisao; motivo?: string; hash?: `0x${string}` };

const recusouNaCarteira = (e: unknown) => {
  const t = `${(e as { name?: string })?.name ?? ''} ${(e as { message?: string })?.message ?? ''}`;
  return /UserRejected|rejected|denied/i.test(t) || (e as { code?: number })?.code === 4001;
};

export function useDependenciasDecisao(): DepsDecisao {
  const config = useConfig();
  const { sendTransactionAsync } = useSendTransaction();
  return useMemo(() => ({
    preparar: clienteDecisao.preparar,
    // No value is sent with a decision; the gas price comes from the relay itself
    enviar: tx => enviarPeloRelay({
      precoDoGas: () => getGasPrice(config, { chainId: APP_CHAIN.id }),
      enviar: t => sendTransactionAsync({ ...t, chainId: APP_CHAIN.id }),
    }, tx),
    confirmar: clienteDecisao.confirmar,
    esperar: ms => new Promise(r => window.setTimeout(r, ms)),
  }), [config, sendTransactionAsync]);
}

export function useDecisao(deps: DepsDecisao, delegado: string | undefined) {
  const [estado, setEstado] = useState<FaseDecisao>({ fase: 'parado' });
  const ocupado = useRef(false);

  const preparar = useCallback(async (item: PeriodoPendente, veredito: Veredito) => {
    if (ocupado.current || !delegado) return;
    ocupado.current = true;
    setEstado({ fase: 'preparando', item, veredito });
    try {
      const c = await deps.preparar(item.agreementId, item.periodId, veredito);
      const falha = await verificarChamada(c, { item, veredito, delegado });
      if (falha) { setEstado({ fase: 'verificacao', item, veredito, falha }); return; }
      setEstado({ fase: 'revisar', item, veredito, chamada: c as ChamadaDecisao });
    } catch (e) {
      const f = codigoDaFalha(e);
      if (f.codigo === 'DESCONHECIDO' || f.codigo === 'INTERNAL') console.error('Preparing the decision failed:', e);
      setEstado({ fase: 'falha', item, veredito, codigo: f.codigo, motivo: f.motivo });
    } finally { ocupado.current = false; }
  }, [deps, delegado]);

  const confirmarAte = useCallback(async (item: PeriodoPendente, veredito: Veredito, chamada: ChamadaDecisao, hash: `0x${string}`) => {
    for (let tentativa = 1; tentativa <= TENTATIVAS_CONFIRMACAO; tentativa++) {
      setEstado({ fase: 'confirmando', item, veredito, chamada, hash, tentativa });
      try {
        const r = await deps.confirmar(chamada.evidenceHash, hash);
        setEstado({ fase: 'concluido', item, veredito, hash, executada: r?.executedOnEscrow === true });
        return;
      } catch (e) {
        const f = codigoDaFalha(e);
        if (f.codigo === 'NOT_VISIBLE_YET' || f.codigo === 'LEDGER_UNAVAILABLE') {
          if (tentativa < TENTATIVAS_CONFIRMACAO) { await deps.esperar(f.reenviarEmMs ?? 5000); continue; }
          setEstado({ fase: 'aindaNaoVisivel', item, veredito, chamada, hash });
          return;
        }
        if (f.codigo === 'DESCONHECIDO' || f.codigo === 'INTERNAL') console.error('Confirming the decision failed:', e);
        setEstado({ fase: 'falha', item, veredito, codigo: f.codigo, motivo: f.motivo, hash });
        return;
      }
    }
  }, [deps]);

  const assinar = useCallback(async () => {
    if (ocupado.current || estado.fase !== 'revisar' || !delegado) return;
    ocupado.current = true;
    const { item, veredito, chamada } = estado;
    setEstado({ fase: 'assinando', item, veredito, chamada });
    let hash: `0x${string}`;
    try {
      const h = await deps.enviar({ to: chamada.to, data: chamada.data, account: delegado as `0x${string}` });
      if (!valido.hashTx(h)) throw new Error('The wallet returned no transaction hash');
      hash = h;
    } catch (e) {
      const recusou = recusouNaCarteira(e);
      if (!recusou) console.error('Sending the decision failed:', e);
      setEstado({ fase: 'carteira', item, veredito, recusou });
      ocupado.current = false;
      return;
    }
    try { await confirmarAte(item, veredito, chamada, hash); } finally { ocupado.current = false; }
  }, [deps, delegado, estado, confirmarAte]);

  const tentarConfirmarDeNovo = useCallback(async () => {
    if (ocupado.current || estado.fase !== 'aindaNaoVisivel') return;
    ocupado.current = true;
    const { item, veredito, chamada, hash } = estado;
    try { await confirmarAte(item, veredito, chamada, hash); } finally { ocupado.current = false; }
  }, [estado, confirmarAte]);

  const fechar = useCallback(() => { if (!ocupado.current) setEstado({ fase: 'parado' }); }, []);
  return { estado, preparar, assinar, tentarConfirmarDeNovo, fechar };
}
