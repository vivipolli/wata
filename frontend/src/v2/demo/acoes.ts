/* What the demo does instead of sending. A screen that would send something (a paid server action, a wallet
 * signature, a write to the database) reaches the demo adapter or the simulated wallet, which announce here
 * what would have happened and never answer the screen; the demo page then shows "nothing was sent" and
 * restarts the screen from its initial state. Information notices (a demo limit) use the same channel. */
import type { AcaoPaga } from '../dados/custos';

export type TipoAcao =
  | 'criarAcordo' | 'vincular' | 'nota' | 'liberacao' | 'reprocessar' | 'nftPreparar' | 'medicoes' | 'importarInea' | 'conta'
  | 'deposito' | 'saque' | 'decisaoAprovar' | 'decisaoRejeitar' | 'reabertura' | 'carteira' | 'servidor' | 'linkExterno' | 'previaAno';

export interface AcaoDemo {
  tipo: TipoAcao;
  // Estimated cost of the real action, from the same table the confirmation dialog reads (dados/custos.ts)
  custo?: AcaoPaga;
  // Plain values shown with the description (an amount in tinybar, a verdict, an address)
  detalhe?: Record<string, string>;
}

type Ouvinte = (a: AcaoDemo) => void;
const ouvintes = new Set<Ouvinte>();
const historico: AcaoDemo[] = [];

export function anunciar(a: AcaoDemo): void {
  historico.push(a);
  for (const o of ouvintes) o(a);
}

export function ouvirAcoes(o: Ouvinte): () => void {
  ouvintes.add(o);
  return () => { ouvintes.delete(o); };
}

/** Everything announced on this page, in order (tests read it). */
export const acoesAnunciadas = (): readonly AcaoDemo[] => historico;

/** The answer a demo write gets: it never settles, so the screen cannot show a result that did not happen. */
export const nuncaResponde = <T,>(): Promise<T> => new Promise<T>(() => undefined);
