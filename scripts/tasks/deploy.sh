#!/usr/bin/env bash
# Provision (idempotent) → deploy server → seed synthetic user → live smoke test → monitoring.
source "$(dirname "$0")/lib.sh"

"$ROOT/scripts/tasks/provision.sh"

step "Build and deploy"
cd "$ROOT/firebase/functions"
npm ci --no-audit --no-fund
# FINAL_SURGE_ENABLED: Final Surge is offered to everyone (owner, 9 Dec 2026). Set false to hide it again (connections keep
# syncing until users disconnect). FINAL_SURGE_TESTERS: accounts that see it while it is switched off. The review account always
# sees it (sample plan); the synthetic monitor never does (finalSurgeOfferedTo).
# INTERVALS_ENABLED: on for everyone (owner, 19 Dec 2026; Intervals.icu made the KROK app public on 13 Dec). Was off until Intervals.icu approved KROK's app and the
# owner says so; INTERVALS_TESTERS see it before. INTERVALS_CLIENT_ID is public; the client secret lives in Secret Manager.
# STRAVA_ENABLED: the Strava push (docs/STRAVA.md) is offered to everyone (owner decision, Dec 2026; Strava's athlete cap
# still limits connections); set false to hide it again. STRAVA_TESTERS see it while it is off.
# STRAVA_CLIENT_ID comes from the repository secret of the same name; the client secret goes to Secret Manager (provision.sh).
# CONNECTIONS_ENABLED: the Connections screen and new home (docs/integrations/connections-hub.md) are on for everyone (owner,
# 15 Dec 2026); set false to show the classic home again. CONNECTIONS_TESTERS see them while it is off. Screens only: no
# connection or sync depends on it.
# WATCH_WORKOUTS_ENABLED, EXPORT_ENABLED, WELLNESS_EXPORT_ENABLED: on for everyone (owner, 19 Dec 2026, Wave 1). GARMIN_EXPORT_ENABLED: on for everyone too (owner, 19 Dec 2026), although the units (calories kcal vs kJ, skin temperature, time in zone) are still unconfirmed against a real Garmin export.
# WATCH_WORKOUTS_ENABLED: the assistant's tools that put a planned workout on the Apple Watch
# (docs/integrations/plans/apple-watch-workouts.md) stay off for everyone until the owner turns them on together with the
# consent, terms and listing changes (LAUNCH_CHECKLIST.md). WATCH_WORKOUTS_TESTERS get the tools before (none by default).
# INSIGHTS_ENABLED: "Help us build a better KROK" is offered to everyone (owner, 8 Dec 2026, after the lawyer's approval and the
# App Store release with the screen). INSIGHTS_TESTERS: accounts that see it while it is switched off.
cat > .env.$P <<ENV
INCOMING_BUCKET=$INCOMING
DATA_BUCKET=$DATA
PUBLIC_BASE_URL=$BASE_URL
OAUTH_BASE_URL=https://$P.firebaseapp.com
RUNTIME_SA=${GCP_RUNTIME_SA:?GCP_RUNTIME_SA secret missing}
ENFORCE_APP_CHECK=${ENFORCE_APP_CHECK:-false}
INSIGHTS_ENABLED=${INSIGHTS_ENABLED:-true}
PUSH_ENABLED=${PUSH_ENABLED:-false}
INSIGHTS_TESTERS=${INSIGHTS_TESTERS:-be6b008f}
FINAL_SURGE_ENABLED=${FINAL_SURGE_ENABLED:-true}
FINAL_SURGE_TESTERS=${FINAL_SURGE_TESTERS:-be6b008f}
FINAL_SURGE_KMS_KEY=$(cat /tmp/finalsurge-key 2>/dev/null || true)
FINAL_SURGE_SA=$(cat /tmp/finalsurge-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
INTERVALS_ENABLED=${INTERVALS_ENABLED:-true}
INTERVALS_TESTERS=${INTERVALS_TESTERS:-be6b008f}
INTERVALS_KMS_KEY=$(cat /tmp/intervals-key 2>/dev/null || true)
INTERVALS_SA=$(cat /tmp/intervals-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
INTERVALS_CLIENT_ID=${INTERVALS_CLIENT_ID:-}
INTERVALS_REDIRECT_URI=https://$P.web.app/connect/intervals/callback
WELLNESS_EXPORT_ENABLED=${WELLNESS_EXPORT_ENABLED:-true}
WELLNESS_EXPORT_TESTERS=${WELLNESS_EXPORT_TESTERS:-be6b008f}
POLAR_ENABLED=${POLAR_ENABLED:-false}
POLAR_TESTERS=${POLAR_TESTERS:-be6b008f}
POLAR_KMS_KEY=$(cat /tmp/polar-key 2>/dev/null || true)
POLAR_SA=$(cat /tmp/polar-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
POLAR_CLIENT_ID=${POLAR_CLIENT_ID:-}
POLAR_V3_CLIENT_ID=${POLAR_V3_CLIENT_ID:-}
POLAR_REDIRECT_URI=https://$P.web.app/connect/polar/callback
CONCEPT2_ENABLED=${CONCEPT2_ENABLED:-false}
CONCEPT2_TESTERS=${CONCEPT2_TESTERS:-be6b008f}
CONCEPT2_KMS_KEY=$(cat /tmp/concept2-key 2>/dev/null || true)
CONCEPT2_SA=$(cat /tmp/concept2-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
CONCEPT2_CLIENT_ID=${CONCEPT2_CLIENT_ID:-}
CONCEPT2_REDIRECT_URI=https://$P.web.app/connect/concept2/callback
LYFTA_ENABLED=${LYFTA_ENABLED:-false}
LYFTA_TESTERS=${LYFTA_TESTERS:-be6b008f}
LYFTA_KMS_KEY=$(cat /tmp/lyfta-key 2>/dev/null || true)
LYFTA_SA=$(cat /tmp/lyfta-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
LYFTA_CLIENT_ID=${LYFTA_CLIENT_ID:-}
LYFTA_REDIRECT_URI=https://$P.web.app/connect/lyfta/callback
WITHINGS_ENABLED=${WITHINGS_ENABLED:-false}
WITHINGS_TESTERS=${WITHINGS_TESTERS:-be6b008f}
WITHINGS_KMS_KEY=$(cat /tmp/withings-key 2>/dev/null || true)
WITHINGS_SA=$(cat /tmp/withings-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
WITHINGS_CLIENT_ID=${WITHINGS_CLIENT_ID:-}
WITHINGS_REDIRECT_URI=https://$P.web.app/connect/withings/callback
GOOGLE_HEALTH_ENABLED=${GOOGLE_HEALTH_ENABLED:-false}
GOOGLE_HEALTH_TESTERS=${GOOGLE_HEALTH_TESTERS:-}
GOOGLE_HEALTH_KMS_KEY=$(cat /tmp/googlehealth-key 2>/dev/null || true)
GOOGLE_HEALTH_SA=$(cat /tmp/googlehealth-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
GOOGLE_HEALTH_CLIENT_ID=${GOOGLE_HEALTH_CLIENT_ID:-}
GOOGLE_HEALTH_REDIRECT_URI=https://$P.web.app/connect/googlehealth/callback
AIRTHINGS_ENABLED=${AIRTHINGS_ENABLED:-false}
AIRTHINGS_TESTERS=${AIRTHINGS_TESTERS:-}
AIRTHINGS_KMS_KEY=$(cat /tmp/airthings-key 2>/dev/null || true)
AIRTHINGS_SA=$(cat /tmp/airthings-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
WAHOO_ENABLED=${WAHOO_ENABLED:-false}
WAHOO_TESTERS=${WAHOO_TESTERS:-be6b008f}
WAHOO_KMS_KEY=$(cat /tmp/wahoo-key 2>/dev/null || true)
WAHOO_SA=$(cat /tmp/wahoo-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
WAHOO_CLIENT_ID=${WAHOO_CLIENT_ID:-}
WAHOO_REDIRECT_URI=https://$P.web.app/connect/wahoo/callback
SUUNTO_ENABLED=${SUUNTO_ENABLED:-false}
SUUNTO_TESTERS=${SUUNTO_TESTERS:-be6b008f}
SUUNTO_KMS_KEY=$(cat /tmp/suunto-key 2>/dev/null || true)
SUUNTO_SA=$(cat /tmp/suunto-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
SUUNTO_CLIENT_ID=${SUUNTO_CLIENT_ID:-}
SUUNTO_REDIRECT_URI=https://$P.web.app/connect/suunto/callback
XERT_ENABLED=${XERT_ENABLED:-false}
XERT_TESTERS=${XERT_TESTERS:-be6b008f}
XERT_KMS_KEY=$(cat /tmp/xert-key 2>/dev/null || true)
XERT_SA=$(cat /tmp/xert-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
XERT_CLIENT_ID=${XERT_CLIENT_ID:-}
XERT_REDIRECT_URI=https://$P.web.app/connect/xert/callback
RWGPS_ENABLED=${RWGPS_ENABLED:-false}
RWGPS_TESTERS=${RWGPS_TESTERS:-be6b008f}
RWGPS_KMS_KEY=$(cat /tmp/rwgps-key 2>/dev/null || true)
RWGPS_SA=$(cat /tmp/rwgps-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
RWGPS_CLIENT_ID=${RWGPS_CLIENT_ID:-}
RWGPS_REDIRECT_URI=https://$P.web.app/connect/rwgps/callback
NOLIO_ENABLED=${NOLIO_ENABLED:-false}
NOLIO_TESTERS=${NOLIO_TESTERS:-be6b008f}
NOLIO_KMS_KEY=$(cat /tmp/nolio-key 2>/dev/null || true)
NOLIO_SA=$(cat /tmp/nolio-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
NOLIO_CLIENT_ID=${NOLIO_CLIENT_ID:-}
NOLIO_REDIRECT_URI=https://$P.web.app/connect/nolio/callback
XHALE_ENABLED=${XHALE_ENABLED:-false}
XHALE_TESTERS=${XHALE_TESTERS:-be6b008f}
XHALE_KMS_KEY=$(cat /tmp/xhale-key 2>/dev/null || true)
XHALE_SA=$(cat /tmp/xhale-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
XHALE_CLIENT_ID=${XHALE_CLIENT_ID:-}
XHALE_REDIRECT_URI=https://$P.web.app/connect/xhale/callback
MMT_ENABLED=${MMT_ENABLED:-false}
MMT_TESTERS=${MMT_TESTERS:-be6b008f}
MMT_KMS_KEY=$(cat /tmp/mmt-key 2>/dev/null || true)
MMT_SA=$(cat /tmp/mmt-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
MMT_CLIENT_ID=${MMT_CLIENT_ID:-}
MMT_REDIRECT_URI=https://$P.web.app/connect/mapmytracks/callback
MMF_ENABLED=${MMF_ENABLED:-false}
MMF_TESTERS=${MMF_TESTERS:-be6b008f}
MMF_KMS_KEY=$(cat /tmp/mmf-key 2>/dev/null || true)
MMF_SA=$(cat /tmp/mmf-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
MMF_CLIENT_ID=${MMF_CLIENT_ID:-}
MMF_REDIRECT_URI=https://$P.web.app/connect/mapmyfitness/callback
CONNECTIONS_ENABLED=${CONNECTIONS_ENABLED:-true}
WATCH_WORKOUTS_ENABLED=${WATCH_WORKOUTS_ENABLED:-true}
WATCH_WORKOUTS_TESTERS=${WATCH_WORKOUTS_TESTERS:-be6b008f}
CONNECTIONS_TESTERS=${CONNECTIONS_TESTERS:-be6b008f}
EXPORT_ENABLED=${EXPORT_ENABLED:-true}
EXPORT_TESTERS=${EXPORT_TESTERS:-be6b008f}
GARMIN_EXPORT_ENABLED=${GARMIN_EXPORT_ENABLED:-true}
GARMIN_EXPORT_TESTERS=${GARMIN_EXPORT_TESTERS:-be6b008f}
ANTIGRAVITY_ENABLED=${ANTIGRAVITY_ENABLED:-false}
ANTIGRAVITY_TESTERS=${ANTIGRAVITY_TESTERS:-be6b008f}
MUSE_ENABLED=${MUSE_ENABLED:-false}
MUSE_TESTERS=${MUSE_TESTERS:-be6b008f}
PERPLEXITY_ENABLED=${PERPLEXITY_ENABLED:-false}
PERPLEXITY_TESTERS=${PERPLEXITY_TESTERS:-be6b008f}
GROK_ENABLED=${GROK_ENABLED:-false}
GROK_TESTERS=${GROK_TESTERS:-be6b008f}
MANUS_ENABLED=${MANUS_ENABLED:-false}
MANUS_TESTERS=${MANUS_TESTERS:-be6b008f}
NOTION_ENABLED=${NOTION_ENABLED:-false}
NOTION_TESTERS=${NOTION_TESTERS:-be6b008f}
DEV_AGENTS_ENABLED=${DEV_AGENTS_ENABLED:-false}
DEV_AGENTS_TESTERS=${DEV_AGENTS_TESTERS:-be6b008f}
STRAVA_ENABLED=${STRAVA_ENABLED:-true}
STRAVA_TESTERS=${STRAVA_TESTERS:-be6b008f}
STRAVA_CLIENT_ID=${STRAVA_CLIENT_ID:-}
STRAVA_KMS_KEY=$(cat /tmp/strava-key 2>/dev/null || true)
STRAVA_SA=$(cat /tmp/strava-sa 2>/dev/null || echo "$GCP_RUNTIME_SA")
STRAVA_API_BASE_URL=${STRAVA_API_BASE_URL:-https://www.strava.com/api/v3}
STRAVA_ATHLETE_CAP=${STRAVA_ATHLETE_CAP:-10}
STRAVA_WEBHOOK_TOKEN=$(if [[ -n "${STRAVA_CLIENT_SECRET:-}" ]]; then printf 'krok-strava-webhook:%s' "$STRAVA_CLIENT_SECRET" | sha256sum | cut -c1-32; fi)
ENV
cd "$ROOT/firebase"
firebase_cli target:apply storage incoming "$INCOMING" >/dev/null
firebase_cli deploy --only firestore,storage --force
# The first 2nd-gen functions deploy in a project often races Google's own setup (permissions
# propagating, source bucket creation). Firebase recommends retrying after a few minutes.
# A missing or invalid parameter fails the same way every time, so it stops at once instead of retrying.
for attempt in 1 2 3 4; do
  if firebase_cli deploy --only functions --force 2>&1 | tee /tmp/functions-deploy.log; then break; fi
  if grep -qE "have no value for the following environment variables|Failed to validate|Invalid value for" /tmp/functions-deploy.log; then
    fail "functions deploy rejected the configuration (not retried); see the error above"
  fi
  [[ $attempt == 4 ]] && fail "functions deploy failed 4 times"
  echo "Functions deploy attempt $attempt failed; retrying in 2 minutes..."; sleep 120
done
# Hosting rewrites point at the functions, so hosting goes last.
firebase_cli deploy --only hosting --force

step "Synthetic monitoring user"
if ! gcloud secrets describe synthetic-mcp-token >/dev/null 2>&1; then
  python3 -c "import secrets; print(secrets.token_urlsafe(32)[:43], end='')" | gcloud secrets create synthetic-mcp-token --data-file=- --replication-policy=user-managed --locations="$REGION" >/dev/null
fi
SYNTHETIC_TOKEN=$(gcloud secrets versions access latest --secret=synthetic-mcp-token)
export SYNTHETIC_TOKEN GCP_PROJECT_ID
# ESM resolves packages next to the script, so run a copy inside functions/ (where firebase-admin is installed).
SEED_DIR="$ROOT/firebase/functions/.seed"
mkdir -p "$SEED_DIR" && cp "$ROOT"/scripts/synthetic/*.mjs "$SEED_DIR"/
node "$SEED_DIR/seed.mjs"; rm -rf "$SEED_DIR"

step "Private KROK Analytics connector"
if ! gcloud secrets describe krok-analytics-mcp-token >/dev/null 2>&1; then
  python3 -c "import secrets; print(secrets.token_urlsafe(32)[:43], end='')" | gcloud secrets create krok-analytics-mcp-token --data-file=- --replication-policy=user-managed --locations="$REGION" >/dev/null
fi
ANALYTICS_TOKEN=$(gcloud secrets versions access latest --secret=krok-analytics-mcp-token)
export ANALYTICS_TOKEN GCP_PROJECT_ID
cd "$ROOT/firebase/functions"
node scripts/provision-analytics-token.mjs
npm run build >/dev/null
node scripts/bootstrap-analytics.mjs
unset ANALYTICS_TOKEN

step "Spending tracker (first cost numbers; never blocks a deploy)"
GOOGLE_OAUTH_ACCESS_TOKEN=$(TOKEN) node scripts/cost-check.mjs || echo "::warning::cost check failed; the rollupCosts job retries every 6 hours"

step "Live smoke test"
"$ROOT/scripts/tasks/smoke.sh"

step "Strava removal notices (webhook subscription; never blocks a deploy)"
STRAVA_WEBHOOK_URL="https://$P.firebaseapp.com/strava/webhook" STRAVA_API_BASE_URL="${STRAVA_API_BASE_URL:-}" \
  node "$ROOT/scripts/tasks/strava-webhook.mjs" || echo "::warning::Strava webhook subscription not confirmed; removals on Strava are noticed at the next upload instead"

step "Monitoring"
"$ROOT/scripts/tasks/monitoring.sh"
echo; echo "Deployed: $BASE_URL"
