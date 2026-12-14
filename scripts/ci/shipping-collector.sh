#!/usr/bin/env bash
# The shipping-build check: the sync tests built as the phone ships them (Release, without the diagnostic DEBUG flag the
# daily-data check adds). Run from ios/ after xcodegen, with SIM_UDID set (pick-simulator.sh) and, on the laptop,
# DERIVED_DATA_PATH (laptop.sh prepare: the runner's own warm build folder; GitHub's Macs use Xcode's default).
# Used by ios-ci `release-collector` and, when it runs on a laptop runner for a pull request, daily-check `check`
# (scripts/ci/collector-gate.py), so both run exactly the same tests.
set -eo pipefail
xcodebuild test -project HealthSync.xcodeproj -scheme HealthSync ${DERIVED_DATA_PATH:+-derivedDataPath "$DERIVED_DATA_PATH"} \
  -destination "platform=iOS Simulator,id=$SIM_UDID" \
  -configuration Release ENABLE_TESTABILITY=YES \
  -only-testing:HealthSyncTests/DailyMetricReadsTests -only-testing:HealthSyncTests/PhoneSyncComparisonTests \
  -only-testing:HealthSyncTests/InitialSyncExperimentsTests -only-testing:HealthSyncTests/DiagnosticSuiteTests \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER= \
  2>&1 | tee release-collector.log | grep -E 'error:|Test Case|Executed|TEST'
