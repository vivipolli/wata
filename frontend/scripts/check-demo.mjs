// Build guard of the demo mode (src/v2/demo): fails the build if the demo could reach the API or the network.
//  1. The demo sources pass the demo-network code guard (no network primitive, no real API client or wallet
//     configuration; the entry locks the network and installs the in-memory adapter).
//  2. The built demo carries both barriers (their markers are in the shipped chunks) and is not part of the
//     first page load of the real app.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan } from '../../tools/guards/rules.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '..', '..');
const DIST = path.resolve(process.argv[2] ?? 'dist');
const problemas = [];

function arquivos(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? arquivos(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}
const fontes = arquivos(path.join(RAIZ, 'frontend/src/v2/demo')).map(f => ({ path: path.relative(RAIZ, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }));
if (!fontes.some(f => f.path === 'frontend/src/v2/demo/DemoApp.tsx')) problemas.push('frontend/src/v2/demo/DemoApp.tsx is missing');
for (const v of scan(fontes).violations.filter(x => x.rule === 'demo-network')) problemas.push(`${v.path}:${v.line} demo-network`);

const MARCAS = ['wata-demo:adaptador', 'wata-demo:rede-bloqueada'];
const assets = path.join(DIST, 'assets');
const js = fs.readdirSync(assets).filter(f => f.endsWith('.js')).map(f => ({ f, code: fs.readFileSync(path.join(assets, f), 'utf8') }));
for (const m of MARCAS) if (!js.some(x => x.code.includes(m))) problemas.push(`no built chunk carries ${m}: the demo would ship without that barrier`);
const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
const entrada = [...html.matchAll(/<script[^>]+src="\/assets\/([^"]+\.js)"/g)].map(m => m[1]);
for (const e of entrada) if (MARCAS.some(m => js.find(x => x.f === e)?.code.includes(m))) problemas.push(`${e} (entry) carries the demo: it must load only on a /demo page`);

if (problemas.length) { console.error('Demo guard failed:\n- ' + problemas.join('\n- ')); process.exit(1); }
console.log(`Demo guard ok: ${fontes.length} demo source file(s) with no network path; network lock and in-memory adapter shipped in the demo chunk only.`);
