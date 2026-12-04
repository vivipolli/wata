import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen } from '@testing-library/react';
import { SeloEstado, ESTADOS, ESTADOS_FINAIS_SEM_PAGAMENTO } from './SeloEstado';
import { LinhaDoTempoAcordo } from './LinhaDoTempoAcordo';
import { ehEstadoPeriodo } from '../dados/detalhe';
import { traduzir, type Chave } from './i18n';
import { usePrefs } from './prefs';

// The single source of truth is PERIOD_STATES in backend/src/services/escrow.ts, which a backend test pins to the
// contract enum order; this test reads that list from the source so the frontend can never drift from it.
const ENUM_DO_CONTRATO: string[] = (() => {
  const fonte = readFileSync(resolve(__dirname, '../../../../backend/src/services/escrow.ts'), 'utf8');
  const lista = /export const PERIOD_STATES = \[([^\]]*)\]/.exec(fonte);
  if (!lista) throw new Error('PERIOD_STATES not found in backend/src/services/escrow.ts');
  return [...lista[1].matchAll(/'([A-Za-z]+)'/g)].map(m => m[1]);
})();

describe('period states', () => {
  it('know every state of the escrow contract and nothing else', () => {
    expect([...ESTADOS].sort()).toEqual([...ENUM_DO_CONTRATO].sort());
    for (const e of ENUM_DO_CONTRATO) expect(ehEstadoPeriodo(e)).toBe(true);
    expect(ehEstadoPeriodo('NotAState')).toBe(false);
  });

  it('reads the backend list with all nine contract states in the contract order', () => {
    expect(ENUM_DO_CONTRATO).toEqual(['None', 'PendingApproval', 'Approved', 'Released', 'Rejected', 'InReview', 'ClosedNoPay', 'BelowThreshold', 'Reopened']);
  });

  it('treat below threshold and closed as final states without payment', () => {
    expect(ESTADOS_FINAIS_SEM_PAGAMENTO).toEqual(['BelowThreshold', 'ClosedNoPay']);
  });

  it('label a score below the threshold apart from a manager rejection', () => {
    const { rerender } = render(<SeloEstado estado="BelowThreshold" />);
    expect(screen.getByText('Abaixo do limiar')).toBeInTheDocument();
    rerender(<SeloEstado estado="Rejected" />);
    expect(screen.getByText('Rejeitado pelo gestor')).toBeInTheDocument();
    expect(screen.queryByText('Abaixo do limiar')).toBeNull();
  });

  it('label a period the manager reopened after a low score, in both languages', () => {
    const { rerender } = render(<SeloEstado estado="Reopened" />);
    expect(screen.getByText('Reaberto')).toBeInTheDocument();
    usePrefs.getState().setIdioma('en');
    rerender(<SeloEstado estado="Reopened" tecnico />);
    expect(screen.getByText('Reopened', { selector: 'span:not(.selo-tec)' })).toBeInTheDocument();
    usePrefs.getState().setIdioma('pt');
  });

  it('explains every state to the producer, the reopened one and the low score included', () => {
    for (const idioma of ['pt', 'en'] as const) {
      for (const e of ESTADOS) {
        const chave = `painelProd.estadoDesc.${e}` as Chave;
        const texto = traduzir(idioma, chave);
        expect(texto, `${idioma} ${e}`).not.toBe(chave);
        expect(texto.length, `${idioma} ${e}`).toBeGreaterThan(10);
      }
    }
    // A low score is no longer final: the manager may reopen it, so the text must not promise "for good"
    expect(traduzir('pt', 'painelProd.estadoDesc.BelowThreshold')).not.toMatch(/em definitivo/);
    expect(traduzir('en', 'painelProd.estadoDesc.BelowThreshold')).not.toMatch(/for good/);
  });

  it('give every state its own label in the timeline', () => {
    render(<LinhaDoTempoAcordo rotulo="Períodos" selecionado="b" aoSelecionar={() => {}}
      periodos={[{ id: 'a', rotulo: '2024', score: 64, estado: 'BelowThreshold' }, { id: 'b', rotulo: '2025', score: 77, estado: 'Rejected' }, { id: 'c', rotulo: '2026', score: 80, estado: 'Reopened' }]} />);
    expect(screen.getByRole('radio', { name: /2024: .*Abaixo do limiar/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /2025: .*Rejeitado pelo gestor/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /2026: .*Reaberto/ })).toBeInTheDocument();
  });
});
