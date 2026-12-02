#!/usr/bin/env bash
# Analytics: lists accounts (labels, dates and channels only; no ids, no health data) and applies the operator's
# internal marks from analytics-internal.conf, so the operator's own accounts are left out of every product number.
# Changes only the analytics.internal flag on the listed accounts. Reversible (UNMARK_LABELS).
source "$(dirname "$0")/lib.sh"
CONF="$(dirname "$0")/analytics-internal.conf"
MARK_LABELS=""; UNMARK_LABELS=""
[[ -f "$CONF" ]] && source "$CONF"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
if [[ -n "$UNMARK_LABELS" ]]; then step "removing internal marks"; node scripts/analytics-internal.mjs unmark "$UNMARK_LABELS"; fi
if [[ -n "$MARK_LABELS" ]]; then step "marking the operator's accounts internal"; node scripts/analytics-internal.mjs mark "$MARK_LABELS"; fi
step "accounts"
node scripts/analytics-internal.mjs list
