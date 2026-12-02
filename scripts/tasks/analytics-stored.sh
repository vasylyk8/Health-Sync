#!/usr/bin/env bash
# Read-only: prints the latest aggregate stored-data snapshot (bytes, record counts, sync state). No ids, no health values.
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
node scripts/analytics-stored.mjs
