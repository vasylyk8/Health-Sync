#!/usr/bin/env bash
# Xcode Cloud workflow: read-only; prints the product and its workflows. xcode-cloud-apply changes them.
set -euo pipefail
cd "$(dirname "$0")/../.."
node scripts/xcode-cloud.mjs show
