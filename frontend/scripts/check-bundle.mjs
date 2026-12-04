// Build guard: the first page load stays small and the heavy parts load only on demand.
// Fails the build if the entry chunk exceeds the budget or statically imports the wallet SDK or the app screens.
import fs from 'node:fs';
import path from 'node:path';

const DIST = path.resolve(process.argv[2] ?? 'dist');
const ENTRY_BUDGET_KB = 400;
const ON_DEMAND = [/^metamask-sdk-/, /^AppV2-/];

const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
const entries = [...html.matchAll(/<script[^>]+src="\/assets\/([^"]+\.js)"/g)].map(m => m[1]);
if (entries.length !== 1) throw new Error(`expected exactly one entry script in index.html, found ${entries.length}`);
const problems = [];
const preloads = [...html.matchAll(/rel="modulepreload"[^>]*href="\/assets\/([^"]+)"/g)].map(m => m[1]);
for (const p of preloads) if (ON_DEMAND.some(r => r.test(p))) problems.push(`index.html preloads ${p}, which must load on demand`);

// Walk the static import graph from the entry; dynamic import() edges are not followed.
const seen = new Set();
let bytes = 0;
(function walk(file) {
  if (seen.has(file)) return;
  seen.add(file);
  const code = fs.readFileSync(path.join(DIST, 'assets', file), 'utf8');
  bytes += Buffer.byteLength(code);
  if (ON_DEMAND.some(r => r.test(file))) problems.push(`${file} is part of the initial load but must load on demand`);
  for (const m of code.matchAll(/(?:^|[;\s}])import\s*(?:[\w*{}\s,$]+from\s*)?["']\.\/([^"']+\.js)["']/g)) walk(m[1]);
})(entries[0]);

// The component gallery is a dev-server tool: nothing of it may reach a production build.
const GALLERY_MARKS = [/^GaleriaV2-/, /^Galeria-/];
// Sample-data notice and the gallery's own title (its strings live in src/v2/galeria/textos.ts, never in the app dictionary)
const GALLERY_TEXTS = ['Fictional sample values. Testnet only.', 'Biblioteca de componentes', 'Component library'];
for (const f of fs.readdirSync(path.join(DIST, 'assets'))) {
  if (GALLERY_MARKS.some(r => r.test(f))) problems.push(`${f} is the component gallery, which is not shipped`);
  else if (f.endsWith('.js') && GALLERY_TEXTS.some(x => fs.readFileSync(path.join(DIST, 'assets', f), 'utf8').includes(x))) problems.push(`${f} carries the component gallery, which is not shipped`);
}

// No chunk may pass the size Vite warns about: a warning in the build is a defect, not a baseline
const CHUNK_BUDGET_KB = 600;
for (const f of fs.readdirSync(path.join(DIST, 'assets')).filter(x => x.endsWith('.js'))) {
  // Vite measures chunks in kB of 1000 bytes; the same unit keeps this guard aligned with its warning
  const k = fs.statSync(path.join(DIST, 'assets', f)).size / 1000;
  if (k > CHUNK_BUDGET_KB) problems.push(`${f} is ${k.toFixed(1)} kB, budget ${CHUNK_BUDGET_KB} kB per chunk (split it with a lazy import)`);
}

const kb = bytes / 1024;
if (kb > ENTRY_BUDGET_KB) problems.push(`initial load is ${kb.toFixed(1)} kB, budget ${ENTRY_BUDGET_KB} kB`);
if (problems.length) { console.error('Bundle guard failed:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log(`Bundle guard ok: initial load ${kb.toFixed(1)} kB in ${seen.size} file(s); wallet SDK and screens load on demand; no component gallery.`);
