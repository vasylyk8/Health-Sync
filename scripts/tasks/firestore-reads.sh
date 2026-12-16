#!/usr/bin/env bash
# Read-only: when are the database reads made? Document reads per hour of the day (UTC), summed over the last DAYS days, from Cloud Monitoring.
# Hours with the hourly analytics job (:07), the daily rollup (03:07), the 3-hourly provider syncs and the 6-hourly jobs stand out from user traffic.
source "$(dirname "$0")/lib.sh"
DAYS="${DAYS:-3}"
TMP="$(mktemp -d)"
START=$(date -u -d "-${DAYS} days" +%Y-%m-%dT%H:00:00Z); END=$(date -u +%Y-%m-%dT%H:00:00Z)
step "Firestore document reads per hour of day (UTC), last ${DAYS} days"
F=$(python3 -c 'import urllib.parse;print(urllib.parse.quote("metric.type=\"firestore.googleapis.com/document/read_count\""))')
api GET "https://monitoring.googleapis.com/v3/projects/$P/timeSeries?filter=$F&interval.startTime=$START&interval.endTime=$END&aggregation.alignmentPeriod=3600s&aggregation.perSeriesAligner=ALIGN_SUM&aggregation.crossSeriesReducer=REDUCE_SUM" > "$TMP/reads.json"
python3 - "$TMP/reads.json" <<'PY'
import json, sys, collections
d = json.load(open(sys.argv[1]))
byhour = collections.Counter()
total = 0
for ts in d.get("timeSeries", []):
    for p in ts.get("points", []):
        v = int(p["value"].get("int64Value", 0))
        byhour[p["interval"]["endTime"][11:13]] += v
        total += v
if not total:
    print("no data", json.dumps(d)[:300])
    sys.exit(0)
top = max(byhour.values())
for h in sorted(byhour):
    print("%s:00  %10d  %s" % (h, byhour[h], "#" * max(1, round(60 * byhour[h] / top))))
print("total", total)
PY

# Which services take the requests? Cloud Run request counts per service and per hour of day (UTC), same window: compare with the reads above.
step "Cloud Run requests per service (last ${DAYS} days), busiest hours"
G=$(python3 -c 'import urllib.parse;print(urllib.parse.quote("metric.type=\"run.googleapis.com/request_count\""))')
api GET "https://monitoring.googleapis.com/v3/projects/$P/timeSeries?filter=$G&interval.startTime=$START&interval.endTime=$END&aggregation.alignmentPeriod=3600s&aggregation.perSeriesAligner=ALIGN_SUM&aggregation.crossSeriesReducer=REDUCE_SUM&aggregation.groupByFields=resource.label.service_name" > "$TMP/requests.json"
python3 - "$TMP/requests.json" <<'PY'
import json, sys, collections
d = json.load(open(sys.argv[1]))
rows = []
for ts in d.get("timeSeries", []):
    name = ts["resource"]["labels"].get("service_name", "?")
    byhour = collections.Counter()
    for p in ts.get("points", []):
        byhour[p["interval"]["endTime"][11:13]] += int(p["value"].get("int64Value", 0))
    rows.append((sum(byhour.values()), name, byhour))
for total, name, byhour in sorted(rows, reverse=True)[:12]:
    top = ", ".join("%s:00=%d" % (h, n) for h, n in byhour.most_common(3))
    print("%-34s %8d requests   busiest: %s" % (name, total, top))
PY
