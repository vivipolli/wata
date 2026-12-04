// Guard of the public demo build (VITE_DEMO_ONLY=1, GitHub Pages). The folder it checks is published as is, so it
// must hold no way to the backend and nothing from the team's environments: no API address (same-origin /api or
// the local http://localhost:3001), no staging wording, no real testnet account or topic of the project (0.0.10…/
// 0.0.11… numbers, the ids the project uses are seven or eight digits), no audit e-mail. It also checks the
// GitHub Pages fallback (404.html = index.html), that each demo entry (demo/<role>/index.html) is a real file, so the
// three addresses the site links to answer 200 and not through the 404 fallback, and that every asset sits under the build base.
// Usage: node scripts/check-demo-only.mjs <outDir> <base>
import fs from 'node:fs';
import path from 'node:path';

const [dir, base] = process.argv.slice(2);
if (!dir || !base) { console.error('usage: check-demo-only.mjs <outDir> <base>'); process.exit(2); }
const PROIBIDOS = [
  [/localhost:3001/, 'local backend address'],
  // The backend's routes; library text such as wagmi's docs path "/api/WagmiProvider" is not one
  [/["'`]\/api["'`]|\/api\/(?:auth|agreements|payments|periods|oracle|certificates|measurements|decisions|health)\b/, 'API path'],
  [/VITE_API_BASE_URL/, 'API setting name'],
  [/staging/i, 'staging wording'],
  [/\b0\.0\.1[01]\d{5,6}\b/, 'real testnet account or topic id'],
  // Any e-mail but the demo's fictitious ones and the "nome@dominio.org" / "name@domain.org" format hints of the sign-in form
  [/[\w.+-]+@(?!demo\.invalid|dominio\.org|domain\.org)[\w-]+\.(?:com|br|org|net|io|dev)\b/i, 'e-mail address'],
];
const achados = [];
const arquivos = [];
const andar = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) andar(f); else arquivos.push(f); } };
andar(dir);
for (const f of arquivos.filter(f => /\.(js|html|css|json|txt|map)$/.test(f))) {
  const s = fs.readFileSync(f, 'utf8');
  for (const [re, nome] of PROIBIDOS) { const m = re.exec(s); if (m) achados.push(`${path.relative(dir, f)}: ${nome} (${m[0]})`); }
}
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
if (!fs.existsSync(path.join(dir, '404.html')) || fs.readFileSync(path.join(dir, '404.html'), 'utf8') !== html) achados.push('404.html missing or different from index.html (GitHub Pages fallback)');
for (const papel of ['produtor', 'financiador', 'comite']) {
  const entrada = path.join(dir, 'demo', papel, 'index.html');
  if (!fs.existsSync(entrada) || fs.readFileSync(entrada, 'utf8') !== html) achados.push(`demo/${papel}/index.html missing or different from index.html (the entry would answer 404 on GitHub Pages)`);
}
for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) if (!m[1].startsWith(base) && !/^https?:/.test(m[1])) achados.push(`index.html: ${m[1]} is outside the base ${base}`);
if (achados.length) { console.error(`Demo-only guard FAILED:\n${achados.join('\n')}`); process.exit(1); }
console.log(`Demo-only guard ok: ${arquivos.length} file(s) under ${dir}, no API address, no staging, no real ids or e-mails; 404.html fallback and the three demo entries in place.`);
