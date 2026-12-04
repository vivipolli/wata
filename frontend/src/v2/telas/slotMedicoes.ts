/* Optional extra block of the measurements screen. The real app never provides one; the demo page provides the
 * hydrological context (src/v2/demo/ContextoVazao.tsx) so it shows beside the stored measurements. */
import { createContext, type ReactNode } from 'react';

export const SlotMedicoes = createContext<ReactNode>(null);
