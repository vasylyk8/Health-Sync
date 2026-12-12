#!/usr/bin/env bash
# Sends one test "A KROK check failed" alert email (docs/ALERTS.md), to prove the email path works end to end.
# Writes the same log line check-alerts.yml writes, with the check named as a test. Changes nothing else.
source "$(dirname "$0")/lib.sh"
payload='{"message":"krok check failed","check":"TEST - ignore this email (alert test)","run":"https://github.com/vasylyk8/Health-Sync/actions/workflows/check-alerts.yml"}'
gcloud logging write krok-checks "$payload" --payload-type=json --severity=ERROR
echo "Test line written: the 'A KROK check failed' email should arrive within about 5 minutes."
