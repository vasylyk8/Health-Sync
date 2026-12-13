#!/usr/bin/env bash
# Agent build on the owner's MacBook (AGENTS.md, docs/OWNER_MAC_BUILDS.md): builds the app from a pushed branch and runs
# the chosen tests on a simulator, in the agent-only copy of the repository (~/KROK-agent-builds). Never signs, uploads,
# deploys or uses Apple keys. Not a replacement for CI.
#   scripts/mac-build.sh <branch> [-only-testing:HealthSyncTests/SomeTests ...]
# With no -only-testing argument it only builds (app and tests). Output: errors and test results; full log in
# ~/Library/Developer/KROK-agent/last.log.
set -euo pipefail

main() {
  local root branch work log sim lock
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  # Only the copy made for agents: never the owner's own working copy, which may hold their unsaved work.
  [[ -f "$root/.krok-agent-builds" ]] || { echo "Not the agent-only copy (no .krok-agent-builds file): not touching it."; return 2; }
  branch=${1:?usage: mac-build.sh <branch> [-only-testing:...]}; shift
  work="$HOME/Library/Developer/KROK-agent"; mkdir -p "$work"
  lock="$work/lock"
  if ! mkdir "$lock" 2>/dev/null; then
    if kill -0 "$(cat "$lock/pid" 2>/dev/null)" 2>/dev/null; then echo "Another agent is building here: try again in a few minutes."; return 4; fi
    rm -rf "$lock"; mkdir "$lock"
  fi
  echo $$ > "$lock/pid"
  # shellcheck disable=SC2064  # the path is fixed now: the variable is gone when the trap runs
  trap "rm -rf '$lock'" EXIT
  command -v xcodegen >/dev/null || { echo "xcodegen is missing: ask the owner before installing it (brew install xcodegen)."; return 3; }

  # The same app settings as ios-ci's test job (ios/project.yml reads them): without BUNDLE_ID the app has no bundle ID
  # and the simulator refuses to install it.
  export BUNDLE_ID=app.healthsync.dev APPLE_TEAM_ID='' PUBLIC_BASE_URL=https://krok-1d60a.web.app
  cd "$root"
  git fetch --quiet origin "$branch"
  git checkout --quiet --force --detach FETCH_HEAD
  git clean -fdxq -e .krok-agent-builds
  echo "Building $branch at $(git rev-parse --short HEAD)"
  # shellcheck source=/dev/null
  source scripts/ci/select-xcode.sh >/dev/null
  xcodebuild -version | head -1
  local env; env=$(mktemp)
  GITHUB_ENV="$env" scripts/ci/pick-simulator.sh regular >/dev/null
  sim=$(grep '^SIM_UDID=' "$env" | cut -d= -f2); rm -f "$env"
  (cd ios && xcodegen generate --spec project.yml --quiet)

  local action=build-for-testing
  for a in "$@"; do [[ $a == -only-testing:* ]] && action=test; done
  log="$work/last.log"
  set +e
  (cd ios && xcodebuild "$action" -project HealthSync.xcodeproj -scheme HealthSync \
      -destination "platform=iOS Simulator,id=$sim" -derivedDataPath "$work/DerivedData" "$@" \
      CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER=) > "$log" 2>&1
  local status=$?
  set -e
  grep -E "error:|Test Case .*(passed|failed)|Executed [0-9]+ test|\*\* (BUILD|TEST)" "$log" | sort -u | tail -80
  xcrun simctl shutdown "$sim" >/dev/null 2>&1 || true
  [[ $status -eq 0 ]] && echo "OK: $action passed" || echo "FAILED: $action (exit $status), full log: $log"
  return $status
}

# All in one function: the checkout above replaces this file, and bash reads a script as it runs.
main "$@"; exit $?
