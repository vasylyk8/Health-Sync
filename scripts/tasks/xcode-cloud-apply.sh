#!/usr/bin/env bash
# Adds a test action (HealthSyncCloudTests scheme) and pull-request builds to the Xcode Cloud "Default" workflow.
set -euo pipefail
cd "$(dirname "$0")/../.."
node scripts/xcode-cloud.mjs apply
