#!/usr/bin/env bash
# Read-only: shows the tester-list settings the deployed getStatus function is running with (non-secret config).
source "$(dirname "$0")/lib.sh"
step "getStatus tester settings"
gcloud run services describe getstatus --region="$REGION" --format=json 2>/dev/null |
  python3 -c '
import json, sys
d = json.load(sys.stdin)
env = d["spec"]["template"]["spec"]["containers"][0].get("env", [])
for e in env:
    if e["name"].startswith(("GARMIN_EXPORT", "WATCH_WORKOUTS", "EXPORT_", "WELLNESS_EXPORT", "CONCEPT2_")) and "SECRET" not in e["name"]:
        print(e["name"], "=", e.get("value", "<not plain>"))
print("revision:", d["status"].get("latestReadyRevisionName"))
' || echo "could not read service (name or permission)"
