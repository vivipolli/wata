/* NFT certificate card for a released period. A thick glass plate: it tilts toward the pointer
 * (rotateX/rotateY on the plate, specular moving the opposite way) and, on arrival, turns once
 * with a glint crossing the glass (the certificate icon's own motion, scaled up). The issued /
 * not issued state is printed on the plate itself, never implied. Fields without a source show
 * a dash. */
import { useEffect, useRef } from 'react';
import { animar, movimentoReduzido, CURVA } from './movimento';
import { useT } from './i18n';
import { encurtar } from './Hash';

export interface DadosCertificado {
  // null: the source has no value for the field; the plate shows a dash instead of a guess
  estacao: string | null; ano: number | null; score: number | null; limiar: number | null; auditHash: string | null; txLiberacao: string | null;
  txHcs?: string | null; produtor: string | null; idAcordo: number | null; idPeriodo: number | null;
  /** Amount in HBAR, as a number (gallery samples) or already formatted from tinybar (real data, exact). */
  valorHbar?: number; valor?: string | null;
  /** HIP-412 metadata pointer; undefined keeps the generic "ipfs://…" of previews. */
  uri?: string | null;
  /** URL of the brand mark shown on the plate. */
  simbolo: string;
}
export function CertificadoNFT({ d, emitido = false }: { d: DadosCertificado; emitido?: boolean }) {
  const t = useT(); const cena = useRef<HTMLDivElement>(null); const placa = useRef<HTMLDivElement>(null); const brilho = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    animar(placa.current, [
      { transform: 'rotateY(-28deg) rotateX(8deg) scale(.96)', opacity: 0, filter: 'blur(6px)' },
      { transform: 'rotateY(6deg) rotateX(-2deg) scale(1)', opacity: 1, filter: 'blur(0px)', offset: .7 },
      { transform: 'rotateY(0deg) rotateX(0deg) scale(1)', opacity: 1, filter: 'blur(0px)' },
    ], { duration: 1200, easing: CURVA.mare });
    animar(brilho.current, [{ transform: 'translateX(-140%) skewX(-20deg)', opacity: 0 }, { opacity: .85, offset: .35 }, { transform: 'translateX(240%) skewX(-20deg)', opacity: 0 }], { duration: 1300, delay: 500, easing: CURVA.mare });
    const el = cena.current, p = placa.current; if (!el || !p) return;
    let raf = 0;
    const mover = (e: PointerEvent) => {
      if (movimentoReduzido()) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect(); const nx = (e.clientX - r.left) / r.width - .5, ny = (e.clientY - r.top) / r.height - .5;
        p.style.transform = `rotateY(${(nx * 14).toFixed(2)}deg) rotateX(${(-ny * 10).toFixed(2)}deg)`;
        p.style.setProperty('--rx', `${(-nx * 60).toFixed(1)}px`); p.style.setProperty('--ry', `${(-ny * 40).toFixed(1)}px`);
      });
    };
    const sair = () => { p.style.transform = ''; p.style.setProperty('--rx', '0px'); p.style.setProperty('--ry', '0px'); };
    el.addEventListener('pointermove', mover); el.addEventListener('pointerleave', sair);
    return () => { cancelAnimationFrame(raf); el.removeEventListener('pointermove', mover); el.removeEventListener('pointerleave', sair); };
  }, []);
  const sem = '—';
  const valor = d.valor !== undefined ? d.valor : d.valorHbar !== undefined ? String(d.valorHbar) : null;
  const periodo = d.idPeriodo == null ? sem : d.ano == null ? `#${d.idPeriodo}` : `${d.ano} · #${d.idPeriodo}`;
  const score = d.score == null ? sem : d.limiar == null ? `${d.score} / 100` : `${d.score} / 100 · ${t('comum.limiar').toLowerCase()} ${d.limiar}`;
  const linhas: [string, string, boolean?][] = [
    [t('comum.estacao'), d.estacao ?? sem], [t('comum.periodo'), periodo],
    [t('comum.score'), score],
    [t('cert.pagamento'), valor == null ? sem : `${valor} HBAR · testnet`], [t('cert.produtor'), d.produtor ?? sem, d.produtor != null],
    [t('comum.hashAuditoria'), d.auditHash ? encurtar(d.auditHash, 10, 8) : sem, !!d.auditHash], [t('detalhe.liberacao'), d.txLiberacao ? encurtar(d.txLiberacao, 12, 6) : sem, !!d.txLiberacao],
  ];
  const ponteiro = d.uri === undefined ? 'ipfs://…' : d.uri ? encurtar(d.uri, 16, 6) : sem;
  const nome = [d.estacao, d.ano].filter(x => x != null).join(' ');
  return (
    <div className="cert-cena" ref={cena}>
      <div className="cert-placa vidro" ref={placa} role="group" aria-label={`${t('cert.titulo')}${nome ? `: ${nome}` : ''}. ${emitido ? '' : t('cert.naoEmitido')}`}>
        <span className="reflexo" aria-hidden="true" />
        <span ref={brilho} className="cert-brilho" aria-hidden="true" />
        <img src={d.simbolo} alt="" className="cert-marca-dagua" aria-hidden="true" />
        <div className="cert-topo">
          <img src={d.simbolo} alt="" width="64" height="78" className="cert-selo" />
          <div>
            <p className="cert-marca">W.A.T.A.</p>
            <p className="cert-tit">{t('cert.servicoAmbiental')}</p>
          </div>
          <span className={`cert-carimbo ${emitido ? 'ok' : ''}`}>{emitido ? 'NFT' : t('cert.naoEmitido')}</span>
        </div>
        <dl className="cert-dados">
          {linhas.map(([k, v, mono]) => (<div key={k}><dt>{k}</dt><dd className={mono ? 'mono' : undefined}>{v}</dd></div>))}
        </dl>
        <p className="cert-rodape mono">HIP-412 · {ponteiro} · {t('acordos.id')} {d.idAcordo ?? sem}</p>
      </div>
    </div>
  );
}
