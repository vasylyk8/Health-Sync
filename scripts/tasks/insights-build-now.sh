#!/usr/bin/env bash
# Runs the daily "build insights profiles" job now (the same scheduled job, early). Only affects people who said yes.
source "$(dirname "$0")/lib.sh"
JOB=$(gcloud scheduler jobs list --location="$REGION" --format='value(name)' | grep -i buildinsightsprofiles | head -1)
[[ -n "$JOB" ]] || fail "scheduler job for buildInsightsProfiles not found"
gcloud scheduler jobs run "$JOB" --location="$REGION"
echo "triggered ${JOB##*/}; waiting for it to finish"
sleep 90
gcloud logging read 'resource.type="cloud_run_revision" AND jsonPayload.message="insights profiles built"' --freshness=10m --limit=3 --format='value(timestamp,jsonPayload.count,jsonPayload.op)'
