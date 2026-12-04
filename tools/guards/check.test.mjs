// Tests for the code guards: each rule has fixtures that must trigger and fixtures that must not.
// Run with: node --test tools/guards/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scan, isIgnored, RULES, pathViolations } from './rules.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const rulesFor = (path, text) => scan([{ path, text }]).violations.map(v => v.rule);
const fires = (rule, path, text) => assert.ok(rulesFor(path, text).includes(rule), `${rule} should fire on ${path}: ${text}`);
const quiet = (rule, path, text) => assert.ok(!rulesFor(path, text).includes(rule), `${rule} should not fire on ${path}: ${text}`);

// Built at runtime so this file never holds a literal that looks like a key.
const HEX64 = 'ab'.repeat(32);

test('every rule has a reason', () => {
  for (const [id, reason] of Object.entries(RULES)) {
    assert.ok(reason.length >= 20, id);
    assert.doesNotMatch(reason, /\bL-\d\d\b/, `${id}: the reason must stand on its own, without an internal note id`);
  }
});

test('internal-reference', () => {
  const home = '/' + ['home', 'someone', 'dev', 'x.json'].join('/');
  const folder = '_' + 'PLANNING' + '_T1';
  fires('internal-reference', 'contracts/deployments/x.json', `"documentPath": "${home}"`);
  fires('internal-reference', 'backend/src/a.ts', `const dir = path.join(root, '${folder}', 'mandates')`);
  fires('internal-reference', 'backend/src/a.ts', '// reconciled before any resend (' + 'L-26).');
  fires('internal-reference', 'frontend/src/a.ts', ' * failure to retry (lesson ' + 'L-26): the amount settles it');
  fires('internal-reference', 'backend/__tests__/a.test.ts', "describe('after a lost outcome (lessons " + "L-15, L-19)', () => {");
  quiet('internal-reference', 'backend/src/a.ts', "const dir = path.join(root, 'contracts', 'deployments')");
  quiet('internal-reference', 'backend/src/a.ts', "const dir = process.env.MANDATE_DOCUMENTS_DIR");
  quiet('internal-reference', 'README.md', 'The pilot runs in RH-VII, the Macaé and Ostras region.');
  quiet('internal-reference', 'frontend/src/a.ts', 'const label = `L-${n}`');
});

test('paid-query', () => {
  fires('paid-query', 'backend/src/services/x.ts', 'const r = await new ContractCallQuery().execute(c)');
  fires('paid-query', 'contracts/scripts/v.js', 'const q = new AccountInfoQuery()');
  quiet('paid-query', 'backend/__tests__/x.test.ts', 'jest.spyOn(new ContractCallQuery(), "execute")');
  quiet('paid-query', 'backend/src/services/x.ts', 'import { ContractCallQuery } from "@hashgraph/sdk"');
  quiet('paid-query', 'backend/src/services/x.ts', 'const q = new AccountBalanceQuery()');
});

test('error-leak', () => {
  fires('error-leak', 'backend/src/routes/a.ts', "message: error instanceof Error ? error.message : 'Unknown error'");
  fires('error-leak', 'backend/src/routes/a.ts', 'res.json({ error: err.message })');
  fires('error-leak', 'backend/src/routes/a.ts', 'reason: (error as Error).message');
  quiet('error-leak', 'backend/src/routes/a.ts', "console.error('failed', error.message)");
  quiet('error-leak', 'backend/src/services/a.ts', 'throw new Error(error.message)');
  quiet('error-leak', 'backend/src/routes/a.ts', "res.status(500).json({ error: 'Failed', requestId })");
});

test('open-host', () => {
  fires('open-host', 'frontend/package.json', '"serve": "vite preview --host 0.0.0.0 --port 5173"');
  fires('open-host', 'frontend/vite.config.js', '    host: true,');
  fires('open-host', 'frontend/vite.config.js', '    cors: true,');
  fires('open-host', 'backend/src/server.ts', 'app.listen(PORT, () => {');
  fires('open-host', 'backend/src/server.ts', 'app.listen(PORT)');
  fires('open-host', 'backend/src/server.ts', 'server.listen(Number(PORT), async () => {})');
  quiet('open-host', 'backend/src/server.ts', 'app.listen(PORT, HOST, () => {');
  quiet('open-host', 'backend/src/server.ts', "app.listen(Number(PORT), '127.0.0.1', () => {");
  quiet('open-host', 'frontend/vite.config.js', "    host: '127.0.0.1',");
  quiet('open-host', 'backend/__tests__/x.test.ts', "const host = '0.0.0.0'");
});

test('unsafe-html', () => {
  fires('unsafe-html', 'frontend/src/v2/Icone.tsx', 'return <svg dangerouslySetInnerHTML={{ __html: `<title>${rotulo}</title>${svg}` }} />');
  fires('unsafe-html', 'frontend/src/a.tsx', "<div dangerouslySetInnerHTML={{ __html: '<b>' + name + '</b>' }} />");
  quiet('unsafe-html', 'frontend/src/a.tsx', '<svg dangerouslySetInnerHTML={{ __html: ICONES[id].linha }} />');
  quiet('unsafe-html', 'frontend/src/a.tsx', '<title>{rotulo}</title>');
});

test('float-money', () => {
  fires('float-money', 'backend/src/routes/p.ts', 'const amount = Number(req.body.amount)');
  fires('float-money', 'contracts/scripts/d.ts', 'const tinybar = BigInt(Math.round(Number(budgetHbar) * 1e8))');
  fires('float-money', 'frontend/src/a.ts', 'const hbar = balance / 100000000');
  fires('float-money', 'frontend/src/a.ts', 'const label = amount.toFixed(2)');
  quiet('float-money', 'frontend/src/a.ts', 'const id = Number(req.params.id)');
  quiet('float-money', 'backend/src/a.ts', 'const tinybar = BigInt(hbar) * 100_000_000n');
  quiet('float-money', 'backend/__tests__/a.test.ts', 'expect(Number(balance)).toBe(1)');
  quiet('float-money', 'backend/src/a.ts', '// Number(amount) is never used here');
});

test('tracked-database', () => {
  const rules = (paths) => pathViolations(paths).map(v => v.path);
  assert.deepEqual(rules(['backend/prisma/data/wata.db', 'backend/prisma/data/test-db.sqlite', 'x/a.db-shm', 'x/a.db-wal']),
    ['backend/prisma/data/wata.db', 'backend/prisma/data/test-db.sqlite', 'x/a.db-shm', 'x/a.db-wal']);
  assert.deepEqual(rules(['backend/prisma/schema.prisma', 'backend/src/db.ts', 'docs/dbml.md']), []);
});

test('tracked-dependencies', () => {
  const rules = (paths) => pathViolations(paths).map(v => `${v.rule} ${v.path}`);
  assert.deepEqual(rules(['contracts/node_modules/hardhat/package.json', 'node_modules/x/test.db']),
    ['tracked-dependencies contracts/node_modules/hardhat/package.json', 'tracked-dependencies node_modules/x/test.db']);
  assert.deepEqual(rules(['contracts/package.json', 'contracts/yarn.lock', 'docs/node_modules.md']), []);
});

test('ambiguous-key', () => {
  fires('ambiguous-key', 'backend/src/services/hcs.ts', 'this.operatorKey = PrivateKey.fromString(raw)');
  fires('ambiguous-key', 'backend/src/scripts/x.ts', 'const k = PrivateKey.fromString (raw.slice(2))');
  quiet('ambiguous-key', 'backend/src/services/operatorKey.ts', 'return PrivateKey.fromStringECDSA(raw.slice(2))');
  quiet('ambiguous-key', 'backend/src/services/operatorKey.ts', 'return PrivateKey.fromStringDer(raw)');
  quiet('ambiguous-key', 'backend/__tests__/x.test.ts', 'PrivateKey.fromString(raw)');
});

test('private-key-ui', () => {
  fires('private-key-ui', 'frontend/src/services/agreements.ts', "const privateKey = prompt('Enter your Hedera private key')");
  fires('private-key-ui', 'frontend/src/a.tsx', '<input type="password" placeholder="Private key" />');
  quiet('private-key-ui', 'frontend/src/a.tsx', 'const { prompt } = useT() // UI copy');
  quiet('private-key-ui', 'frontend/src/a.tsx', 'this component never asks for a private key');
  quiet('private-key-ui', 'backend/src/a.ts', "prompt('x')");
});

test('legacy-write', () => {
  fires('legacy-write', 'backend/src/services/oracle.ts', 'const submission = await escrow.submitBatch({')
  fires('legacy-write', 'backend/src/routes/oracle.ts', 'await this.escrow().release(0, 1)');
  quiet('legacy-write', 'backend/src/services/scorePeriod.ts', 'submission = await this.escrow().submitBatch({');
  quiet('legacy-write', 'backend/src/routes/payments.ts', 'release = await port.release(onchainAgreementId, periodId, cb)');
  quiet('legacy-write', 'backend/__tests__/x.test.ts', 'await escrow.submitBatch({})');
  quiet('legacy-write', 'backend/src/services/x.ts', 'lock.release()');
});

test('swallow-catch', () => {
  fires('swallow-catch', 'backend/src/a.ts', 'try { x() } catch {}');
  fires('swallow-catch', 'frontend/src/a.ts', 'try { x() } catch (e) {\n  // ignore\n}');
  fires('swallow-catch', 'frontend/src/a.ts', 'try { return x() } catch {\n  return null\n}');
  fires('swallow-catch', 'frontend/src/a.ts', 'load().catch(() => {})');
  fires('swallow-catch', 'frontend/src/a.ts', 'load().catch(() => null)');
  quiet('swallow-catch', 'backend/src/a.ts', "try { x() } catch (e) {\n  logger.error('x failed', e)\n  throw e\n}");
  quiet('swallow-catch', 'frontend/src/a.ts', "try { x() } catch (err) {\n  setError(err)\n}");
  quiet('swallow-catch', 'backend/__tests__/a.test.ts', 'try { x() } catch {}');
});

test('secrets: detects and never needs the value in the output', () => {
  fires('secrets', 'backend/.env.example', `HEDERA_PRIVATE_KEY=0x${HEX64}`);
  fires('secrets', 'docs/NOTES.md', `ORACLE_KEY: "${HEX64}"`);
  fires('secrets', 'backend/__tests__/x.test.ts', `const KEY = '0x${HEX64}'`);
  fires('secrets', 'x.md', '-----BEGIN ' + 'EC PRIVATE KEY-----');
  fires('secrets', 'x.env', 'PINATA_JWT=' + 'eyJhbGciOiJIUzI1NiJ9abc.eyJzdWIiOiIxMjM0NTYifQxyz.c2lnbmF0dXJlLXZhbHVlcw');
  quiet('secrets', 'backend/.env.example', 'PINATA_JWT=your_pinata_jwt_here');
  quiet('secrets', 'backend/.env.example', 'HEDERA_PRIVATE_KEY=');
  quiet('secrets', 'backend/src/a.ts', `const AUDIT_HASH = '0x${HEX64}'`);
  const out = JSON.stringify(scan([{ path: 'x.md', text: `HEDERA_PRIVATE_KEY=0x${HEX64}` }]));
  assert.ok(!out.includes(HEX64), 'the scan result must not carry the matched value');
});

test('demo-network', () => {
  const d = 'frontend/src/v2/demo/x.ts';
  fires('demo-network', d, "const r = await fetch('/api/agreements')");
  fires('demo-network', d, 'const x = new XMLHttpRequest()');
  fires('demo-network', d, "const ws = new WebSocket('wss://x')");
  fires('demo-network', d, "navigator.sendBeacon('/api/x')");
  fires('demo-network', d, "const c = axios.create({ baseURL: '/api' })");
  fires('demo-network', d, 'transports: { 296: http() }');
  fires('demo-network', d, "import apiClient from '../../services/api';");
  fires('demo-network', d, "import { configReal } from '../../config/wagmi';");
  quiet('demo-network', d, "transports: { 296: custom(provedor) }");
  quiet('demo-network', d, '// a comment that names fetch( is not code');
  quiet('demo-network', 'frontend/src/v2/demo/x.test.tsx', 'window.fetch = vi.fn()');
  quiet('demo-network', 'frontend/src/v2/telas/x.tsx', "await fetch('/api/x')");
  // The entry must lock the network and install the in-memory adapter
  fires('demo-network', 'frontend/src/v2/demo/DemoApp.tsx', 'export function prepararDemo() { bloquearRede(); }');
  quiet('demo-network', 'frontend/src/v2/demo/DemoApp.tsx', 'export function prepararDemo() { bloquearRede(); instalarAdaptador(cliente, papel, cenario); }');
});

test('justified escapes are accepted and reported; unjustified ones are not', () => {
  const ok = scan([{ path: 'backend/src/server.ts', text: '// guard-allow: open-host container binds inside its private network\napp.listen(PORT, () => {})' }]);
  assert.equal(ok.violations.length, 0);
  assert.deepEqual(ok.allowed.map(a => [a.rule, a.reason]), [['open-host', 'container binds inside its private network']]);
  const noReason = scan([{ path: 'backend/src/server.ts', text: 'app.listen(PORT) // guard-allow: open-host' }]);
  assert.equal(noReason.violations.length, 1);
  const wrongRule = scan([{ path: 'backend/src/server.ts', text: 'app.listen(PORT) // guard-allow: secrets because' }]);
  assert.equal(wrongRule.violations.length, 1);
  // A token reason ("ok", or only a block-comment end) is not a justification.
  for (const text of ['app.listen(PORT) // guard-allow: open-host ok', 'app.listen(PORT) /* guard-allow: open-host */']) {
    assert.equal(scan([{ path: 'backend/src/server.ts', text }]).violations.length, 1, text);
  }
});

test('ignored paths are never read', () => {
  for (const p of ['frontend/node_modules/x/index.js', 'contracts/artifacts/a.json', 'backend/yarn.lock', 'tools/guards/rules.mjs', 'a/logo.svg']) {
    assert.ok(isIgnored(p), p);
  }
  assert.equal(scan([{ path: 'frontend/node_modules/x.js', text: 'app.listen(PORT)' }]).violations.length, 0);
});

// A new file that is not committed yet is checked too; an ignored one is not.
test('check.mjs scans untracked files that git does not ignore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guards-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    writeFileSync(join(dir, '.gitignore'), 'ignored/\n');
    for (const rel of ['backend/src/routes/novo.ts', 'ignored/backend/src/routes/x.ts']) {
      mkdirSync(join(dir, dirname(rel)), { recursive: true });
      writeFileSync(join(dir, rel), 'const amount = Number(req.body.amount)\n');
    }
    const check = join(dirname(fileURLToPath(import.meta.url)), 'check.mjs');
    const r = spawnSync(process.execPath, [check], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /backend\/src\/routes\/novo\.ts/);
    assert.doesNotMatch(r.stdout, /ignored\//);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the pre-commit gate lints the frontend, so lint errors cannot pile up again', () => {
  const gate = readFileSync(new URL('./pre-commit.sh', import.meta.url), 'utf8');
  const frontend = gate.slice(gate.indexOf("if touches '^frontend/'"), gate.indexOf("if touches '^contracts/'"));
  assert.match(frontend, /npx eslint \./);
});
