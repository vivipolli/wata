// Code guards: patterns that must not come back once fixed. Each rule says what it prevents and why.
// A line can be accepted on purpose with a justified escape comment on the same line or the line
// above: `guard-allow: <rule-id> <reason>`. The reason is mandatory and every escape is reported.

export const RULES = {
  'paid-query': 'Paid Hedera query (fee + operator key); read through the Mirror Node instead.',
  'error-leak': 'Internal error message sent in an HTTP response; log it server side with a correlation id.',
  'open-host': 'Listens or serves beyond loopback, or opens CORS; services bind to 127.0.0.1.',
  'unsafe-html': 'HTML built from non-constant values in dangerouslySetInnerHTML (XSS).',
  'float-money': 'Floating point on a money amount; HBAR/tinybar/weibar only by exact integer math.',
  'private-key-ui': 'The interface asks for a private key; signing happens only in the wallet.',
  'legacy-write': 'Escrow write outside its single owner; a second path to the same on-chain write.',
  'swallow-catch': 'Error swallowed without logging or rethrowing.',
  'secrets': 'Value that looks like a key or token in a tracked file; value never printed.',
  'tracked-database': 'Database file tracked by git; it can carry users and keys into a public repository.',
  'tracked-dependencies': 'Installed dependency tracked by git; tests would run on those stale copies instead of the versions the lockfile pins.',
  'ambiguous-key': 'Private key parsed with a guessed type; use parsePrivateKey in backend/src/services/operatorKey.ts.',
  'demo-network': 'The demo mode (frontend/src/v2/demo) can reach the network or the real API client; it answers only from memory.',
  'internal-reference': 'Local machine path, private planning folder or internal note id in a tracked file; the public repository carries none.',
};

// The demo page must lock the network and install its in-memory adapter before rendering (see DemoApp.tsx)
export const DEMO_ENTRY = 'frontend/src/v2/demo/DemoApp.tsx';
const DEMO_NETWORK = [
  /\bfetch\s*\(/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bEventSource\b/, /\bsendBeacon\b/, /\bimportScripts\b/, /\bnew\s+Worker\b/,
  /\baxios\s*\.\s*(create|get|post|put|patch|delete|request|head|options)\b/, /\bgetAdapter\b/,
  // viem/wagmi transports that leave the browser
  /\b(http|webSocket|fallback)\s*\(/,
  // the real API client and the real wallet configuration (MetaMask SDK)
  /services\/api['"]/, /config\/wagmi['"]/, /\bimport\s*\(\s*['"]https?:/,
];

// Files the guard never reads: vendored code, build output, lockfiles, binaries and the guard itself
// (its source and fixtures contain the very patterns it looks for).
const IGNORED = [
  /(^|\/)node_modules\//, /(^|\/)artifacts\//, /(^|\/)typechain-types\//, /(^|\/)cache\//, /(^|\/)dist\//,
  /(^|\/)coverage\//, /(^|\/)yarn\.lock$/, /(^|\/)package-lock\.json$/,
  /\.(png|jpe?g|gif|webp|ico|svg|woff2?|ttf|otf|sqlite|db|db-shm|db-wal|pdf|zip|xlsx)$/i,
  /^tools\/guards\//,
];
export const isIgnored = (path) => IGNORED.some(r => r.test(path));

// Database files are binary, so the content rules never read them: this check works on the path alone.
const DATABASE_FILE = /\.(sqlite3?|db|db-shm|db-wal|db-journal)$/i;
export function pathViolations(paths) {
  const deps = /(^|\/)node_modules\//;
  return [
    ...paths.filter(p => DATABASE_FILE.test(p) && !deps.test(p)).map(path => ({ path, line: 0, rule: 'tracked-database' })),
    ...paths.filter(p => deps.test(p)).map(path => ({ path, line: 0, rule: 'tracked-dependencies' })),
  ];
}

const isTest = (p) => /(^|\/)__tests__\/|\.(test|spec)\.[cm]?[jt]sx?$|^contracts\/test\/|(^|\/)setupTests\.[jt]s$/.test(p);
const isCode = (p) => /\.[cm]?[jt]sx?$/.test(p);
const isSource = (p) => isCode(p) && !isTest(p) && /^(backend\/src|frontend\/src|contracts\/scripts)\//.test(p);

// Single owners of the escrow writes. Anything else calling them is a second path.
export const WRITE_OWNERS = {
  submitBatch: ['backend/src/services/scorePeriod.ts'],
  release: ['backend/src/routes/payments.ts'],
};

const ESCAPE = /guard-allow:\s*([a-z-]+)\s+(\S.*)$/;

// Returns { rule, reason } when the line (or the one above) carries a justified escape for `rule`.
function escapeFor(lines, i, rule) {
  for (const j of [i, i - 1]) {
    const m = j >= 0 ? ESCAPE.exec(lines[j]) : null;
    if (m && m[1] === rule && m[2].replace(/\*\/\s*$/, '').trim().length >= 3) return { rule, reason: m[2].replace(/\*\/\s*$/, '').trim() };
  }
  return null;
}

// --- secrets -------------------------------------------------------------------------------
const PLACEHOLDER = /^(|your[_-].*|<.*>|x+|\.\.\.|changeme|change-me|example.*|placeholder|todo|null|undefined|""|'')$/i;
function secretOnLine(line) {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line)) return true;
  if (/\b(?:[A-Z0-9]+_)*(?:KEY|SECRET|TOKEN|PRIVATE)[A-Z0-9_]*\s*[:=]\s*['"]?(?:0x)?[0-9a-fA-F]{64}\b/i.test(line)) return true;
  const pinata = /\bPINATA_(?:JWT|API_KEY|SECRET_API_KEY|API_SECRET)\s*[:=]\s*['"]?([^'"\s#]*)/.exec(line);
  if (pinata && !PLACEHOLDER.test(pinata[1])) return true;
  // A JSON Web Token: three base64url parts, the first two starting with {" encoded.
  if (/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(line)) return true;
  return false;
}

// --- internal references ---------------------------------------------------------------------
// A home directory path, a private folder named in capitals after an underscore (kept out of git),
// or an internal note id such as "(L-26)" / "(lesson L-26)": none of them means anything outside this team.
const INTERNAL_REFERENCE = [/\/home\/[a-z_][a-z0-9_-]*\//, /(^|[\s'"`(\/])_[A-Z]{6,}[A-Z0-9_]*\b/, /\((?:see |lessons? )?L-\d\d(?:, L-\d\d)*[):]/];
const internalReferenceOnLine = (line) => INTERNAL_REFERENCE.some(r => r.test(line));

// --- helpers for multi-line constructs ------------------------------------------------------
// Text of the block that starts at the first `{` at or after (line i, col c), up to its match.
function blockFrom(lines, i, c, maxLines = 25) {
  let depth = 0, out = '', started = false;
  for (let k = i; k < Math.min(lines.length, i + maxLines); k++) {
    const s = k === i ? lines[k].slice(c) : lines[k];
    for (const ch of s) {
      if (ch === '{') { depth++; if (!started) { started = true; continue; } }
      else if (ch === '}') { depth--; if (started && depth === 0) return out; }
      if (started) out += ch;
    }
    if (started) out += '\n';
  }
  return null;
}
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').trim();

// --- the scan --------------------------------------------------------------------------------
// files: [{ path, text }]. Returns { violations: [{ path, line, rule }], allowed: [{ path, line, rule, reason }] }.
export function scan(files) {
  const violations = [], allowed = [];
  const hit = (path, lines, i, rule) => {
    const esc = escapeFor(lines, i, rule);
    (esc ? allowed : violations).push(esc ? { path, line: i + 1, rule, reason: esc.reason } : { path, line: i + 1, rule });
  };

  for (const { path, text } of files) {
    if (isIgnored(path)) continue;
    const lines = text.split(/\r?\n/);
    const src = isSource(path);

    if (path === DEMO_ENTRY && !(/\bbloquearRede\(\)/.test(text) && /\binstalarAdaptador\(/.test(text))) {
      violations.push({ path, line: 1, rule: 'demo-network' });
    }
    const demo = /^frontend\/src\/v2\/demo\//.test(path) && isCode(path) && !isTest(path);

    lines.forEach((line, i) => {
      if (demo && !/^\s*(\/\/|\*|\/\*)/.test(line) && DEMO_NETWORK.some(r => r.test(line))) hit(path, lines, i, 'demo-network');

      // secrets: every tracked text file, tests included (a real key in a test is still a leak).
      if (secretOnLine(line)) hit(path, lines, i, 'secrets');
      // internal references: every tracked text file, tests and data included.
      if (internalReferenceOnLine(line)) hit(path, lines, i, 'internal-reference');

      if (src && /\bnew\s+(ContractCallQuery|AccountInfoQuery)\b/.test(line)) hit(path, lines, i, 'paid-query');
      // PrivateKey.fromString reads raw hex as ED25519, so an ECDSA key would sign as a different key
      if (src && /\bPrivateKey\.fromString\s*\(/.test(line)) hit(path, lines, i, 'ambiguous-key');

      if (/^backend\/src\/routes\//.test(path) && isCode(path) &&
          /\b(error|err|e)\b(\s+as\s+Error\))?\.message\b/.test(line) && !/^\s*(\/\/|\*)/.test(line) &&
          !/\b(console|logger|log)\.\w+\(/.test(line)) hit(path, lines, i, 'error-leak');

      const configLike = /(^|\/)package\.json$/.test(path) || /(^|\/)vite\.config\.[cm]?[jt]s$/.test(path) ||
        /(^|\/)hardhat\.config\.[cm]?[jt]s$/.test(path) || /^backend\/src\//.test(path) || /\.(ya?ml|toml)$/.test(path) || /Dockerfile|Procfile/.test(path);
      if (configLike && !isTest(path) && /0\.0\.0\.0|\bhost:\s*true\b|\bcors:\s*true\b/.test(line)) hit(path, lines, i, 'open-host');
      if (src && /\b\w+\.listen\(/.test(line)) {
        // listen(port) or listen(port, callback) has no host argument and binds every interface.
        const args = line.slice(line.indexOf('.listen(') + 8);
        // First top-level comma or closing paren (nested calls such as Number(PORT) are skipped).
        let depth = 0, end = -1, endChar = '';
        for (let k = 0; k < args.length; k++) {
          const ch = args[k];
          if (ch === '(' || ch === '[' || ch === '{') depth++;
          else if ((ch === ')' || ch === ']' || ch === '}') && depth > 0) depth--;
          else if (depth === 0 && (ch === ',' || ch === ')')) { end = k; endChar = ch; break; }
        }
        const single = endChar !== ',';
        const callbackSecond = !single && /^\s*(\(|async\b|function\b|\w+\s*=>)/.test(args.slice(end + 1));
        if (single || callbackSecond) hit(path, lines, i, 'open-host');
      }

      if (/^frontend\/src\//.test(path) && isCode(path) && !isTest(path) && line.includes('dangerouslySetInnerHTML')) {
        const after = lines.slice(i, i + 6).join('\n');
        const m = /__html:\s*([\s\S]*?)\}\s*\}/.exec(after);
        if (m && (/\$\{/.test(m[1]) || /['"`]\s*\+|\+\s*['"`]/.test(m[1]))) hit(path, lines, i, 'unsafe-html');
      }

      if (src && /\b(hbar|tinybar|weibar|amount|balance|deposit)/i.test(line) &&
          /\bNumber\(|\bparseFloat\(|\bMath\.round\(|[*/]\s*1e8\b|[*/]\s*100_?000_?000\b|\.toFixed\(/.test(line) &&
          !/^\s*(\/\/|\*)/.test(line)) hit(path, lines, i, 'float-money');

      if (/^frontend\/src\//.test(path) && isCode(path) && !isTest(path) && !/^\s*(\/\/|\*)/.test(line) &&
          (/(^|[^.\w])(window\.)?prompt\(/.test(line) ||
           (/(private\s*key|chave\s*privada|mnemonic|seed\s*phrase)/i.test(line) && /(placeholder|<input|<textarea|type=["']password)/i.test(line)))) {
        hit(path, lines, i, 'private-key-ui');
      }

      if (/^backend\/src\//.test(path) && src) {
        const w = /\b\w*(?:escrow|Escrow|port)\w*(?:\(\))?\.(submitBatch|release)\(/.exec(line);
        if (w && !WRITE_OWNERS[w[1]].includes(path)) hit(path, lines, i, 'legacy-write');
      }

      if ((/^backend\/src\//.test(path) || /^frontend\/src\//.test(path)) && src) {
        const promiseCatch = /\.catch\(\s*\(?\s*\w*\s*\)?\s*=>\s*(\{\s*\}|null|undefined|\[\]|false|\{\s*return\s*(null|undefined|\[\]|false)?\s*;?\s*\})\s*\)/.test(line);
        let blockCatch = false;
        const c = line.search(/\bcatch\s*(\(\s*\w*\s*(:\s*\w+)?\s*\))?\s*\{/);
        if (c >= 0) {
          const body = blockFrom(lines, i, c);
          if (body !== null) {
            const b = stripComments(body);
            blockCatch = b === '' || /^return\s*(null|undefined|\[\]|false|\{\s*\}|''|"")?\s*;?$/.test(b);
          }
        }
        if (promiseCatch || blockCatch) hit(path, lines, i, 'swallow-catch');
      }
    });
  }
  return { violations, allowed };
}
