/* Time series of a water parameter (turbidity) as fluid. One series: a glass body of water whose
 * level rises from the bed, samples as drops. Several series: thin lines in the fixed categorical
 * order, legend plus direct labels. Crosshair snaps to the nearest sampling date and lists every
 * series; arrow keys move it; the table view carries every value. Colour is never the only code:
 * each series also has its own marker and a label. */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLargura, passoBonito, curvaMonotona, gotaPath, fmtData } from './util';
import { animar, CURVA } from '../movimento';
import { useT, fmtNum } from '../i18n';

export interface Serie { id: string; nome: string; cor: string; pontos: { t: number; v: number }[] }
interface Props {
  titulo: string; series: Serie[]; unidade: string; limite?: { valor: number; rotulo: string };
  dominio: [number, number]; faixas?: { t0: number; t1: number; rotulo: string; destaque?: boolean }[];
  altura?: number; nota?: string;
}
const MARCAS = ['gota', 'circulo', 'losango', 'quadrado'] as const;

function marca(tipo: typeof MARCAS[number], x: number, y: number, r: number) {
  switch (tipo) {
    case 'gota': return gotaPath(x, y + r * 1.9, r);
    case 'circulo': return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
    case 'losango': return `M${x} ${y - r * 1.25}L${x + r * 1.25} ${y}L${x} ${y + r * 1.25}L${x - r * 1.25} ${y}Z`;
    default: return `M${x - r} ${y - r}h${2 * r}v${2 * r}h${-2 * r}Z`;
  }
}

export function SerieTemporal({ titulo, series, unidade, limite, dominio, faixas = [], altura = 280, nota }: Props) {
  const t = useT(); const uid = useId().replace(/:/g, '');
  const [caixa, W] = useLargura<HTMLDivElement>(); const [tabela, setTabela] = useState(false);
  const [cursor, setCursor] = useState<number | null>(null);
  const clip = useRef<SVGRectElement>(null); const svg = useRef<SVGSVGElement>(null);
  const unica = series.length === 1; const estreito = W < 560;
  const m = { l: 44, r: unica || estreito ? 16 : 84, t: 26, b: 34 };
  const iw = Math.max(10, W - m.l - m.r), ih = altura - m.t - m.b;
  const maxV = Math.max(limite?.valor ?? 0, ...series.flatMap(s => s.pontos.map(p => p.v)));
  const { passo, topo } = passoBonito(maxV * 1.08, 4);
  const X = (tt: number) => m.l + ((tt - dominio[0]) / (dominio[1] - dominio[0])) * iw;
  const Y = (v: number) => m.t + ih - (v / topo) * ih;
  const datas = useMemo(() => [...new Set(series.flatMap(s => s.pontos.map(p => p.t)))].sort((a, b) => a - b), [series]);
  const leitura = (i: number) => series.map(s => ({ s, p: s.pontos.find(p => p.t === datas[i]) }));

  useEffect(() => {
    const r = clip.current; if (!r) return;
    r.style.transformBox = 'view-box'; r.style.transformOrigin = unica ? '50% 100%' : '0% 50%';
    animar(r, unica
      ? [{ transform: 'scaleY(0)' }, { transform: 'scaleY(1.03)', offset: .8 }, { transform: 'scaleY(1)' }]
      : [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: unica ? 1100 : 1300, easing: unica ? CURVA.corrente : CURVA.mare });
    svg.current?.querySelectorAll('.st-marca').forEach((el, i) => {
      (el as SVGElement).style.transformBox = 'fill-box'; (el as SVGElement).style.transformOrigin = '50% 100%';
      animar(el, [{ transform: 'scale(0, .2)', opacity: 0 }, { transform: 'scale(.9, 1.15)', opacity: 1, offset: .6 }, { transform: 'scale(1)', opacity: 1 }],
        { duration: 480, delay: 600 + Math.min(i, 40) * 28, easing: CURVA.corrente, fill: 'backwards' });
    });
  }, [series.map(s => s.id).join(), W > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const pontoMaisProximo = (px: number) => {
    let best = 0, d = Infinity;
    datas.forEach((tt, i) => { const dd = Math.abs(X(tt) - px); if (dd < d) { d = dd; best = i; } });
    return best;
  };
  const anos: number[] = [];
  for (let a = new Date(dominio[0]).getUTCFullYear(); a <= new Date(dominio[1]).getUTCFullYear(); a++) anos.push(a);

  // Direct labels at line ends, pushed apart so they never collide.
  const rotulos = !unica && !estreito ? series.map(s => {
    const visiveis = s.pontos.filter(p => p.t <= dominio[1]);
    const ult = visiveis[visiveis.length - 1];
    return { s, y: ult ? Y(ult.v) : 0 };
  }).sort((a, b) => a.y - b.y) : [];
  for (let i = 1; i < rotulos.length; i++) if (rotulos[i].y - rotulos[i - 1].y < 15) rotulos[i].y = rotulos[i - 1].y + 15;

  const sel = cursor != null ? leitura(cursor) : null;
  const xCur = cursor != null ? X(datas[cursor]) : 0;
  return (
    <figure className="grafico serie" aria-labelledby={`${uid}-t`}>
      <figcaption className="grafico-cab">
        <span id={`${uid}-t`} className="grafico-tit">{titulo}</span>
        <button type="button" className="link-botao" aria-pressed={tabela} onClick={() => setTabela(v => !v)}>{tabela ? t('comum.ocultarTabela') : t('comum.verTabela')}</button>
      </figcaption>
      {!unica && (
        <ul className="legenda" aria-label={t('comum.legenda')}>
          {series.map((s, i) => (
            <li key={s.id}><svg width="26" height="12" aria-hidden="true"><line x1="1" x2="25" y1="6" y2="6" stroke={s.cor} strokeWidth="2" /><path d={marca(MARCAS[i % 4], 13, 6, 3)} fill={s.cor} stroke="var(--c-superficie)" strokeWidth="1" /></svg>{s.nome}</li>
          ))}
        </ul>
      )}
      <div ref={caixa} className="grafico-area" style={{ height: altura }}>
        <svg ref={svg} width={W} height={altura} viewBox={`0 0 ${W} ${altura}`} role="img"
          aria-label={`${titulo}. ${series.length} ${series.length > 1 ? 'séries' : 'série'}, ${datas.length} ${t('comum.coletas').toLowerCase()}.`}>
          <defs>
            <linearGradient id={`${uid}-g`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--g-topo)" stopOpacity=".72" /><stop offset="1" stopColor="var(--g-base)" stopOpacity=".26" />
            </linearGradient>
            <linearGradient id={`${uid}-e`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".85" /><stop offset=".6" stopColor="#fff" stopOpacity="0" /></linearGradient>
            <clipPath id={`${uid}-c`}><rect ref={clip} x="0" y="0" width={W} height={altura} /></clipPath>
          </defs>
          {faixas.map((f, i) => (
            <rect key={i} x={X(f.t0)} y={m.t} width={Math.max(0, X(f.t1) - X(f.t0))} height={ih}
              className={f.destaque ? 'st-faixa destaque' : i % 2 ? 'st-faixa' : 'st-faixa par'} />
          ))}
          {Array.from({ length: Math.round(topo / passo) + 1 }, (_, k) => k * passo).map(v => (
            <g key={v}><line x1={m.l} x2={W - m.r} y1={Y(v)} y2={Y(v)} className="st-guia" />
              <text x={m.l - 8} y={Y(v) + 4} textAnchor="end" className="st-eixo">{fmtNum(v, t.idioma, 0)}</text></g>
          ))}
          <text x={m.l - 8} y={m.t - 10} textAnchor="end" className="st-eixo">{unidade}</text>
          {anos.map(a => {
            const tt = Date.UTC(a, 6, 1); if (tt < dominio[0] || tt > dominio[1]) return null;
            return <text key={a} x={X(tt)} y={altura - 12} textAnchor="middle" className="st-eixo">{estreito ? `’${String(a).slice(2)}` : a}</text>;
          })}
          <g clipPath={`url(#${uid}-c)`}>
            {series.map((s) => {
              const pts = s.pontos.filter(p => p.t >= dominio[0] && p.t <= dominio[1]).map(p => [X(p.t), Y(p.v)] as [number, number]);
              if (!pts.length) return null;
              const linha = curvaMonotona(pts);
              return unica ? (
                <g key={s.id}>
                  <path d={`${linha}L${pts[pts.length - 1][0]} ${m.t + ih}L${pts[0][0]} ${m.t + ih}Z`} fill={`url(#${uid}-g)`} />
                  <path d={linha} fill="none" stroke={`url(#${uid}-e)`} strokeWidth="3" transform="translate(0 1.6)" />
                  <path d={linha} fill="none" stroke={s.cor} strokeWidth="2" />
                </g>
              ) : <path key={s.id} d={linha} fill="none" stroke={s.cor} strokeWidth="2" strokeLinejoin="round" />;
            })}
          </g>
          {limite && (
            <g>
              <line x1={m.l} x2={W - m.r} y1={Y(limite.valor)} y2={Y(limite.valor)} className="st-limite" />
              <text x={m.l + 6} y={Y(limite.valor) - 6} className="st-limite-rot">{limite.rotulo}</text>
            </g>
          )}
          {series.map((s, si) => s.pontos.filter(p => p.t >= dominio[0] && p.t <= dominio[1]).map(p => {
            const acima = limite != null && p.v > limite.valor;
            return <path key={`${s.id}${p.t}`} className="st-marca" d={marca(unica ? 'gota' : MARCAS[si % 4], X(p.t), Y(p.v), unica ? 4.2 : 3.4)}
              fill={acima ? 'var(--c-alerta)' : s.cor} stroke="var(--c-superficie)" strokeWidth="1.5" />;
          }))}
          {rotulos.map(r => <text key={r.s.id} x={W - m.r + 8} y={r.y + 4} className="st-rot-direto">{r.s.nome}</text>)}
          {cursor != null && (
            <g className="st-cursor" aria-hidden="true">
              <line x1={xCur} x2={xCur} y1={m.t} y2={m.t + ih} />
              {sel!.map(({ s, p }) => p && <circle key={s.id} cx={xCur} cy={Y(p.v)} r="5" fill="var(--c-superficie)" stroke={s.cor} strokeWidth="2.5" />)}
            </g>
          )}
          <rect x={m.l} y={m.t} width={iw} height={ih} fill="transparent" className="st-alvo" tabIndex={0} role="group"
            aria-label={`${titulo}: ${t.idioma === 'en' ? 'use the arrow keys to read each sample' : 'use as setas para ler cada coleta'}`}
            onPointerMove={e => { const r = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect(); setCursor(pontoMaisProximo(e.clientX - r.left)); }}
            onPointerLeave={() => setCursor(null)}
            onFocus={() => setCursor(c => c ?? datas.length - 1)} onBlur={() => setCursor(null)}
            onKeyDown={e => {
              if (e.key === 'ArrowRight') { e.preventDefault(); setCursor(c => Math.min(datas.length - 1, (c ?? -1) + 1)); }
              if (e.key === 'ArrowLeft') { e.preventDefault(); setCursor(c => Math.max(0, (c ?? 1) - 1)); }
              if (e.key === 'Home') { e.preventDefault(); setCursor(0); }
              if (e.key === 'End') { e.preventDefault(); setCursor(datas.length - 1); }
              if (e.key === 'Escape') setCursor(null);
            }} />
        </svg>
        {cursor != null && (
          <div className="st-dica" style={{ left: Math.min(Math.max(xCur, 90), W - 90), top: 4 }}>
            <span className="st-dica-data">{fmtData(datas[cursor], t.idioma)}</span>
            {sel!.map(({ s, p }) => (
              <span key={s.id} className="st-dica-l">
                <svg width="14" height="4" aria-hidden="true"><line x1="0" x2="14" y1="2" y2="2" stroke={s.cor} strokeWidth="2.5" /></svg>
                <strong className="num">{p ? `${fmtNum(p.v, t.idioma)} ${unidade}` : '—'}</strong>
                <span>{s.nome}{p && limite && p.v > limite.valor ? ` · ${t('comum.acimaLimite')}` : ''}</span>
              </span>
            ))}
          </div>
        )}
      </div>
      <p className="sr" aria-live="polite">{cursor != null ? `${fmtData(datas[cursor], t.idioma)}: ${sel!.map(({ s, p }) => `${s.nome} ${p ? fmtNum(p.v, t.idioma) + ' ' + unidade : '—'}`).join('; ')}` : ''}</p>
      {nota && <p className="grafico-nota">{nota}</p>}
      {tabela && (
        <div className="tabela-caixa grafico-tabela">
          <table className="tabela compacta">
            <caption className="sr">{titulo}</caption>
            <thead><tr><th scope="col">{t('comum.data')}</th>{series.map(s => <th key={s.id} scope="col" className="fim">{s.nome} ({unidade})</th>)}{limite && <th scope="col">{t('comum.situacao')}</th>}</tr></thead>
            <tbody>
              {datas.filter(d => d >= dominio[0] && d <= dominio[1]).map(d => {
                const vals = series.map(s => s.pontos.find(p => p.t === d));
                const acima = limite && vals.some(v => v && v.v > limite.valor);
                return (
                  <tr key={d}><th scope="row" className="num">{fmtData(d, t.idioma)}</th>
                    {vals.map((v, i) => <td key={i} className="fim num" data-rotulo={series[i].nome}>{v ? fmtNum(v.v, t.idioma) : '—'}</td>)}
                    {limite && <td data-rotulo={t('comum.situacao')}>{acima ? t('comum.acimaLimite') : t('comum.dentroLimite')}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </figure>
  );
}
