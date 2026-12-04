/* Pieces shared by the funder screens: the role gate and exact HBAR amounts. */
import type { ReactNode } from 'react';
import { useT } from '../ds';
import { SemAcesso } from '../app/SemAcesso';
import { useAuth } from '../../contexts/AuthContext';
import { formatarHbar } from '../dados/hbar';
import type { AcordoFinanciador } from '../dados/financiador';

// Only INVESTOR accounts see the funder screens; the backend enforces the same on every route.
export function SoFinanciador({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (user?.role !== 'INVESTOR') return <SemAcesso papeis={['INVESTOR']} />;
  return <>{children}</>;
}

// Exact HBAR from a tinybar string; a value that is not a tinybar integer shows as a dash, never guessed.
export function Hbar({ tinybar }: { tinybar: string | bigint }) {
  const t = useT(); const v = formatarHbar(typeof tinybar === 'bigint' ? (tinybar < 0n ? '' : tinybar.toString()) : tinybar, t.idioma);
  return v == null ? <>—</> : <>{v}{' '}<small>HBAR</small></>;
}

export const rotuloAcordo = (a: AcordoFinanciador) => `#${a.blockchain_id ?? '—'}${a.station_code ? ` · ${a.station_code}` : ''}`;

export const dataHora = (iso: string, idioma: 'pt' | 'en') => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(idioma === 'en' ? 'en-GB' : 'pt-BR', { dateStyle: 'short', timeStyle: 'short' });
};
