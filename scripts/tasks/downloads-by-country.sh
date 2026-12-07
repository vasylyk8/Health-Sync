#!/usr/bin/env bash
# Read-only: App Store downloads by country (last 14 days). Counts only.
source "$(dirname "$0")/lib.sh"
python3 "$ROOT/scripts/tasks/downloads-by-country.py"
