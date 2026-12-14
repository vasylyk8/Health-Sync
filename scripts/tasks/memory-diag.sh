#!/usr/bin/env bash
# Read-only: which services were killed for running out of memory (counts and memory limits only).
source "$(dirname "$0")/lib.sh"
DAYS="${DAYS:-7}"
step "out-of-memory crashes by service (last ${DAYS} days)"
gcloud logging read 'resource.type="cloud_run_revision" AND textPayload:"Memory limit of"' --freshness="${DAYS}d" --limit=2000 \
  --format='value(resource.labels.service_name,textPayload)' | sed -E 's/^([^[:space:]]+)[[:space:]].*(Memory limit of [0-9]+ MiB exceeded with [0-9]+ MiB used).*/\1 \2/' | sort | uniq -c | sort -rn | head -20 || true
