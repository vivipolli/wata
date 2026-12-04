/* Progress. Personality: a glass tube filling. The water advances (scaleX) and a meniscus rides
 * its front; while something is really loading, one pulse of current runs through the tube.
 * PassosTransacao: water runs down the pipe step by step to the current state. */
import { useEffect, useRef } from 'react';
import { animar, CURVA } from './movimento';
import { Icone } from './Icone';

export function Progresso({ valor, max = 100, rotulo, indeterminado = false, texto }: { valor?: number; max?: number; rotulo: string; indeterminado?: boolean; texto?: string }) {
  const agua = useRef<HTMLSpanElement>(null); const antes = useRef(0); const pulso = useRef<HTMLSpanElement>(null);
  const f = indeterminado ? 1 : Math.max(0, Math.min(1, (valor ?? 0) / max));
  useEffect(() => {
    if (!indeterminado) animar(agua.current, [{ transform: `scaleX(${antes.current})` }, { transform: `scaleX(${f})` }], { duration: 700, easing: CURVA.corrente });
    antes.current = f;
  }, [f, indeterminado]);
  useEffect(() => {
    if (!indeterminado) return;
    const a = animar(pulso.current, [{ transform: 'translateX(-100%)', opacity: 0 }, { opacity: 1, offset: .2 }, { transform: 'translateX(260%)', opacity: 0 }], { duration: 1500, easing: CURVA.mare, iterations: Infinity });
    return () => a?.cancel();
  }, [indeterminado]);
  return (
    <div className="progresso">
      <div className="linha entre pequeno"><span>{rotulo}</span>{texto && <span className="secundario num">{texto}</span>}</div>
      <div className={`tubo ${indeterminado ? 'indet' : ''}`} role="progressbar" aria-label={rotulo}
        aria-valuemin={indeterminado ? undefined : 0} aria-valuemax={indeterminado ? undefined : max} aria-valuenow={indeterminado ? undefined : valor}
        aria-valuetext={texto}>
        <span ref={agua} className="tubo-agua" style={{ transform: `scaleX(${f})` }} />
        <span className="tubo-menisco" style={{ transform: `translateX(calc(${f * 100}cqw - 6px))` }} />
        {indeterminado && <span ref={pulso} className="tubo-pulso" />}
      </div>
    </div>
  );
}

export type PassoTx = { rotulo: string; estado: 'feito' | 'atual' | 'falha' | 'futuro' };
export function PassosTransacao({ passos, rotulo }: { passos: PassoTx[]; rotulo: string }) {
  const ol = useRef<HTMLOListElement>(null); const chave = passos.map(p => p.estado).join();
  useEffect(() => {
    ol.current?.querySelectorAll('.tx-passo.feito .cano, .tx-passo.atual .cano, .tx-passo.falha .cano').forEach((c, i) =>
      animar(c, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 480, delay: i * 140, easing: CURVA.mare, fill: 'backwards' }));
  }, [chave]);
  return (
    <ol ref={ol} className="tx-passos" aria-label={rotulo} style={{ ['--n' as string]: passos.length }}>
      {passos.map((p, i) => (
        <li key={i} className={`tx-passo ${p.estado}`} aria-current={p.estado === 'atual' ? 'step' : undefined}>
          {i > 0 && <span className="cano-leito" aria-hidden="true"><span className="cano" /></span>}
          <span className="no" aria-hidden="true">
            {p.estado === 'feito' && <Icone id="aprovado" tamanho={16} animarEm="montar" />}
            {p.estado === 'falha' && <Icone id="rejeitado" tamanho={16} animarEm="montar" />}
            {p.estado === 'atual' && <Icone id="ciclo" tamanho={16} animarEm="montar" loop />}
          </span>
          <span className="tx-rot">{p.rotulo}</span>
        </li>
      ))}
    </ol>
  );
}

/* Skeleton. Personality: mist over a tide line; a soft band of light drifts across while the
 * real content loads (only then), with the final layout already reserved. */
export function Esqueleto({ linhas = 3, altura }: { linhas?: number; altura?: number }) {
  return (
    <div className="esqueleto" aria-hidden="true">
      {altura ? <span className="esq-bloco" style={{ height: altura }} /> :
        Array.from({ length: linhas }, (_, i) => <span key={i} className="esq-linha" style={{ width: `${[92, 76, 84, 60][i % 4]}%` }} />)}
    </div>
  );
}
