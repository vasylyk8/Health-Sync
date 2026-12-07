#!/usr/bin/env bash
# Creates the next iOS App Store version (MARKETING_VERSION in ios/project.yml) if it does not exist yet, and writes its
# en-US "What's New" and description. Never attaches a build, submits or releases (appstore-submit does that).
source "$(dirname "$0")/lib.sh"
python3 "$ROOT/scripts/tasks/prepare-app-store-version.py"
