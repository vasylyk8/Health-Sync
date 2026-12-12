#!/usr/bin/env bash
# Read-only: recent OAuth discovery/registration/token traffic and rejections on the authorization service.
# Prints method, path (query stripped), status and user agent only: never tokens, codes or request bodies.
source "$(dirname "$0")/lib.sh"
HOURS="${OAUTH_DIAG_HOURS:-2}"
step "oauth rejections (last ${HOURS}h)"
gcloud logging read "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"authorization\" AND jsonPayload.message=\"oauth request rejected\"" \
  --freshness="${HOURS}h" --limit=50 --format='value(timestamp,jsonPayload.op,jsonPayload.status,jsonPayload.code,jsonPayload.note)' || true
step "oauth requests (last ${HOURS}h)"
gcloud logging read "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"authorization\" AND httpRequest.requestUrl:*" \
  --freshness="${HOURS}h" --limit=300 --format=json |
  python3 -c '
import json, sys, urllib.parse
for e in reversed(json.load(sys.stdin)):
    r = e.get("httpRequest", {})
    path = urllib.parse.urlsplit(r.get("requestUrl", "")).path
    if not any(k in path for k in ("/.well-known", "/register", "/token", "/authorize", "/revoke", "/oauth/", "/connect", "/mcp")): continue
    print(e.get("timestamp", "")[:19], r.get("requestMethod", ""), path, r.get("status", ""), (r.get("userAgent") or "")[:80])
' || true
step "oauth registration rejections with reason (last ${HOURS}h)"
gcloud logging read "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"authorization\" AND jsonPayload.message=\"oauth registration rejected\"" \
  --freshness="${HOURS}h" --limit=20 --format='value(timestamp,jsonPayload.reason,jsonPayload.mode,jsonPayload.count,jsonPayload.note)' || true
step "authorization service warnings and errors (last ${HOURS}h)"
gcloud logging read "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"authorization\" AND severity>=WARNING AND jsonPayload.message:*" \
  --freshness="${HOURS}h" --limit=30 --format='value(timestamp,severity,jsonPayload.message,jsonPayload.op,jsonPayload.status,jsonPayload.reason,jsonPayload.code,jsonPayload.note)' || true
