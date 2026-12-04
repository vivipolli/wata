#!/bin/bash
# Runs the remaining steps of the escrow v3.2 testnet redeploy, one after the other. Run from anywhere:
#   bash backend/src/scripts/runTestnetV32.sh            run every pending step
#   bash backend/src/scripts/runTestnetV32.sh --plan-only  dry run of the first pending step only; sends nothing
#
# For each step: free dry run first (the plan and its worst case), then the real run with that worst case,
# rounded up to the next 0.01 HBAR, as --budget-hbar. The cost of each step and the running total are printed.
# It stops at the first failure (never retries a paid step) and when the total passes the approved 141.74 HBAR.
# It resumes from the ledger record: a step already recorded as done is skipped, and the steps themselves
# resume an interrupted upload from the file on the ledger. It never reads or prints keys: the steps load their
# own environment.
#
# Tests replace the real command: V32_RUNNER (command), V32_STATE (record file), V32_PAUSE_SEC, V32_TOTAL_BUDGET_HBAR.
set -u
cd "$(dirname "$0")/../.." || exit 2
export PATH="${HOME:-/nonexistent}/.local/opt/node-v24.22.2-linux-x64/bin:$PATH"

RUNNER="${V32_RUNNER:-npx tsx src/scripts/testnetDeployEscrow.ts}"
STATE="${V32_STATE:-../contracts/deployments/hedera-testnet-escrow-v3-2.json}"
LIMIT="${V32_TOTAL_BUDGET_HBAR:-141.74}"
PAUSE="${V32_PAUSE_SEC:-8}"
DELEGATE="0x3a64e56bc635ef3dcd716ae2580d632fd1f57efa"
PLAN_ONLY=0
[ "${1:-}" = "--plan-only" ] && PLAN_ONLY=1

# step | arguments after it | record key that proves it is done ("verified" for uploads: a started upload is not done)
STEPS=(
  "upload-oracle-manager||oracleManagerUpload.verified"
  "deploy-oracle-manager||oracleManager"
  "authorize-oracle||oracleAuthorization"
  "propose-oracle-owner||oracleOwnerProposed"
  "accept-oracle-owner||oracleOwnerAccepted"
  "upload-escrow||escrowUpload.verified"
  "deploy-escrow||escrow"
  "upload-gate||gateUpload.verified"
  "deploy-gate||gate"
  "set-financial-manager||financialManagerSet"
  "register-mandate|$DELEGATE|mandate"
  "decommission-v3||"
)

recorded() { # $1 = key or key.field; true if the record has it
  [ -n "$1" ] || return 1
  node -e '
    const fs = require("fs"); let s = {}
    try { s = JSON.parse(fs.readFileSync(process.argv[1], "utf8")) } catch { process.exit(1) }
    const [key, field] = process.argv[2].split(".")
    const v = s[key]
    process.exit(v && (!field || v[field] === true) ? 0 : 1)
  ' "$STATE" "$1"
}

stop() { # $1 = step, $2 = reason
  echo ""
  echo "STOP at step $1: $2"
  echo "Nothing more was sent. Tell the person who orchestrates this which step stopped and what was printed above."
  echo "After the cause is understood, run the same command again: it resumes from the ledger and skips what is done."
  exit 1
}

total="0"
for entry in "${STEPS[@]}"; do
  IFS='|' read -r step args key <<< "$entry"
  if recorded "$key"; then echo "skip $step (already recorded as done)"; continue; fi

  if awk -v t="$total" -v l="$LIMIT" 'BEGIN { exit !(t >= l) }'; then
    stop "$step" "the total spent so far ($total HBAR) reached the approved total of $LIMIT HBAR"
  fi

  echo ""
  echo "=== $step"
  dry=$($RUNNER $step $args --network=testnet --dry-run 2>&1); code=$?
  echo "$dry" | grep -E "worst case|plan for|Nothing to do|failed|refus|Error" | cut -c1-200
  [ $code -eq 0 ] || stop "$step" "the free dry run failed (exit $code); nothing was sent for this step"
  worst=$(echo "$dry" | grep -oE "worst case [0-9]+\.[0-9]+ HBAR" | head -1 | grep -oE "[0-9]+\.[0-9]+")
  if [ -z "$worst" ]; then echo "nothing to spend in $step: skipped"; continue; fi
  [ "$PLAN_ONLY" = 1 ] && { echo "plan only: $step would be sent with a budget of $worst HBAR or a little more; nothing was sent"; exit 0; }
  budget=$(awk -v w="$worst" 'BEGIN { printf "%.2f", int(w * 100 + 0.999999) / 100 }')
  echo "budget $budget HBAR"

  out=$($RUNNER $step $args --network=testnet --budget-hbar="$budget" 2>&1); code=$?
  echo "$out" | grep -v "preflight ok\|npm notice" | cut -c1-220
  [ $code -eq 0 ] || stop "$step" "the step failed (exit $code). The cause must be proved before another paid attempt"

  spent=$(echo "$out" | grep -oE "spent [0-9]+\.[0-9]+ HBAR" | grep -oE "[0-9]+\.[0-9]+" | awk '{ s += $1 } END { printf "%.8f", s }')
  total=$(awk -v t="$total" -v s="$spent" 'BEGIN { printf "%.8f", t + s }')
  echo "step $step spent $spent HBAR; total spent so far $total HBAR of the approved $LIMIT"
  if awk -v t="$total" -v l="$LIMIT" 'BEGIN { exit !(t > l) }'; then
    stop "$step" "the total spent ($total HBAR) passed the approved total of $LIMIT HBAR"
  fi
  sleep "$PAUSE"
done

echo ""
echo "All steps are recorded. Total spent in this run: $total HBAR."
