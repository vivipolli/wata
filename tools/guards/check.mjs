#!/usr/bin/env node
// Runs the code guards over the files tracked by git and exits 1 on any violation.
// Usage: node tools/guards/check.mjs [--summary] [--json] [--allowed]
//   --summary  counts per rule only
//   --json     machine-readable output
//   --allowed  also list the justified escapes (guard-allow comments)
// Matched values are never printed: the output is path:line and the rule id.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { RULES, scan, isIgnored, pathViolations } from './rules.mjs';

const MAX_BYTES = 2 * 1024 * 1024;

// Tracked files plus new files not ignored by git: a file about to be added is checked before its first commit,
// not only once it is tracked (new screens and routes would otherwise escape the manual run).
function trackedPaths() {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return out.split('\0').filter(Boolean);
}

function load(paths) {
  const files = [], skipped = [];
  for (const path of paths) {
    let size;
    try { size = statSync(path).size; } catch (err) { skipped.push({ path, why: `unreadable: ${err.code ?? 'error'}` }); continue; }
    if (size > MAX_BYTES) { skipped.push({ path, why: 'larger than 2 MB' }); continue; }
    const buf = readFileSync(path);
    if (buf.includes(0)) { skipped.push({ path, why: 'binary' }); continue; }
    files.push({ path, text: buf.toString('utf8') });
  }
  return { files, skipped };
}

const args = new Set(process.argv.slice(2));
const tracked = trackedPaths();
const { files, skipped } = load(tracked.filter(p => !isIgnored(p)));
const scanned = scan(files);
const violations = [...pathViolations(tracked), ...scanned.violations];
const { allowed } = scanned;

const counts = Object.fromEntries(Object.keys(RULES).map(r => [r, 0]));
for (const v of violations) counts[v.rule]++;

if (args.has('--json')) {
  console.log(JSON.stringify({ scanned: files.length, skipped, counts, violations, allowed }, null, 1));
} else {
  if (!args.has('--summary')) {
    for (const v of violations) console.log(`${v.path}:${v.line}  [${v.rule}]  ${RULES[v.rule]}`);
    if (args.has('--allowed')) for (const a of allowed) console.log(`${a.path}:${a.line}  [${a.rule}] allowed: ${a.reason}`);
  }
  console.log(`\nscanned ${files.length} files, skipped ${skipped.length}, ${violations.length} violation(s), ${allowed.length} justified escape(s)`);
  for (const [rule, n] of Object.entries(counts)) if (n) console.log(`  ${rule}: ${n}`);
}
process.exit(violations.length ? 1 : 0);
