# Code guards

Patterns that must not come back once fixed. Dependency-free: plain Node (ESM) and `node:test`.

## Run

```bash
node tools/guards/check.mjs            # every violation as path:line [rule]; exit 1 if any
node tools/guards/check.mjs --summary  # counts per rule
node tools/guards/check.mjs --allowed  # also list justified escapes
node tools/guards/check.mjs --json     # machine-readable
node --test tools/guards/              # tests of the guards themselves
```

Only files tracked by git are read. Vendored code, build output, lockfiles, binaries and this folder are skipped. Matched values are never printed, which matters for the `secrets` rule.

## Rules

| Rule | What it catches |
|---|---|
| `paid-query` | `new ContractCallQuery` / `new AccountInfoQuery` in source code (reads go through the Mirror Node) |
| `error-leak` | `error.message` sent in responses from `backend/src/routes` |
| `open-host` | `0.0.0.0`, `host: true`, `cors: true` in configs and scripts; `listen(...)` without a host |
| `unsafe-html` | `dangerouslySetInnerHTML` built with interpolation or concatenation |
| `float-money` | `Number`, `parseFloat`, `Math.round`, `toFixed`, `* 1e8`, `/ 1e8` on a line about hbar/tinybar/weibar/amount/balance/deposit |
| `private-key-ui` | `prompt(` or a key/seed input in frontend code |
| `legacy-write` | escrow `submitBatch`/`release` outside their single owners (`WRITE_OWNERS` in `rules.mjs`) |
| `swallow-catch` | empty `catch`, or a `catch` that only returns null/undefined/[]/false, and `.catch(() => {})` |
| `secrets` | key- or token-looking values (0x + 64 hex after KEY/SECRET/TOKEN/PRIVATE names, Pinata credentials, JWTs, PEM private keys) |
| `internal-reference` | a home directory path, a private capitals folder after an underscore, or an internal note id such as `(L-26)` in any tracked text file |
| `ambiguous-key` | `PrivateKey.fromString(` in source code (raw hex is read as ED25519; keys go through `parsePrivateKey`) |
| `tracked-database` | a database file (`.db`, `.sqlite` and their journals) tracked by git |
| `tracked-dependencies` | any path under `node_modules/` tracked by git (tests would run on stale copies instead of the versions the lockfile pins) |

`float-money`, `swallow-catch` and `unsafe-html` are line heuristics. Tests in `check.test.mjs` pin what each rule must and must not match.

## Accepting a line on purpose

Put `guard-allow: <rule-id> <reason>` on the same line or the line above. The reason is required (three or more characters) and every escape is listed with `--allowed`. Use it only when the pattern is correct there, never to silence a bug.

## Pre-commit gate (not installed automatically)

`tools/guards/pre-commit.sh` blocks a commit when any of these fails: the guard tests, the guard scan, and, for the folders touched by the commit, backend types and security suite, frontend types and tests, contract tests.

Install it in one worktree only (the `.git` directory is shared between worktrees, so plain `core.hooksPath` would apply to all of them):

```bash
git config extensions.worktreeConfig true
git config --worktree core.hooksPath "$(git rev-parse --show-toplevel)/tools/guards/hooks"
```

Check with `git config --worktree --get core.hooksPath`. Remove with `git config --worktree --unset core.hooksPath`.
