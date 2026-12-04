/* Error state of the v2 screens: the screen's own message plus, when the server answered with a request id,
 * the code support needs to find the real error in the server log. */
import type { ComponentProps } from 'react';
import { EstadoVisual, useT } from '../ds';
import { codigoRecente, useUltimoErro } from '../../services/requestIds';

type Props = Omit<ComponentProps<typeof EstadoVisual>, 'tipo'>;

export function CodigoDoErro() {
  const t = useT(); const estado = useUltimoErro();
  const codigo = codigoRecente(estado, Date.now());
  if (!codigo) return null;
  return <p className="pequeno secundario">{t('erro.codigo')} <span className="mono">{codigo}</span></p>;
}

export function ErroV2({ detalhe, ...props }: Props) {
  return <EstadoVisual tipo="erro" {...props} detalhe={<>{detalhe}<CodigoDoErro /></>} />;
}
