#!/usr/bin/env bash
# Read-only: why upload files were rejected in the last 8 days (from the ingest log). Prints time, a short account
# prefix and the rejection reason (field names and line numbers, never record values), plus a count per reason.
source "$(dirname "$0")/lib.sh"
step "rejected upload files (last 8 days)"
gcloud logging read 'resource.type="cloud_run_revision" AND jsonPayload.message="batch rejected"' \
  --freshness=8d --limit=500 --format=json | python3 -c '
import json, sys, collections, re
rows = json.load(sys.stdin)
reasons = collections.Counter()
for r in rows:
    p = r.get("jsonPayload", {})
    uid = str(p.get("uid", "?"))
    if uid.startswith("synthetic-"): continue
    reason = str(p.get("reason", "?"))
    print(r.get("timestamp", "?")[:19], uid[:6], reason)
    reasons[re.sub(r"line \d+", "line N", reason)] += 1
print()
print(f"{sum(reasons.values())} rejected files")
for k, n in reasons.most_common(): print(f"{n:4}  {k}")
'
step "records skipped inside stored files (last 8 days)"
gcloud logging read 'resource.type="cloud_run_revision" AND jsonPayload.message="invalid records skipped"' \
  --freshness=8d --limit=200 --format='value(timestamp,jsonPayload.records,jsonPayload.note)' | head -20 || true
