#!/usr/bin/env bash
# Read-only: did the stored data lose anything? Sums what the compaction job logged (counts only: rows read, rows kept, bytes)
# and what the reconcile pass removed, per day. rows kept < rows read is normal (older versions of a row and rows deleted on the phone);
# a day where bytes fall while rows kept stay level is just files being re-packed. No ids, no health values.
source "$(dirname "$0")/lib.sh"
DAYS="${DAYS:-7}"
TMP="$(mktemp -d)"
step "compaction runs per day (last ${DAYS} days)"
gcloud logging read 'jsonPayload.message="compacted" AND jsonPayload.count>0' --freshness="${DAYS}d" --limit=2000 --format=json > "$TMP/compacted.json"
python3 - "$TMP/compacted.json" <<'PY'
import json, sys, collections
rows = json.load(open(sys.argv[1]))
days = collections.defaultdict(lambda: collections.Counter())
for e in rows:
    p = e.get("jsonPayload", {})
    r = days[e["timestamp"][:10]]
    r["merges"] += p.get("count", 0)
    if "rowsIn" in p:
        for k in ("rowsIn", "rowsOut", "bytesIn", "bytesOut"):
            r[k] += p.get(k, 0)
    else:
        r["before_counts_were_logged"] += 1
for day in sorted(days):
    r = days[day]
    print("%s  merges %5d  rows read %9d  rows kept %9d  MB %7.1f -> %7.1f  runs without counts %d" % (
        day, r["merges"], r["rowsIn"], r["rowsOut"], r["bytesIn"] / 1e6, r["bytesOut"] / 1e6, r["before_counts_were_logged"]))
if not days:
    print("no compaction runs logged")
PY
step "rows removed because the phone no longer has them (reconcile passes)"
gcloud logging read 'jsonPayload.message="reconcile finished"' --freshness="${DAYS}d" --limit=1000 --format='value(timestamp,jsonPayload.removed)' \
  | awk '{d=substr($1,1,10); n[d]+=$2; c[d]++} END {for (k in n) print k, "passes", c[k], "rows removed", n[k]}' | sort || true
step "sync alerts (sent only while PUSH_ENABLED is on)"
gcloud logging read 'jsonPayload.message="sync alerts"' --freshness=14d --limit=30 --format='value(timestamp,jsonPayload.count,jsonPayload.op)' || true
