#!/usr/bin/env bash
# Pre-commit gate: blocks the commit on any guard violation, type error or failing test.
# Git runs hooks from the root of the working tree. Not installed automatically; see README.md.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
cd "$root"

# Yarn classic, pinned, without requiring a global install.
yarn_cmd() {
  if command -v yarn >/dev/null 2>&1; then yarn "$@"; else npx --yes yarn@1.22.22 "$@"; fi
}

changed="$(git diff --cached --name-only --diff-filter=ACMRD)"
touches() { printf '%s\n' "$changed" | grep -qE "$1"; }

step() { printf '\n== %s\n' "$1"; }

step 'code guards'
node --test tools/guards/
node tools/guards/check.mjs

if touches '^backend/'; then
  step 'backend: types'
  (cd backend && npx tsc --noEmit)
  step 'backend: security suite'
  log="$(mktemp)"
  trap 'rm -f "$log"' EXIT
  (cd backend && yarn_cmd test:security) 2>&1 | tee "$log"
  # A handle left open by a test (or a worker that does not exit) is a leak: blocked, not ignored
  if grep -qE 'open handles? potentially keeping Jest from exiting|failed to exit gracefully' "$log"; then
    echo 'a test left a handle open (see the report above): commit blocked' >&2
    exit 1
  fi
fi

if touches '^frontend/'; then
  step 'frontend: types'
  (cd frontend && npx tsc --noEmit -p .)
  # Lint errors are errors: none is kept as a baseline (5 had piled up unnoticed before this step existed)
  step 'frontend: lint'
  (cd frontend && npx eslint .)
  step 'frontend: tests'
  if node -e 'process.exit(require("./frontend/package.json").scripts?.test ? 0 : 1)'; then
    (cd frontend && yarn_cmd test)
  else
    echo 'frontend has no test script: a frontend change cannot be verified, commit blocked' >&2
    exit 1
  fi
fi

if touches '^contracts/'; then
  step 'contracts: tests'
  (cd contracts && npx hardhat test)
fi

printf '\nall checks passed\n'
