/* State of one manager decision: prepare on the backend, check in the browser, show the document, sign in the
 * wallet only on an explicit action, then confirm from the ledger (retrying while the Mirror Node catches up). */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useConfig, useSendTransaction } from 'wagmi';
import { getGasPrice } from 'wagmi/actions';
import { APP_CHAIN } from '../../config/rede';
import { enviarPeloRelay } from '../app/relay';
import {
  clienteDecisao, codigoDaFalha, verificarChamada, verificarReabertura, valido, TENTATIVAS_CONFIRMACAO,
  type ChamadaDecisao, type ChamadaReabertura, type CodigoDecisao, type Escolha, type FalhaVerificacao, type ItemDecisao,
} from './gestor';

// What the wallet signs: a decision (approve, reject) or a reopening, both anchored by the gate
type Chamada = ChamadaDecisao | ChamadaReabertura;

export interface DepsDecisao {
  preparar: (agreementId: number, periodId: number, veredito: 'approve' | 'reject') => Promise<unknown>;
  // Prepares the gate reopen call with the manager's written reason
  reabrir: (agreementId: number, periodId: number, motivo: string) => Promise<unknown>;
  enviar: (tx: { to: `0x${string}`; data: `0x${string}`; account: `0x${string}` }) => Promise<`0x${string}`>;
  confirmar: (evidenceHash: string, transactionHash: string) => Promise<{ status: string; executedOnEscrow: boolean }>;
  esperar: (ms: number) => Promise<void>;
}

export type FaseDecisao =
  | { fase: 'parado' }
  | { fase: 'preparando'; item: ItemDecisao; veredito: Escolha }
  | { fase: 'revisar'; item: ItemDecisao; veredito: Escolha; chamada: Chamada }
  | { fase: 'assinando'; item: ItemDecisao; veredito: Escolha; chamada: Chamada }
  | { fase: 'confirmando'; item: ItemDecisao; veredito: Escolha; chamada: Chamada; hash: `0x${string}`; tentativa: number }
  | { fase: 'concluido'; item: ItemDecisao; veredito: Escolha; hash: `0x${string}`; executada: boolean }
  | { fase: 'aindaNaoVisivel'; item: ItemDecisao; veredito: Escolha; chamada: Chamada; hash: `0x${string}` }
  | { fase: 'verificacao'; item: ItemDecisao; veredito: Escolha; falha: FalhaVerificacao }
  | { fase: 'carteira'; item: ItemDecisao; veredito: Escolha; recusou: boolean }
  | { fase: 'falha'; item: ItemDecisao; veredito: Escolha; codigo: CodigoDecisao; motivo?: string; hash?: `0x${string}` };

/** What of an error is safe to log when its request held the reason text: kind, message and HTTP status, never the request. */
const semCorpo = (e: unknown) => ({ name: (e as { name?: string })?.name, message: (e as { message?: string })?.message, status: (e as { response?: { status?: number } })?.response?.status });

const recusouNaCarteira = (e: unknown) => {
  const t = `${(e as { name?: string })?.name ?? ''} ${(e as { message?: string })?.message ?? ''}`;
  return /UserRejected|rejected|denied/i.test(t) || (e as { code?: number })?.code === 4001;
};

export function useDependenciasDecisao(): DepsDecisao {
  const config = useConfig();
  const { sendTransactionAsync } = useSendTransaction();
  return useMemo(() => ({
    preparar: clienteDecisao.preparar,
    reabrir: clienteDecisao.reabrir,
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

  // The reason the manager wrote for a reopening, shown again before signing
  const [motivo, setMotivo] = useState('');

  const preparar = useCallback(async (item: ItemDecisao, veredito: Escolha, texto?: string) => {
    if (ocupado.current || !delegado) return;
    ocupado.current = true;
    setEstado({ fase: 'preparando', item, veredito });
    try {
      let c: unknown; let falha: FalhaVerificacao | null;
      if (veredito === 'reopen') {
        const escrito = texto ?? '';
        setMotivo(escrito.trim());
        c = await deps.reabrir(item.agreementId, item.periodId, escrito.trim());
        falha = await verificarReabertura(c, { item, delegado, motivo: escrito });
      } else {
        c = await deps.preparar(item.agreementId, item.periodId, veredito);
        falha = await verificarChamada(c, { item, veredito, delegado });
      }
      if (falha) { setEstado({ fase: 'verificacao', item, veredito, falha }); return; }
      setEstado({ fase: 'revisar', item, veredito, chamada: c as Chamada });
    } catch (e) {
      const f = codigoDaFalha(e);
      // The request of a reopening carries the written reason: it never reaches the console, only what failed
      if (f.codigo === 'DESCONHECIDO' || f.codigo === 'INTERNAL') console.error('Preparing the decision failed:', veredito === 'reopen' ? semCorpo(e) : e);
      setEstado({ fase: 'falha', item, veredito, codigo: f.codigo, motivo: f.motivo });
    } finally { ocupado.current = false; }
  }, [deps, delegado]);

  const confirmarAte = useCallback(async (item: ItemDecisao, veredito: Escolha, chamada: Chamada, hash: `0x${string}`) => {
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
  return { estado, motivo, preparar, assinar, tentarConfirmarDeNovo, fechar };
}
