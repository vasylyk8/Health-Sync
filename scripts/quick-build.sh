#!/usr/bin/env bash
# Starts a quick build of a pushed branch (.github/workflows/quick-build.yml) and waits for it: the agent's own fast
# check while it works, about 5-8 minutes on a free KROK laptop runner (otherwise GitHub's Macs). Run from the cloud.
#   scripts/quick-build.sh <branch> [tests...]      tests: e.g. HealthSyncTests/DailyMetricReadsTests; default: all unit
#                                                    tests (HealthSyncTests); "none" only builds
# Prints the errors and test results and exits non-zero when the build or a test failed.
set -euo pipefail
REPO=vasylyk8/Health-Sync
branch=${1:?usage: quick-build.sh <branch> [tests...]}; shift
tests="${*:-HealthSyncTests}"
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
gh api -X POST "repos/$REPO/actions/workflows/quick-build.yml/dispatches" -f ref="$branch" -f "inputs[tests]=$tests"
run=""
for _ in $(seq 1 30); do
  run=$(gh api "repos/$REPO/actions/workflows/quick-build.yml/runs?branch=$branch&event=workflow_dispatch&created=>=$since&per_page=1" --jq '.workflow_runs[0].id // empty')
  [[ -n "$run" ]] && break; sleep 5
done
[[ -n "$run" ]] || { echo "The quick build did not start."; exit 2; }
echo "Quick build: https://github.com/$REPO/actions/runs/$run"
until [[ "$(gh api "repos/$REPO/actions/runs/$run" --jq .status)" == completed ]]; do sleep 20; done
job=$(gh api "repos/$REPO/actions/runs/$run/jobs" --jq '.jobs[]|select(.name=="build")|.id')
gh api "repos/$REPO/actions/jobs/$job" --jq '"Ran on \(.runner_name), \(.started_at[11:19])-\(.completed_at[11:19]) UTC"'
gh api "repos/$REPO/actions/jobs/$job/logs" | sed 's/\x1b\[[0-9;]*m//g' | cut -c30- \
  | grep -E "error:|Test Case .*failed|Executed [0-9]+ test|\*\* (BUILD|TEST)|QUICK-BUILD" | grep -v '^\s*\[' | sort -u | tail -60
[[ "$(gh api "repos/$REPO/actions/runs/$run" --jq .conclusion)" == success ]]
