#!/usr/bin/env bash
# Read-only: which Profile rows the dedicated reviewer account holds and which one get_profile picks. No health values.
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
npm run build --silent
node scripts/reviewer-profile-diag.mjs
