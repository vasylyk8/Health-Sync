#!/usr/bin/env bash
# Builds, signs and uploads the iOS app to TestFlight (macOS: GitHub's Macs or the KROK laptop, docs/MAC_RUNNER.md).
# The workflow's Linux job prepares the Firebase config (GOOGLE_SERVICE_INFO_GZ_B64), so the Mac needs no Google
# access; without it (GitHub's Macs keep Google access as a fallback, or a run by hand) it is downloaded here.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
step() { echo; echo "==> $*"; }
fail() { echo "::error::$*" >&2; exit 1; }
: "${GCP_PROJECT_ID:?}" "${BUNDLE_ID:?}" "${APPLE_TEAM_ID:?}" "${ASC_KEY_ID:?}" "${ASC_ISSUER_ID:?}" "${ASC_KEY_P8:?}"
cd "$ROOT/ios"
source "$ROOT/scripts/ci/select-xcode.sh"
command -v xcodegen >/dev/null || brew install xcodegen
command -v bundle >/dev/null || gem install bundler --no-document

step "Firebase config for the app"
if [[ -n "${GOOGLE_SERVICE_INFO_GZ_B64:-}" ]]; then
  python3 -c "import base64,gzip,os,sys; sys.stdout.buffer.write(gzip.decompress(base64.b64decode(os.environ['GOOGLE_SERVICE_INFO_GZ_B64'])))" \
    > HealthSync/GoogleService-Info.plist
else
  "$ROOT/scripts/tasks/firebase-ios-config.sh" > HealthSync/GoogleService-Info.plist
fi
grep -q "$BUNDLE_ID" HealthSync/GoogleService-Info.plist || fail "could not get GoogleService-Info.plist"

step "Build, cloud-sign, verify entitlements, upload"
export PUBLIC_BASE_URL="https://$GCP_PROJECT_ID.web.app"
# The laptop keeps its gems in ~/krok-ci between runs (BUNDLE_PATH); GitHub's Macs install them into the checkout.
bundle config set --local path "${BUNDLE_PATH:-vendor/bundle}"
bundle install --quiet
bundle exec fastlane beta
