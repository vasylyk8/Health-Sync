#!/usr/bin/env bash
# Withdraws an App Store version still waiting for review and renames it to MARKETING_VERSION, so a newer build can be
# submitted in its place. Never attaches a build, submits or releases.
source "$(dirname "$0")/lib.sh"
python3 "$ROOT/scripts/tasks/appstore-replace-pending.py"
