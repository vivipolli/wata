/* Strings of the component gallery. The gallery is a dev-server tool that never ships (scripts/check-bundle.mjs),
 * so its text lives here, outside the production dictionary in ds/i18n.ts. */
import { usePrefs } from '../ds';

const GALERIA = {
  'galeria.titulo': { pt: 'Biblioteca de componentes', en: 'Component library' },
  'galeria.lead': { pt: 'Cada componente com os estados de foco, hover, desabilitado e erro. Os de hover e foco aparecem fixados para leitura; passe o ponteiro ou use Tab para ver o movimento.', en: 'Each component with focus, hover, disabled and error states. Hover and focus are pinned for reading; point at them or press Tab to see the motion.' },
  'galeria.repetir': { pt: 'Repetir movimentos', en: 'Replay motion' },
  'galeria.padrao': { pt: 'Padrão', en: 'Default' },
  'galeria.hover': { pt: 'Hover', en: 'Hover' },
  'galeria.foco': { pt: 'Foco', en: 'Focus' },
  'galeria.desabilitado': { pt: 'Desabilitado', en: 'Disabled' },
  'galeria.erro': { pt: 'Erro', en: 'Error' },
  'galeria.carregando': { pt: 'Carregando', en: 'Loading' },
  'galeria.movimento': { pt: 'Movimento', en: 'Motion' },
} as const;

export type ChaveGaleria = keyof typeof GALERIA;

export function useTGaleria() {
  const idioma = usePrefs(s => s.idioma);
  return (k: ChaveGaleria) => GALERIA[k][idioma];
}
