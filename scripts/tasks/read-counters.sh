#!/usr/bin/env bash
# Read-only: which function and which collection the Firestore reads come from (counts only: the "firestore reads" log lines of
# firebase/functions/src/readcount.ts). Close lower bound: a request's last few seconds can go unlogged; aggregation count(), query streams, live listeners and recursiveDelete (purges) are not included.
source "$(dirname "$0")/lib.sh"
HOURS="${HOURS:-24}"
TMP="$(mktemp -d)"
step "Firestore reads by function and collection (last ${HOURS}h)"
gcloud logging read 'jsonPayload.message="firestore reads"' --freshness="${HOURS}h" --limit=20000 --format=json > "$TMP/reads.json"
python3 - "$TMP/reads.json" <<'PY'
import json, sys, collections
rows = json.load(open(sys.argv[1]))
by_fn, by_pair = collections.Counter(), collections.Counter()
for e in rows:
    p = e.get("jsonPayload", {})
    n = p.get("count", 0)
    by_fn[p.get("job", "?")] += n
    by_pair[(p.get("job", "?"), p.get("op", "?"))] += n
total = sum(by_fn.values())
print("logged reads: %d from %d log lines" % (total, len(rows)))
if len(rows) >= 20000:
    print("WARNING: hit the 20000-line limit, so the totals are cut short; run again with HOURS=6")
print("-- by function")
for k, v in by_fn.most_common(15):
    print("%9d  %5.1f%%  %s" % (v, 100.0 * v / max(total, 1), k))
print("-- by function and collection (top 25)")
for (fn, col), v in by_pair.most_common(25):
    print("%9d  %5.1f%%  %s  %s" % (v, 100.0 * v / max(total, 1), fn, col))
PY
rm -rf "$TMP"
