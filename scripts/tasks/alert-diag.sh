#!/usr/bin/env bash
# Read-only: how often each alert email would have been sent over the last few days (10-minute windows over the threshold),
# plus the candidate sign-in and assistant-read failure counts. Prints counts only (the repository is public).
source "$(dirname "$0")/lib.sh"
DAYS="${DAYS:-7}"
windows() { # name filter threshold: count the 10-minute windows with more than `threshold` matching entries
  gcloud logging read "$2" --freshness="${DAYS}d" --limit=20000 --format='value(timestamp)' | python3 -c '
import sys, collections
name, threshold = sys.argv[1], int(sys.argv[2])
c = collections.Counter()
for t in sys.stdin:
    t = t.strip()
    if t: c[t[:15]] += 1   # YYYY-MM-DDTHH:M -> 10-minute bucket
over = sorted(k for k, v in c.items() if v > threshold)
days = sorted({k[:10] for k in over})
print(f"{name}: {sum(c.values())} entries, {len(over)} windows over {threshold}, on {len(days)} days {days[-5:]}")
' "$1" "$3" || echo "$1: query failed"
}
step "existing alerts (last ${DAYS} days)"
windows "Server errors (any ERROR log)" 'resource.type="cloud_run_revision" AND severity>=ERROR' 10
windows "Uploads being rejected" 'resource.type="cloud_run_revision" AND jsonPayload.message="batch rejected"' 20
windows "Analytics numbers need attention" 'resource.type="cloud_run_revision" AND jsonPayload.message="analytics problem"' 0
windows "Final Surge sync needs attention" 'resource.type="cloud_run_revision" AND jsonPayload.message="finalsurge problem"' 2
windows "Strava push needs attention" 'resource.type="cloud_run_revision" AND jsonPayload.message="strava problem"' 2
windows "KROK spending needs attention" 'jsonPayload.message="cost problem"' 0
windows "A server ran out of memory" 'resource.type="cloud_run_revision" AND textPayload:"Memory limit of"' 0
step "which services the ERROR logs come from (last ${DAYS} days)"
gcloud logging read 'resource.type="cloud_run_revision" AND severity>=ERROR' --freshness="${DAYS}d" --limit=20000 \
  --format='value(resource.labels.service_name)' | sort | uniq -c | sort -rn | head -15 || true
step "candidates: server failures (HTTP 5xx) by service (last ${DAYS} days)"
gcloud logging read 'resource.type="cloud_run_revision" AND httpRequest.status>=500' --freshness="${DAYS}d" --limit=20000 \
  --format='value(resource.labels.service_name,httpRequest.status)' | sort | uniq -c | sort -rn | head -15 || true
windows "People can't sign in (authorization 5xx)" 'resource.type="cloud_run_revision" AND resource.labels.service_name="authorization" AND httpRequest.status>=500' 1
windows "Assistants can't read KROK data (mcp 5xx)" 'resource.type="cloud_run_revision" AND resource.labels.service_name="mcp" AND httpRequest.status>=500' 2
