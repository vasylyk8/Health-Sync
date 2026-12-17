#!/usr/bin/env bash
# Uptime checks + alert policies (idempotent). Alerts go to ALERT_EMAIL.
source "$(dirname "$0")/lib.sh"
CHANNEL=$(cat /tmp/alert-channel 2>/dev/null || gcloud beta monitoring channels list --filter="labels.email_address=\"${ALERT_EMAIL:?}\"" --format='value(name)' | head -1)

exists_uptime() { gcloud monitoring uptime list-configs --format='value(name,displayName)' | awk -v n="$1" '$2 == n { print $1; exit }'; }
if [[ -z "$(exists_uptime hs-healthz)" ]]; then
  gcloud monitoring uptime create hs-healthz --resource-type=uptime-url --resource-labels=host="$P.web.app",project_id="$P" \
    --path=/health --protocol=https --period=5 --timeout=20 --matcher-content='"ok":true' >/dev/null
fi
# The check used tools that no longer exist (workouts-only): remove it and the alert that points at it,
# so both are recreated below against the new check.
OLD_CHECK=$(exists_uptime hs-mcp-synthetic)
if [[ -n "$OLD_CHECK" ]]; then
  OLD_POLICY=$(gcloud alpha monitoring policies list --filter='displayName="AI connector is failing"' --format='value(name)' 2>/dev/null | head -1 || true)
  [[ -n "$OLD_POLICY" ]] && { gcloud alpha monitoring policies delete "$OLD_POLICY" --quiet || true; }
  gcloud monitoring uptime delete "$OLD_CHECK" --quiet || true
fi
# The deep connector check (a real tool call) now runs hourly from GitHub (.github/workflows/connector-check.yml).
# As a Google uptime check it ran every 5 minutes from about 6 regions (~53,000 real calls a month) and drove most of
# the October 2026 database, storage and server cost. Remove the check and its alert; the workflow replaces both.
MCP_CHECK=$(exists_uptime hs-mcp-workouts)
if [[ -n "$MCP_CHECK" ]]; then
  MCP_POLICY=$(gcloud alpha monitoring policies list --filter='displayName="AI connector is failing"' --format='value(name)' 2>/dev/null | head -1 || true)
  [[ -n "$MCP_POLICY" ]] && { gcloud alpha monitoring policies delete "$MCP_POLICY" --quiet || true; }
  gcloud monitoring uptime delete "$MCP_CHECK" --quiet || true
fi

# Log-based metric: server errors (never contains health data; see src/log.ts).
gcloud logging metrics describe hs_errors >/dev/null 2>&1 || gcloud logging metrics create hs_errors \
  --description="Health Sync server errors" --log-filter='resource.type="cloud_run_revision" AND severity>=ERROR'
gcloud logging metrics describe hs_batch_rejected >/dev/null 2>&1 || gcloud logging metrics create hs_batch_rejected \
  --description="Rejected upload batches" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="batch rejected"'
# The analytics job reports lost records, missing uploads, accounts past the deletion date, impossible numbers or its own failure.
gcloud logging metrics describe hs_analytics_problem >/dev/null 2>&1 || gcloud logging metrics create hs_analytics_problem \
  --description="Analytics found lost data, a broken promise or could not run" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="analytics problem"'

policy() { # name json
  if ! gcloud alpha monitoring policies list --format='value(displayName)' | grep -qFx "$1"; then
    echo "$2" > /tmp/policy.json
    # New log-based metrics take up to 10 minutes to become usable in alert policies.
    for attempt in $(seq 1 12); do
      if gcloud alpha monitoring policies create --policy-from-file=/tmp/policy.json >/dev/null 2>/tmp/policy.err; then
        echo "created alert: $1"; return 0
      fi
      grep -q "Cannot find metric" /tmp/policy.err || { cat /tmp/policy.err; return 1; }
      echo "  waiting for the metric behind \"$1\" (attempt $attempt)"; sleep 60
    done
    cat /tmp/policy.err; return 1
  fi
}
uptime_policy() { # display check
  policy "$1" "{\"displayName\":\"$1\",\"combiner\":\"OR\",\"notificationChannels\":[\"$CHANNEL\"],
    \"conditions\":[{\"displayName\":\"$1\",\"conditionThreshold\":{
      \"filter\":\"metric.type=\\\"monitoring.googleapis.com/uptime_check/check_passed\\\" AND resource.type=\\\"uptime_url\\\" AND metric.label.check_id=\\\"$2\\\"\",
      \"comparison\":\"COMPARISON_GT\",\"thresholdValue\":1,\"duration\":\"600s\",
      \"aggregations\":[{\"alignmentPeriod\":\"300s\",\"perSeriesAligner\":\"ALIGN_NEXT_OLDER\",\"crossSeriesReducer\":\"REDUCE_COUNT_FALSE\",\"groupByFields\":[\"resource.label.project_id\"]}]}}]}"
}
uptime_policy "Health Sync is down" "$(exists_uptime hs-healthz | sed 's#.*/##')"
log_policy() { # display metric threshold
  policy "$1" "{\"displayName\":\"$1\",\"combiner\":\"OR\",\"notificationChannels\":[\"$CHANNEL\"],
    \"conditions\":[{\"displayName\":\"$1\",\"conditionThreshold\":{
      \"filter\":\"metric.type=\\\"logging.googleapis.com/user/$2\\\" AND resource.type=\\\"cloud_run_revision\\\"\",
      \"comparison\":\"COMPARISON_GT\",\"thresholdValue\":$3,\"duration\":\"0s\",
      \"aggregations\":[{\"alignmentPeriod\":\"600s\",\"perSeriesAligner\":\"ALIGN_SUM\",\"crossSeriesReducer\":\"REDUCE_SUM\"}]}}]}"
}
# "Server errors" (any ERROR log, more than 10 in 10 minutes) was replaced by the specific alerts below: it said nothing
# about what broke, and the sign-in outage of 2026-12-12 stayed under it. Remove it where it still exists.
OLD_ERRORS_POLICY=$(gcloud alpha monitoring policies list --filter='displayName="Server errors"' --format='value(name)' 2>/dev/null | head -1 || true)
[[ -n "$OLD_ERRORS_POLICY" ]] && { gcloud alpha monitoring policies delete "$OLD_ERRORS_POLICY" --quiet || true; }
# People can't connect an assistant: the sign-in service (authorization) answered with a server failure.
gcloud logging metrics describe hs_signin_failing >/dev/null 2>&1 || gcloud logging metrics create hs_signin_failing \
  --description="Sign-in service failures (HTTP 5xx)" --log-filter='resource.type="cloud_run_revision" AND resource.labels.service_name="authorization" AND httpRequest.status>=500'
log_policy "People can't sign in to connect an assistant" hs_signin_failing 1
# Assistants can't read data: the AI connector (mcp) answered with server failures.
gcloud logging metrics describe hs_mcp_failing >/dev/null 2>&1 || gcloud logging metrics create hs_mcp_failing \
  --description="AI connector failures (HTTP 5xx)" --log-filter='resource.type="cloud_run_revision" AND resource.labels.service_name="mcp" AND httpRequest.status>=500'
log_policy "Assistants can't read KROK data" hs_mcp_failing 2
log_policy "Uploads being rejected" hs_batch_rejected 20
log_policy "Analytics numbers need attention" hs_analytics_problem 0
# Any server killed for running out of memory. One is enough to alert: on 2026-12-12 the sign-in service crashed on every
# "Allow access" for 10 minutes and stayed under the "Server errors" threshold.
gcloud logging metrics describe hs_memory_crash >/dev/null 2>&1 || gcloud logging metrics create hs_memory_crash \
  --description="A server ran out of memory and was restarted" --log-filter='resource.type="cloud_run_revision" AND textPayload:"Memory limit of"'
log_policy "A server ran out of memory" hs_memory_crash 0
# Final Surge (unofficial API): "changed" means its answers no longer look as expected, "crypto" means the login key or
# sync identity is broken. A few in 10 minutes means it is not one user's problem (docs/FINAL_SURGE.md).
gcloud logging metrics describe hs_finalsurge_problem >/dev/null 2>&1 || gcloud logging metrics create hs_finalsurge_problem \
  --description="Final Surge sync: API changed, key or identity broken, or queueing failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="finalsurge problem"'
log_policy "Final Surge sync needs attention" hs_finalsurge_problem 2
# Intervals.icu (official API, docs/INTERVALS.md): "changed" (answers no longer as expected), "crypto" (token key or sync
# identity broken), a failed queueing, a missing client secret or a revoke given up on; sending: a file KROK's copy
# disagrees with, a send without an answer, or the app's daily allowance running low.
gcloud logging metrics describe hs_intervals_problem >/dev/null 2>&1 || gcloud logging metrics create hs_intervals_problem \
  --description="Intervals.icu sync: API changed, key or identity broken, or queueing failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="intervals problem"'
log_policy "Intervals.icu sync needs attention" hs_intervals_problem 2
# Polar AccessLink (v4 + v3, docs/integrations/plans/polar.md): API changed, KMS key/identity broken, secret missing, queueing or revoke failed.
gcloud logging metrics describe hs_polar_problem >/dev/null 2>&1 || gcloud logging metrics create hs_polar_problem \
  --description="Polar sync: API changed, key or identity broken, or queueing failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="polar problem"'
log_policy "Polar sync needs attention" hs_polar_problem 2
# Concept2 Logbook (official API, docs/integrations/plans/concept2.md): "changed", "crypto", missing secret, or enqueue failed.
gcloud logging metrics describe hs_concept2_problem >/dev/null 2>&1 || gcloud logging metrics create hs_concept2_problem \
  --description="Concept2 sync: API changed, key or identity broken, or queueing failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="concept2 problem"'
log_policy "Concept2 sync needs attention" hs_concept2_problem 2
# Lyfta (official API, docs/integrations/plans/lyfta.md): API changed, crypto/SA broken, repeated sync failure, or queueing failed.
gcloud logging metrics describe hs_lyfta_problem >/dev/null 2>&1 || gcloud logging metrics create hs_lyfta_problem \
  --description="Lyfta sync: API changed, key or identity broken, or queueing failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="lyfta problem"'
log_policy "Lyfta sync needs attention" hs_lyfta_problem 2
# Google Health (docs/integrations/plans/google-health.md): API changed, crypto/SA broken, repeated sync failure, or queueing failed.
gcloud logging metrics describe hs_googlehealth_problem >/dev/null 2>&1 || gcloud logging metrics create hs_googlehealth_problem \
  --description="Google Health sync: API changed, key or identity broken, or queueing failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="googlehealth problem"'
log_policy "Google Health sync needs attention" hs_googlehealth_problem 2
# Airthings (docs/integrations/plans/airthings.md): API changed, crypto/SA broken, repeated sync failure, or queueing failed.
gcloud logging metrics describe hs_airthings_problem >/dev/null 2>&1 || gcloud logging metrics create hs_airthings_problem \
  --description="Airthings sync: API changed, key or identity broken, or queueing failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="airthings problem"'
log_policy "Airthings sync needs attention" hs_airthings_problem 2
# Withings (official API, docs/integrations/plans/withings.md): "changed", "crypto", missing secret, enqueue or revoke failed.
gcloud logging metrics describe hs_withings_problem >/dev/null 2>&1 || gcloud logging metrics create hs_withings_problem \
  --description="Withings sync: API changed, key or identity broken, or queueing/revoke failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="withings problem"'
log_policy "Withings sync needs attention" hs_withings_problem 2
# Wahoo (official API, docs/integrations/plans/wahoo.md): "changed", "crypto", missing secret, enqueue or revoke failed.
gcloud logging metrics describe hs_wahoo_problem >/dev/null 2>&1 || gcloud logging metrics create hs_wahoo_problem \
  --description="Wahoo sync: API changed, key or identity broken, or queueing/revoke failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="wahoo problem"'
log_policy "Wahoo sync needs attention" hs_wahoo_problem 2
# Suunto (official Cloud API, docs/integrations/plans/suunto.md): "changed", "unavailable", missing secret, crypto, enqueue or revoke failed.
gcloud logging metrics describe hs_suunto_problem >/dev/null 2>&1 || gcloud logging metrics create hs_suunto_problem \
  --description="Suunto sync: API changed, APIM/KMS key or identity broken, secret missing, or queueing/revoke failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="suunto problem"'
log_policy "Suunto sync needs attention" hs_suunto_problem 2
# Garmin export-ZIP importer (docs/integrations/plans/garmin-export-zip.md): unexpected server ingest failure.
gcloud logging metrics describe hs_garmin_problem >/dev/null 2>&1 || gcloud logging metrics create hs_garmin_problem \
  --description="Garmin export import: unexpected server failure or storage purge error" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="garmin problem"'
log_policy "Garmin export import needs attention" hs_garmin_problem 2
# Xert push (official API, docs/integrations/plans/xert.md): delivery unknown, crypto/changed, or revoke enqueue failed.
gcloud logging metrics describe hs_xert_problem >/dev/null 2>&1 || gcloud logging metrics create hs_xert_problem \
  --description="Xert push: API changed, key or identity broken, delivery unknown, or revoke failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="xert problem"'
log_policy "Xert push needs attention" hs_xert_problem 2
# Ride with GPS push (official API v1, docs/integrations/plans/ride-with-gps.md): delivery unknown, crypto/changed, or revoke enqueue failed.
gcloud logging metrics describe hs_rwgps_problem >/dev/null 2>&1 || gcloud logging metrics create hs_rwgps_problem \
  --description="Ride with GPS push: API changed, key or identity broken, delivery unknown, or revoke failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="rwgps problem"'
log_policy "Ride with GPS push needs attention" hs_rwgps_problem 2
# Nolio push (official API v2, docs/integrations/plans/nolio.md): delivery unknown, crypto/changed, or revoke enqueue failed.
gcloud logging metrics describe hs_nolio_problem >/dev/null 2>&1 || gcloud logging metrics create hs_nolio_problem \
  --description="Nolio push: API changed, key or identity broken, delivery unknown, or revoke failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="nolio problem"'
log_policy "Nolio push needs attention" hs_nolio_problem 2
# Train xHale push (official API, docs/integrations/plans/xhale.md): delivery unknown, crypto/changed, or revoke enqueue failed.
gcloud logging metrics describe hs_xhale_problem >/dev/null 2>&1 || gcloud logging metrics create hs_xhale_problem \
  --description="Train xHale push: API changed, key or identity broken, delivery unknown, or revoke failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="xhale problem"'
log_policy "Train xHale push needs attention" hs_xhale_problem 2
# Map My Tracks push (official API v3, docs/integrations/plans/map-my-tracks.md): delivery unknown, crypto/changed, or revoke enqueue failed.
gcloud logging metrics describe hs_mmt_problem >/dev/null 2>&1 || gcloud logging metrics create hs_mmt_problem \
  --description="Map My Tracks push: API changed, key or identity broken, delivery unknown, or revoke failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="mmt problem"'
log_policy "Map My Tracks push needs attention" hs_mmt_problem 2
# MapMyFitness push (official API v7.1, docs/integrations/plans/mapmyfitness.md): delivery unknown, crypto/changed, or revoke enqueue failed.
gcloud logging metrics describe hs_mmf_problem >/dev/null 2>&1 || gcloud logging metrics create hs_mmf_problem \
  --description="MapMyFitness push: API changed, key or identity broken, delivery unknown, or revoke failed" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="mmf problem"'
log_policy "MapMyFitness push needs attention" hs_mmf_problem 2
# Strava push: tokens unreadable, revokes not queued, lost upload answers, rate limits near the cap (docs/STRAVA.md).
gcloud logging metrics describe hs_strava_problem >/dev/null 2>&1 || gcloud logging metrics create hs_strava_problem \
  --description="Strava push: delivery unknown, revoke or queueing failed, rate limit above 70%" --log-filter='resource.type="cloud_run_revision" AND jsonPayload.message="strava problem"'
log_policy "Strava push needs attention" hs_strava_problem 2
# The cost job (rollupCosts) reports each budget threshold, an over-budget forecast, a spike, a silent billing export or
# missing AI-spend metering once. No resource type in the metric filter, so the cost-check task's test line
# (written from GitHub as a "global" log entry) proves the email path end to end.
gcloud logging metrics describe hs_cost_problem >/dev/null 2>&1 || gcloud logging metrics create hs_cost_problem \
  --description="Spending tracker: budget threshold, forecast over budget, spike, or the cost data stopped" --log-filter='jsonPayload.message="cost problem"'
policy "KROK spending needs attention" "{\"displayName\":\"KROK spending needs attention\",\"combiner\":\"OR\",\"notificationChannels\":[\"$CHANNEL\"],
  \"documentation\":{\"mimeType\":\"text/markdown\",\"content\":\"KROK's spending tracker found something: a budget threshold (50%, 80%, 100% of 100 USD this month), a month-end forecast over budget, a day that cost more than twice the usual, or the cost data stopped arriving. Ask Claude with the KROK Analytics connector: *What did KROK spend this month, are we on track, and what changed?*\"},
  \"conditions\":[{\"displayName\":\"KROK spending needs attention\",\"conditionThreshold\":{
    \"filter\":\"metric.type=\\\"logging.googleapis.com/user/hs_cost_problem\\\" AND resource.type=one_of(\\\"cloud_run_revision\\\",\\\"global\\\")\",
    \"comparison\":\"COMPARISON_GT\",\"thresholdValue\":0,\"duration\":\"0s\",
    \"aggregations\":[{\"alignmentPeriod\":\"600s\",\"perSeriesAligner\":\"ALIGN_SUM\",\"crossSeriesReducer\":\"REDUCE_SUM\"}]}}]}"
# A GitHub check that matters failed (check-alerts.yml writes one line per failure): a server deploy, the post-deploy
# sign-in check, or a scheduled check. The email names the check and links the run.
if ! gcloud alpha monitoring policies list --format='value(displayName)' | grep -qFx "A KROK check failed"; then
  cat > /tmp/policy.json <<JSON
{"displayName":"A KROK check failed","combiner":"OR","notificationChannels":["$CHANNEL"],
 "documentation":{"mimeType":"text/markdown","content":"Check: \${log.extracted_label.check}\n\nRun: \${log.extracted_label.run}\n\nWhat each check means: docs/ALERTS.md. Ask an agent to look at the run."},
 "conditions":[{"displayName":"A KROK check failed","conditionMatchedLog":{"filter":"jsonPayload.message=\"krok check failed\"",
   "labelExtractors":{"check":"EXTRACT(jsonPayload.check)","run":"EXTRACT(jsonPayload.run)"}}}],
 "alertStrategy":{"notificationRateLimit":{"period":"300s"},"autoClose":"1800s"}}
JSON
  gcloud alpha monitoring policies create --policy-from-file=/tmp/policy.json >/dev/null && echo "created alert: A KROK check failed" \
    || echo "::warning::could not create the 'A KROK check failed' alert"
fi
echo "Monitoring configured (alerts → ${ALERT_EMAIL})"
