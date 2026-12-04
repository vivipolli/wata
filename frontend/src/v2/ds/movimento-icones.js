/* W.A.T.A. icon motion. Web Animations API only. Icon motion table.
 * Usage: animarIcone(svgElement, 'agua') or animarIcone(svg, 'bloco', { gatilho: 'sucesso' }).
 * Icons must carry data-p="base|inner|outer" on their paths (all W.A.T.A. icon files do).
 * Under prefers-reduced-motion: reduce, nothing animates and the static final state stays. */
const CURVAS = {"corrente":"cubic-bezier(0.22, 0.7, 0.12, 1)","mare":"cubic-bezier(0.65, 0, 0.35, 1)","gota":"cubic-bezier(0.32, 0, 0.67, 0)","peso":"cubic-bezier(0.34, 1.32, 0.64, 1)","degrau":"steps(6, end)"};
export const MOVIMENTOS = {"agua":{"nome":"Ondas concêntricas","gatilho":"hover, foco","dur":900,"curva":"corrente","tipo":"ripple"},"rio":{"nome":"Correnteza","gatilho":"hover; carregamento (loop)","dur":1400,"curva":"mare","tipo":"flow"},"nascente":{"nome":"Afloramento","gatilho":"hover, foco","dur":820,"curva":"corrente","tipo":"emerge"},"chuva":{"nome":"Garoa","gatilho":"hover","dur":900,"curva":"gota","tipo":"drizzle"},"bacia":{"nome":"Confluência","gatilho":"hover, foco","dur":1100,"curva":"corrente","tipo":"draw-inner"},"mapa":{"nome":"Desdobrar","gatilho":"hover","dur":700,"curva":"corrente","tipo":"unfold"},"terra":{"nome":"Assentar","gatilho":"hover","dur":760,"curva":"peso","tipo":"settle"},"floresta":{"nome":"Dossel","gatilho":"hover","dur":1300,"curva":"corrente","tipo":"sway-multi"},"folha":{"nome":"Balanço com inércia","gatilho":"hover, foco","dur":1200,"curva":"corrente","tipo":"sway"},"muda":{"nome":"Brotar","gatilho":"sucesso, hover","dur":900,"curva":"corrente","tipo":"sprout"},"produtor":{"nome":"Cumprimento","gatilho":"hover, foco","dur":700,"curva":"corrente","tipo":"tip"},"pessoa":{"nome":"Presença","gatilho":"foco","dur":600,"curva":"corrente","tipo":"breathe-once"},"comite":{"nome":"Roda de conversa","gatilho":"hover","dur":1200,"curva":"mare","tipo":"sequence-base"},"instituicao":{"nome":"Erguer colunas","gatilho":"hover","dur":800,"curva":"corrente","tipo":"rise-outer"},"sensor-turbidez":{"nome":"Respiração e pulso","gatilho":"repouso com dado ao vivo; carregamento","dur":2400,"curva":"mare","tipo":"breathe-pulse"},"estacao":{"nome":"Transmissão","gatilho":"repouso com dado ao vivo; envio","dur":1600,"curva":"corrente","tipo":"transmit"},"amostra":{"nome":"Decantar","gatilho":"hover","dur":1000,"curva":"corrente","tipo":"tilt-settle"},"laboratorio":{"nome":"Agitar","gatilho":"carregamento","dur":1100,"curva":"mare","tipo":"swirl"},"oxigenio":{"nome":"Bolhas","gatilho":"hover; carregamento","dur":1500,"curva":"gota","tipo":"bubbles"},"ph":{"nome":"Leitura de escala","gatilho":"sucesso, hover","dur":900,"curva":"peso","tipo":"needle-slide"},"temperatura":{"nome":"Coluna de mercúrio","gatilho":"hover","dur":900,"curva":"corrente","tipo":"fill-rise"},"upload-dado":{"nome":"Lançar","gatilho":"envio","dur":800,"curva":"gota","tipo":"launch"},"painel":{"nome":"Acender série","gatilho":"carregamento concluído","dur":900,"curva":"corrente","tipo":"draw-inner"},"score":{"nome":"Agulha","gatilho":"sucesso; mudança de valor","dur":1100,"curva":"peso","tipo":"needle"},"limiar":{"nome":"Cruzar o limiar","gatilho":"sucesso","dur":1000,"curva":"corrente","tipo":"draw-outer"},"alerta":{"nome":"Tremor contido","gatilho":"erro, alerta novo","dur":420,"curva":"mare","tipo":"shake-rot"},"notificacao":{"nome":"Pêndulo","gatilho":"aviso novo","dur":900,"curva":"corrente","tipo":"pendulum"},"escudo":{"nome":"Cristalizar","gatilho":"verificação concluída","dur":900,"curva":"corrente","tipo":"crystallize"},"auditoria":{"nome":"Varredura","gatilho":"hover; carregamento","dur":1200,"curva":"mare","tipo":"scan"},"hash":{"nome":"Cifrar","gatilho":"carregamento; cópia","dur":700,"curva":"corrente","tipo":"draw-outer"},"bloco":{"nome":"Encaixe com peso","gatilho":"registro confirmado","dur":700,"curva":"peso","tipo":"slam"},"ledger":{"nome":"Encadear","gatilho":"registro confirmado","dur":1000,"curva":"corrente","tipo":"chain"},"rede":{"nome":"Propagação","gatilho":"sincronizando","dur":1400,"curva":"mare","tipo":"propagate"},"api":{"nome":"Fechar chaves","gatilho":"hover","dur":600,"curva":"corrente","tipo":"brace"},"contrato":{"nome":"Rubricar","gatilho":"assinatura","dur":900,"curva":"corrente","tipo":"draw-inner"},"relatorio":{"nome":"Barras","gatilho":"carregamento concluído","dur":800,"curva":"corrente","tipo":"bars"},"assinatura":{"nome":"Traçar","gatilho":"assinatura","dur":900,"curva":"corrente","tipo":"pen"},"certificado":{"nome":"Giro com reflexo","gatilho":"emissão; hover","dur":1200,"curva":"mare","tipo":"spin-glint"},"selo-nft":{"nome":"Facetar","gatilho":"emissão; hover","dur":1000,"curva":"peso","tipo":"facet"},"seguranca":{"nome":"Trancar","gatilho":"sucesso de autenticação","dur":600,"curva":"peso","tipo":"lock"},"chave":{"nome":"Girar na fechadura","gatilho":"hover; uso","dur":700,"curva":"corrente","tipo":"turn"},"carteira":{"nome":"Abrir aba","gatilho":"carteira conectada","dur":700,"curva":"corrente","tipo":"flap"},"pagamento":{"nome":"Moeda d’água","gatilho":"pagamento liberado","dur":1100,"curva":"mare","tipo":"coin"},"escrow":{"nome":"Segredo do cofre","gatilho":"depósito; carregamento","dur":1200,"curva":"degrau","tipo":"dial"},"deposito":{"nome":"Guardar","gatilho":"depósito confirmado","dur":800,"curva":"gota","tipo":"store"},"liberacao":{"nome":"Soltar","gatilho":"liberação confirmada","dur":800,"curva":"corrente","tipo":"release"},"reembolso":{"nome":"Retornar","gatilho":"reembolso confirmado","dur":800,"curva":"corrente","tipo":"draw-outer-rev"},"tempo":{"nome":"Ponteiros","gatilho":"carregamento","dur":1600,"curva":"mare","tipo":"hands"},"calendario":{"nome":"Virar folha","gatilho":"mudança de período","dur":700,"curva":"corrente","tipo":"flip"},"ciclo":{"nome":"Ciclo da água","gatilho":"carregamento (loop); sincronizando","dur":1800,"curva":"mare","tipo":"cycle"},"prazo":{"nome":"Virar ampulheta","gatilho":"aguardando aprovação","dur":1200,"curva":"mare","tipo":"hourglass"},"aprovado":{"nome":"Confirmar","gatilho":"sucesso","dur":600,"curva":"corrente","tipo":"check"},"rejeitado":{"nome":"Recusar","gatilho":"erro","dur":600,"curva":"mare","tipo":"cross"},"em-revisao":{"nome":"Em análise","gatilho":"em revisão; carregamento","dur":1200,"curva":"mare","tipo":"dots"},"impacto":{"nome":"Respingo","gatilho":"sucesso de impacto; hover","dur":1000,"curva":"corrente","tipo":"splash"},"ods6":{"nome":"Encher o copo","gatilho":"hover","dur":1000,"curva":"corrente","tipo":"pour"},"entrar":{"nome":"Atravessar","gatilho":"hover, foco","dur":600,"curva":"corrente","tipo":"enter"}};
const reduz = () => (typeof document !== 'undefined' && document.documentElement.dataset.movimento === 'reduzido') || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
const NS = 'http://www.w3.org/2000/svg';
const q = (svg, p) => [...svg.querySelectorAll('[data-p="' + p + '"]')];
const prep = (el, origin = 'center') => { el.style.transformBox = 'fill-box'; el.style.transformOrigin = origin; return el; };
const A = (el, kf, o) => el.animate(kf, Object.assign({ fill: 'none' }, o));
function draw(els, o, { stagger = 0, reverse = false } = {}) {
  // getTotalLength throws for shapes without length; such shapes are simply not drawn
  return els.map((el, i) => { let L; try { L = el.getTotalLength(); } catch { L = 0; } if (!L) return null;
    el.style.strokeDasharray = L; const a = A(el, [{ strokeDashoffset: reverse ? -L : L }, { strokeDashoffset: 0 }], Object.assign({}, o, { delay: (o.delay || 0) + i * stagger }));
    // guard-allow: swallow-catch a cancelled animation rejects finished with AbortError, which is expected
    a.finished.then(() => { el.style.strokeDasharray = ''; }).catch(() => {}); return a; });
}
function ring(svg, cx, cy, o, { rx = 2, ry = 0.8, scale = 4, count = 2, gap = 160 } = {}) {
  const out = [];
  for (let i = 0; i < count; i++) { const e = document.createElementNS(NS, 'ellipse');
    e.setAttribute('cx', cx); e.setAttribute('cy', cy); e.setAttribute('rx', rx); e.setAttribute('ry', ry);
    e.setAttribute('fill', 'none'); e.setAttribute('stroke', 'currentColor'); e.setAttribute('stroke-width', '1'); e.setAttribute('vector-effect', 'non-scaling-stroke');
    prep(e); svg.appendChild(e);
    const a = A(e, [{ transform: 'scale(1)', opacity: .9 }, { transform: 'scale(' + scale + ')', opacity: 0 }], Object.assign({}, o, { delay: i * gap }));
    a.finished.then(() => e.remove()).catch(() => e.remove()); out.push(a); }
  return out;
}
const damp = (amp, n = 4) => Array.from({ length: n + 1 }, (_, i) => i === n ? 0 : amp * Math.pow(-0.62, i));
const rotKf = (vals) => vals.map(v => ({ transform: 'rotate(' + v + 'deg)' }));
const T = {
  ripple: (s, o) => [A(prep(q(s, 'base')[0] || s, 'center bottom'), [{ transform: 'scale(1)' }, { transform: 'scale(.98,.97)' }, { transform: 'scale(1)' }], o), ...ring(s, 12, 21, o, { rx: 2.5, ry: .7, scale: 3.6 })],
  // guard-allow: swallow-catch a cancelled animation rejects finished with AbortError, which is expected
  flow: (s, o) => q(s, 'outer').map((el, i) => { el.style.strokeDasharray = '3 2.2'; const a = A(el, [{ strokeDashoffset: 0, easing: 'cubic-bezier(.3,0,.7,1)' }, { strokeDashoffset: -10.4 }], Object.assign({}, o, { delay: i * 120 })); a.finished.then(() => el.style.strokeDasharray = '').catch(() => {}); return a; }),
  emerge: (s, o) => [A(prep(q(s, 'base')[0], 'center bottom'), [{ transform: 'translateY(6px) scale(.85)', opacity: 0 }, { transform: 'none', opacity: 1 }], o), ...q(s, 'outer').map((el, i) => A(prep(el), [{ transform: 'scaleX(.2)' }, { transform: 'scaleX(1)' }], Object.assign({}, o, { delay: 80 * i })))],
  drizzle: (s, o) => q(s, 'outer').map((el, i) => A(prep(el), [{ transform: 'translate(0,-2px)', opacity: 0 }, { opacity: 1, offset: .3 }, { transform: 'translate(-1px,2px)', opacity: 0 }], Object.assign({}, o, { delay: i * 90 }))),
  'draw-inner': (s, o) => draw(q(s, 'inner'), o, { stagger: 110 }),
  'draw-outer': (s, o) => draw(q(s, 'outer'), o, { stagger: 90 }),
  'draw-outer-rev': (s, o) => draw(q(s, 'outer').reverse(), o, { stagger: 120 }),
  unfold: (s, o) => [A(prep(s), [{ transform: 'scaleX(.35)' }, { transform: 'scaleX(1)' }], o)],
  settle: (s, o) => q(s, 'inner').map((el, i) => A(prep(el), [{ transform: 'translateY(-3px)', opacity: 0 }, { transform: 'none', opacity: 1 }], Object.assign({}, o, { delay: i * 70 }))),
  'sway-multi': (s, o) => q(s, 'base').map((el, i) => A(prep(el, 'center bottom'), rotKf(damp(i ? -4 : 5)), Object.assign({}, o, { delay: i * 140 }))),
  sway: (s, o) => [A(prep(s, '12% 88%'), rotKf([0, 6, -4, 2, -1, 0]), o)],
  sprout: (s, o) => q(s, 'base').map((el, i) => A(prep(el, i ? 'left bottom' : 'right bottom'), [{ transform: 'scale(0)' }, { transform: 'scale(1)' }], Object.assign({}, o, { delay: i * 120 }))),
  tip: (s, o) => [A(prep(q(s, 'base')[0], 'center bottom'), rotKf([0, -8, 0]), o)],
  'breathe-once': (s, o) => [A(prep(s), [{ transform: 'scale(1)' }, { transform: 'scale(1.04)' }, { transform: 'scale(1)' }], o)],
  'sequence-base': (s, o) => q(s, 'base').map((el, i) => A(el, [{ opacity: .35 }, { opacity: 1 }, { opacity: 1 }], Object.assign({}, o, { delay: i * 220 }))),
  'rise-outer': (s, o) => q(s, 'outer').map((el, i) => A(prep(el, 'center bottom'), [{ transform: 'scaleY(0)' }, { transform: 'scaleY(1)' }], Object.assign({}, o, { delay: i * 60 }))),
  'breathe-pulse': (s, o) => [A(prep(q(s, 'base')[0]), [{ transform: 'scale(1)' }, { transform: 'scale(1.03)' }, { transform: 'scale(1)' }], o), ...ring(s, 12, 13, o, { rx: 1.2, ry: 1.2, scale: 5, count: 1 })],
  transmit: (s, o) => q(s, 'outer').slice(1).map((el, i) => A(el, [{ opacity: .2 }, { opacity: 1 }, { opacity: 1 }], Object.assign({}, o, { delay: i * 220 }))),
  'tilt-settle': (s, o) => [A(prep(s, 'center bottom'), rotKf([0, 10, -3, 0]), o), ...q(s, 'inner').map(el => A(prep(el), rotKf([0, -10, 3, 0]), o))],
  swirl: (s, o) => [A(prep(s, 'center bottom'), rotKf([0, 6, -6, 6, -6, 0]), o), ...q(s, 'inner').map(el => A(prep(el), rotKf([0, -4, 4, -4, 4, 0]), Object.assign({}, o, { delay: 80 })))],
  bubbles: (s, o) => q(s, 'base').map((el, i) => A(prep(el), [{ transform: 'translateY(0)', opacity: 1 }, { transform: 'translateY(-' + (3 + i * 2) + 'px)', opacity: 0, offset: .8 }, { transform: 'translateY(2px)', opacity: 0 }, ], Object.assign({}, o, { duration: o.duration * (1 - i * .18) }))),
  'needle-slide': (s, o) => q(s, 'outer').map(el => A(prep(el), [{ transform: 'translateY(8px)' }, { transform: 'translateY(0)' }], o)),
  'fill-rise': (s, o) => draw(q(s, 'inner'), o, { reverse: false }),
  launch: (s, o) => [...q(s, 'outer').slice(0, 2).map(el => A(prep(el, 'center bottom'), [{ transform: 'scale(.6)', opacity: .3 }, { transform: 'scale(1)', opacity: 1 }], o)), A(prep(q(s, 'outer')[2], 'center top'), [{ transform: 'scaleY(1)' }, { transform: 'scaleY(.96)', offset: .4 }, { transform: 'scaleY(1)' }], o)],
  needle: (s, o) => q(s, 'outer').slice(1, 2).map(el => A(prep(el, '0% 100%'), [{ transform: 'rotate(-80deg)' }, { transform: 'rotate(6deg)', offset: .7 }, { transform: 'rotate(0)' }], o)),
  'shake-rot': (s, o) => [A(prep(s), rotKf([0, 4, -4, 4, -4, 0]), o)],
  pendulum: (s, o) => [A(prep(s, 'center top'), rotKf([0, 12, -8, 4, 0]), o)],
  crystallize: (s, o) => [A(prep(q(s, 'base')[0]), [{ transform: 'scale(.94)', opacity: .4, filter: 'brightness(1.6)' }, { transform: 'scale(1)', opacity: 1, filter: 'brightness(1)' }], o), ...draw(q(s, 'inner'), Object.assign({}, o, { delay: o.duration * .45, duration: o.duration * .55 }))],
  scan: (s, o) => [A(prep(s, '85% 85%'), rotKf([0, -14, 8, 0]), o), ...draw(q(s, 'inner'), Object.assign({}, o, { delay: o.duration * .5, duration: o.duration * .5 }))],
  slam: (s, o) => [A(prep(s, 'center bottom'), [{ transform: 'translateY(-3px) scaleY(1)' }, { transform: 'translateY(0) scaleY(.94)', offset: .55 }, { transform: 'translateY(0) scaleY(1)' }], o)],
  chain: (s, o) => [...q(s, 'base').map((el, i) => A(el, [{ opacity: .3 }, { opacity: 1 }], Object.assign({}, o, { delay: i * 260, duration: o.duration / 3 }))), ...draw(q(s, 'outer'), Object.assign({}, o, { delay: 200, duration: o.duration / 3 }), { stagger: 260 })],
  propagate: (s, o) => [...draw(q(s, 'outer'), Object.assign({}, o, { duration: o.duration * .5 }), { stagger: 90 }), ...q(s, 'base').map((el, i) => A(el, [{ opacity: .4 }, { opacity: 1 }], Object.assign({}, o, { delay: i * 160, duration: o.duration * .4 })))],
  brace: (s, o) => q(s, 'outer').map((el, i) => i < 2 ? A(prep(el), [{ transform: 'translateX(' + (i ? 1 : -1) + 'px)' }, { transform: 'none' }], o) : A(el, [{ opacity: 0 }, { opacity: 1 }], Object.assign({}, o, { delay: (i - 2) * 90 }))),
  bars: (s, o) => q(s, 'inner').map((el, i) => A(prep(el, 'center bottom'), [{ transform: 'scaleY(0)' }, { transform: 'scaleY(1)' }], Object.assign({}, o, { delay: i * 80 }))),
  pen: (s, o) => [A(prep(q(s, 'base')[0], 'left bottom'), rotKf([0, 6, 0]), o), ...draw(q(s, 'outer'), o)],
  'spin-glint': (s, o) => [A(prep(s), [{ transform: 'perspective(60px) rotateY(0)' }, { transform: 'perspective(60px) rotateY(180deg)' }, { transform: 'perspective(60px) rotateY(360deg)' }], o)],
  facet: (s, o) => [A(prep(q(s, 'base')[0]), [{ transform: 'rotate(-60deg)', filter: 'brightness(1.5)' }, { transform: 'rotate(0)', filter: 'brightness(1)' }], o)],
  lock: (s, o) => q(s, 'outer').map(el => A(prep(el, 'center bottom'), [{ transform: 'translateY(-2.5px)' }, { transform: 'translateY(.4px) scaleY(.97)', offset: .7 }, { transform: 'none' }], o)),
  turn: (s, o) => [A(prep(s, '31% 69%'), rotKf([0, 35, 0]), o)],
  flap: (s, o) => q(s, 'outer').map(el => A(prep(el, 'left bottom'), rotKf([0, -10, 0]), o)),
  coin: (s, o) => [A(prep(q(s, 'base')[0]), [{ transform: 'perspective(60px) rotateY(0)' }, { transform: 'perspective(60px) rotateY(360deg)' }], o)],
  dial: (s, o) => q(s, 'inner').map(el => A(prep(el, '50% 50%'), [{ transform: 'rotate(0)' }, { transform: 'rotate(180deg)' }], Object.assign({}, o, { easing: CURVAS.degrau }))),
  store: (s, o) => [...q(s, 'outer').map(el => A(prep(el, 'center bottom'), [{ transform: 'scale(1.3)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], o)), A(prep(q(s, 'base')[0], 'center bottom'), [{ transform: 'scaleY(1)' }, { transform: 'scaleY(.96)', offset: .6 }, { transform: 'scaleY(1)' }], o)],
  release: (s, o) => [A(prep(q(s, 'base')[0], 'center bottom'), [{ transform: 'scale(1)' }, { transform: 'scale(1.03)', offset: .3 }, { transform: 'scale(1)' }], o), ...q(s, 'outer').map(el => A(prep(el, 'center bottom'), [{ transform: 'scale(.6)', opacity: .2 }, { transform: 'scale(1)', opacity: 1 }], o))],
  hands: (s, o) => q(s, 'inner').map(el => A(prep(el, '0% 100%'), [{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }], o)),
  flip: (s, o) => [A(prep(s, 'center top'), [{ transform: 'perspective(40px) rotateX(0)' }, { transform: 'perspective(40px) rotateX(-70deg)', offset: .5 }, { transform: 'perspective(40px) rotateX(0)' }], o)],
  cycle: (s, o) => [...q(s, 'outer').map(el => A(prep(el, '50% 50%'), [{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }], o))],
  hourglass: (s, o) => [A(prep(s), [{ transform: 'rotate(0)' }, { transform: 'rotate(180deg)' }], o)],
  check: (s, o) => [A(prep(q(s, 'base')[0]), [{ transform: 'scale(.85)', opacity: .5 }, { transform: 'scale(1)', opacity: 1 }], o), ...draw(q(s, 'inner'), Object.assign({}, o, { delay: o.duration * .35, duration: o.duration * .65 }))],
  cross: (s, o) => [A(prep(s), rotKf([0, 2, -2, 0]), o), ...draw(q(s, 'inner'), o, { stagger: 140 })],
  dots: (s, o) => q(s, 'inner').map((el, i) => A(el, [{ opacity: .25 }, { opacity: 1 }, { opacity: .25 }], Object.assign({}, o, { delay: i * 160 }))),
  splash: (s, o) => [A(prep(q(s, 'base')[0]), [{ transform: 'translateY(-4px)', opacity: 0 }, { transform: 'none', opacity: 1 }], Object.assign({}, o, { duration: o.duration * .4 })), ...draw(q(s, 'outer'), Object.assign({}, o, { delay: o.duration * .35, duration: o.duration * .65 }), { stagger: 80 })],
  pour: (s, o) => [A(prep(q(s, 'base')[1]), [{ transform: 'translateY(-3px)', opacity: 0 }, { transform: 'none', opacity: 1 }], o), ...q(s, 'inner').map(el => A(prep(el), [{ transform: 'translateY(1px)' }, { transform: 'none' }], o))],
  enter: (s, o) => q(s, 'outer').slice(1).map(el => A(prep(el), [{ transform: 'translateX(-3px)', opacity: 0 }, { transform: 'none', opacity: 1 }], o)),
};
export function animarIcone(svg, id, opts = {}) {
  const m = MOVIMENTOS[id]; if (!m || !svg || reduz() || typeof svg.animate !== 'function') return [];
  const o = { duration: opts.duracao || m.dur, easing: CURVAS[m.curva] || CURVAS.corrente, iterations: opts.loop ? Infinity : 1 };
  try { return (T[m.tipo] || T['breathe-once'])(svg, o).filter(Boolean); } catch (e) { console.warn('Icon animation failed; the icon stays static', id, e); return []; }
}
/* Binds hover and focus on every [data-wata-icone] inside root. */
export function ligarIcones(root = document) {
  root.querySelectorAll('[data-wata-icone]').forEach(host => {
    const svg = host.matches('svg') ? host : host.querySelector('svg'); const id = host.getAttribute('data-wata-icone');
    let busy = false; const go = () => { if (busy) return; const a = animarIcone(svg, id); if (!a.length) return; busy = true; Promise.allSettled(a.map(x => x.finished)).then(() => busy = false); };
    host.addEventListener('mouseenter', go); host.addEventListener('focusin', go);
  });
}
if (typeof window !== 'undefined') window.WataIcones = { animarIcone, ligarIcones, MOVIMENTOS };
