/* Period status badge, for the 9 on-chain states of PESEscrowV3 (PeriodState enum order: None, PendingApproval,
 * Approved, Released, Rejected, InReview, ClosedNoPay, BelowThreshold, Reopened). Icon + label, never colour alone.
 * Personality: each state moves like what it means. Awaiting turns the hourglass, approved closes
 * its ring, released lets the leaf go, rejected draws its cross with a contained tremor, review
 * breathes its dots, closed settles with weight. On a state change the new tint spreads from the
 * icon like dye in water (transform + opacity). */
import { useEffect, useRef } from 'react';
import { Icone, type IconeId, type IconeRef } from './Icone';
import { animar, CURVA } from './movimento';
import { useT } from './i18n';

export type EstadoPeriodo = 'None' | 'PendingApproval' | 'Approved' | 'Released' | 'Rejected' | 'InReview' | 'ClosedNoPay' | 'BelowThreshold' | 'Reopened';
export const ESTADOS: EstadoPeriodo[] = ['None', 'PendingApproval', 'InReview', 'Approved', 'Released', 'Rejected', 'BelowThreshold', 'Reopened', 'ClosedNoPay'];
// States that end without payment. Below threshold ends the period unless the manager reopens it (at most twice, then it is final); closed is final after a manager rejection or review.
export const ESTADOS_FINAIS_SEM_PAGAMENTO: EstadoPeriodo[] = ['BelowThreshold', 'ClosedNoPay'];
const MAPA: Record<EstadoPeriodo, { icone: IconeId; classe: string }> = {
  None: { icone: 'calendario', classe: 'st-nenhum' },
  PendingApproval: { icone: 'prazo', classe: 'st-pendente' },
  InReview: { icone: 'em-revisao', classe: 'st-revisao' },
  Approved: { icone: 'aprovado', classe: 'st-aprovado' },
  Released: { icone: 'liberacao', classe: 'st-liberado' },
  Rejected: { icone: 'rejeitado', classe: 'st-rejeitado' },
  ClosedNoPay: { icone: 'bloco', classe: 'st-encerrado' },
  BelowThreshold: { icone: 'alerta', classe: 'st-abaixo' },
  Reopened: { icone: 'ciclo', classe: 'st-reaberto' },
};

export function SeloEstado({ estado, animarAoMontar = false, tecnico = false }: { estado: EstadoPeriodo; animarAoMontar?: boolean; tecnico?: boolean }) {
  const t = useT(); const ic = useRef<IconeRef>(null); const tinta = useRef<HTMLSpanElement>(null);
  const primeiro = useRef(true);
  useEffect(() => {
    if (primeiro.current) { primeiro.current = false; if (!animarAoMontar) return; }
    ic.current?.animar();
    animar(tinta.current, [{ transform: 'scale(0)', opacity: .9 }, { transform: 'scale(1)', opacity: 0 }], { duration: 700, easing: CURVA.corrente });
  }, [estado]); // eslint-disable-line react-hooks/exhaustive-deps
  const m = MAPA[estado];
  return (
    <span className={`selo ${m.classe}`} data-estado={estado}>
      <span ref={tinta} className="selo-tinta" aria-hidden="true" />
      <Icone ref={ic} id={m.icone} tamanho={16} animarEm="nunca" />
      <span>{t(`estado.${estado}` as const)}</span>
      {tecnico && <span className="selo-tec mono">{estado}</span>}
    </span>
  );
}
