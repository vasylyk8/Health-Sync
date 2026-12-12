#!/usr/bin/env bash
# Read-only diagnostics for the assistant sign-in (OAuth) service: recent request statuses and errors from the
# authorization function's log (path, method, status, latency; no query strings, tokens or user ids), 
# reads only; the repository is public, so it prints no user ids or full error payloads.
source "$(dirname "$0")/lib.sh"
HOURS="${HOURS:-36}"
step "authorization requests with status >= 400 or slow (last ${HOURS}h)"
gcloud logging read "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"authorization\" AND httpRequest.requestUrl:* AND (httpRequest.status>=400 OR httpRequest.latency>\"10s\")" \
  --freshness="${HOURS}h" --limit=80 --format=json | python3 -c '
import json, sys, urllib.parse
for e in json.load(sys.stdin):
    r = e.get("httpRequest", {})
    path = urllib.parse.urlsplit(r.get("requestUrl", "")).path
    if path.startswith("/oauth/request/"): path = "/oauth/request/<id>"
    print(e.get("timestamp"), r.get("requestMethod"), path, r.get("status"), r.get("latency"), (r.get("userAgent") or "")[:60])
' || true
step "authorization consent and authorize requests (all statuses, last ${HOURS}h)"
gcloud logging read "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"authorization\" AND (httpRequest.requestUrl:\"/oauth/consent\" OR httpRequest.requestUrl:\"/authorize\" OR httpRequest.requestUrl:\"/register\" OR httpRequest.requestUrl:\"/token\")" \
  --freshness="${HOURS}h" --limit=80 --format=json | python3 -c '
import json, sys, urllib.parse
for e in json.load(sys.stdin):
    r = e.get("httpRequest", {})
    print(e.get("timestamp"), r.get("requestMethod"), urllib.parse.urlsplit(r.get("requestUrl", "")).path, r.get("status"), r.get("latency"), (r.get("userAgent") or "")[:60])
' || true
step "authorization errors and warnings (last ${HOURS}h)"
gcloud logging read "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"authorization\" AND severity>=WARNING" \
  --freshness="${HOURS}h" --limit=60 --format='value(timestamp,severity,jsonPayload.message,jsonPayload.op,jsonPayload.status,jsonPayload.code,jsonPayload.note,textPayload)' | cut -c1-240 || true

step "memory-limit crashes by service (last 7 days)"
gcloud logging read 'resource.type="cloud_run_revision" AND textPayload:"Memory limit of"' --freshness=7d --limit=500 \
  --format='value(timestamp.date("%Y-%m-%d"),resource.labels.service_name)' | sort | uniq -c || true
