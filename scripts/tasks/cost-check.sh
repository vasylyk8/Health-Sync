#!/usr/bin/env bash
# Spending tracker: refreshes the cost numbers from the Cloud Billing export and the evals' AI spend, then prints
# whether the export is connected, how much of the budget is used (a percentage) and any problems. No amounts are
# printed (public logs); ask the KROK Analytics connector for them. Changes no user data: it writes only the derived
# costRollups/costState/costAlerts documents, exactly like the rollupCosts job.
# TEST_ALERT=1 also writes one "cost problem" test line, which should email "KROK spending needs attention" within ~10 minutes.
source "$(dirname "$0")/lib.sh"
cd "$ROOT/firebase/functions"
npm ci --silent --no-audit --no-fund
npm run build >/dev/null
GOOGLE_OAUTH_ACCESS_TOKEN=$(TOKEN)
echo "::add-mask::$GOOGLE_OAUTH_ACCESS_TOKEN"
export GOOGLE_OAUTH_ACCESS_TOKEN GCP_PROJECT_ID
node scripts/cost-check.mjs
if [[ "${TEST_ALERT:-}" == 1 ]]; then
  gcloud logging write krok-cost-check '{"message":"cost problem","check":"test_alert","job":"cost-check"}' --payload-type=json --severity=WARNING
  echo "test alert written: expect the email \"KROK spending needs attention\" within about 10 minutes"
fi
