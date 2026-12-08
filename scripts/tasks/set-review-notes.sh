#!/usr/bin/env bash
# Writes the App Review notes (docs/APP_STORE.md) onto the current iOS App Store version. Never submits.
source "$(dirname "$0")/lib.sh"
python3 "$ROOT/scripts/tasks/set-review-notes.py"
