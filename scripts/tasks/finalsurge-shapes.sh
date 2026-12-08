#!/usr/bin/env bash
# Read-only: field names and types of the Final Surge data stored for the test accounts (no values). docs/FINAL_SURGE.md
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
step "Final Surge data shapes"
node scripts/finalsurge-shapes.mjs
step "Final Surge sync log (last 24h, codes only)"
gcloud logging read 'jsonPayload.message=~"^finalsurge"' --freshness=24h --limit=40 \
  --format='value(timestamp,jsonPayload.message,jsonPayload.result,jsonPayload.code,jsonPayload.check,jsonPayload.count,jsonPayload.records)' || true
