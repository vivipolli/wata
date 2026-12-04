/* Brand icons (57, drawn for W.A.T.A.), inline so their own motion can run on hover, focus or on
 * demand. Geometry comes from the brand icon sprite (see icones/dados.ts). */
import { forwardRef, useImperativeHandle, useRef, useEffect } from 'react';
import { animarIcone } from './movimento-icones.js';
import { ICONES, type IconeId } from './icones/dados';
import { movimentoReduzido } from './movimento';

export type { IconeId };
export interface IconeRef { animar: (o?: { loop?: boolean }) => Animation[] }
interface Props {
  id: IconeId; tamanho?: 16 | 20 | 24 | 32 | 40; preenchido?: boolean;
  rotulo?: string; // when set the icon is meaningful (role=img); otherwise decorative
  animarEm?: 'hover' | 'montar' | 'nunca'; loop?: boolean; className?: string;
}
// Optical stroke compensation from the icon spec: 2 @16, 1.75 @20, 1.5 @24, 1.375 @32.
const TRACO: Record<number, number> = { 16: 2, 20: 1.75, 24: 1.5, 32: 1.375, 40: 1.3 };

export const Icone = forwardRef<IconeRef, Props>(function Icone(
  { id, tamanho = 20, preenchido = false, rotulo, animarEm = 'hover', loop = false, className }, ref) {
  const svg = useRef<SVGSVGElement>(null);
  const corre = useRef<Animation[]>([]);
  const disparar = (o?: { loop?: boolean }) => {
    if (!svg.current || movimentoReduzido() || corre.current.some(a => a.playState === 'running')) return [];
    corre.current = animarIcone(svg.current, id, { loop: o?.loop });
    return corre.current;
  };
  useImperativeHandle(ref, () => ({ animar: disparar }));
  useEffect(() => {
    if (animarEm === 'montar') disparar({ loop });
    return () => { corre.current.forEach(a => a.cancel()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, animarEm, loop]);
  const d = ICONES[id];
  const corpo = (preenchido ? d.preenchido : d.linha).replace(/stroke-width="1\.5"/g, `stroke-width="${TRACO[tamanho]}"`);
  const host = animarEm === 'hover' ? { onPointerEnter: () => disparar(), onFocus: () => disparar() } : {};
  // guard-allow: unsafe-html the label is escaped by escaparXml (tested) and corpo comes from the bundled icon set
  const html = (rotulo ? `<title>${escaparXml(rotulo)}</title>` : '') + corpo;
  return (
    <svg ref={svg} viewBox="0 0 24 24" width={tamanho} height={tamanho} className={`icone ${className ?? ''}`}
      role={rotulo ? 'img' : undefined} aria-label={rotulo} aria-hidden={rotulo ? undefined : true} focusable="false"
      {...host} dangerouslySetInnerHTML={{ __html: html }} />
  );
});

// The label is text that may come from data; it is escaped before it joins the SVG markup. The body
// is the static icon library and stays as is (the animation looks for its first <g>).
export function escaparXml(texto: string): string {
  return texto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* Glass icons (48 px and up only), drawn separately for each theme by the manual. */
const VIDRO = import.meta.glob('../assets/icones-vidro/*/wata-{agua,certificado,selo-nft,estacao,alerta,rede,muda,bacia,escrow,carteira,prazo,aprovado,liberacao,rejeitado,em-revisao,hash,deposito,escudo,impacto}.svg', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
export type IconeVidroId = 'agua' | 'certificado' | 'selo-nft' | 'estacao' | 'alerta' | 'rede' | 'muda' | 'bacia' | 'escrow' | 'carteira' | 'prazo' | 'aprovado' | 'liberacao' | 'rejeitado' | 'em-revisao' | 'hash' | 'deposito' | 'escudo' | 'impacto';
export function IconeVidro({ id, tema, tamanho = 96, className }: { id: IconeVidroId; tema: 'claro' | 'escuro'; tamanho?: 64 | 96 | 120; className?: string }) {
  const raw = VIDRO[`../assets/icones-vidro/${tema}/wata-${id}.svg`] ?? '';
  const html = raw.replace(/<title>[\s\S]*?<\/title>/, '').replace(/width="96" height="96"/, `width="${tamanho}" height="${tamanho}"`)
    .replace(/role="img" aria-label="[^"]*"/, 'aria-hidden="true" focusable="false"');
  return <span className={`icone-vidro ${className ?? ''}`} data-icone={id} style={{ width: tamanho, height: tamanho }} dangerouslySetInnerHTML={{ __html: html }} />;
}
