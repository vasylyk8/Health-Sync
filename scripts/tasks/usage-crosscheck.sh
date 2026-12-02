#!/usr/bin/env bash
# Read-only weekly usage cross-check (KROK vs Firebase Auth vs App Store / TestFlight). Counts only.
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
OUT="$(mktemp)"
node scripts/usage-crosscheck.mjs > "$OUT"
python3 "$ROOT/scripts/tasks/usage-crosscheck.py" "$OUT"
