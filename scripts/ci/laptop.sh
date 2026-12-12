#!/usr/bin/env bash
# Steps every Mac job runs on the KROK laptop runners (docs/MAC_RUNNER.md); does nothing on GitHub's Macs.
#   laptop.sh prepare [--gems]  this runner's own build folder (and gems) in ~/krok-ci, written to GITHUB_ENV
#   laptop.sh sim-ready         stop this runner's leftover builds, then check that $SIM_UDID boots and opens an app
#   laptop.sh cleanup           stop this runner's leftover builds and simulators (run with if: always())
set -euo pipefail
[[ "${RUNNER_ENVIRONMENT:-}" == "self-hosted" ]] || exit 0
SLOT="${RUNNER_NAME#krok-laptop}"   # krok-laptop: "", krok-laptop-2: "-2"
DERIVED="${DERIVED_DATA_PATH:-$HOME/krok-ci/DerivedData$SLOT}"
limit() { perl -e 'alarm shift; exec @ARGV' "$@"; }
# A cancelled or timed-out run can leave its xcodebuild running, holding the simulator (12 Dec 2026: six were still
# alive). Only this runner's own are stopped, found by its build folder: the other runner may be testing right now.
stop_leftovers() {
  local mine="-derivedDataPath $DERIVED( |\$)"
  if pgrep -f -- "$mine" >/dev/null; then
    echo "Stopping leftover KROK builds:"; pgrep -lf -- "$mine" | cut -c1-160 || true
    pkill -f -- "$mine" || true; sleep 5; pkill -9 -f -- "$mine" || true
  fi
}
# Simulators stay booted after a job; three at once on 8 GB left none able to open an app (12 Dec 2026). Shut down this
# runner's own (names end in "(krok-laptop-2)" on krok-laptop-2, have no "(" on krok-laptop), except KEEP.
shutdown_mine() {
  local keep="${1:-}" udid
  for udid in $(xcrun simctl list devices booted -j | python3 -c "
import json, sys
name, keep = sys.argv[1], sys.argv[2]
for devices in json.load(sys.stdin)['devices'].values():
    for d in devices:
        mine = '(' not in d['name'] if name == 'krok-laptop' else d['name'].endswith(f'({name})')
        if d.get('state') == 'Booted' and mine and d['udid'] != keep:
            print(d['udid'])" "$RUNNER_NAME" "$keep"); do
    echo "Shutting down this runner's leftover simulator $udid"; limit 60 xcrun simctl shutdown "$udid" || true
  done
}
case "${1:-}" in
  prepare)
    echo "DERIVED_DATA_PATH=$DERIVED" >> "$GITHUB_ENV"
    if [[ "${2:-}" == "--gems" ]]; then
      echo "BUNDLE_PATH=$HOME/krok-ci/bundle$SLOT" >> "$GITHUB_ENV"
      BUNDLE_PATH="$HOME/krok-ci/bundle$SLOT" bundle install --jobs 4 --quiet
    fi ;;
  sim-ready)
    # 11 Dec 2026: the build took 30 s, then the first test waited 59 minutes for a simulator that could not open apps.
    why() {
      echo "Screen locked: $(ioreg -n Root -d1 | grep -o '"CGSSessionScreenIsLocked"=[A-Za-z]*' || echo 'not reported')"
      echo "Console user: $(stat -f %Su /dev/console)"; pmset -g | grep -Ei ' (sleep|displaysleep) ' || true
      xcrun simctl list devices booted || true
    }
    stop_leftovers
    shutdown_mine "$SIM_UDID"
    ready() { limit 180 xcrun simctl bootstatus "$SIM_UDID" -b >/dev/null && limit 150 xcrun simctl launch "$SIM_UDID" com.apple.Preferences >/dev/null; }
    if ! ready; then
      echo "Simulator not answering; restarting it once"
      limit 60 xcrun simctl shutdown "$SIM_UDID" || true
      ready || { why; echo "::error::The laptop's simulator could not open an app, even after a restart"; exit 1; }
    fi
    xcrun simctl terminate "$SIM_UDID" com.apple.Preferences || true
    echo "Simulator ${SIM_DEVICE:-} is up and opens apps" ;;
  cleanup) stop_leftovers; shutdown_mine ;;
  *) echo "usage: laptop.sh prepare [--gems] | sim-ready | cleanup" >&2; exit 2 ;;
esac
