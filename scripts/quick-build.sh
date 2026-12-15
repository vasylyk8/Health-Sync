#!/usr/bin/env bash
# Starts a quick build of a pushed branch (.github/workflows/quick-build.yml) and waits for it: the agent's own fast
# check while it works, about 5-8 minutes on a free KROK laptop runner (otherwise GitHub's Macs). Run from the cloud.
#   scripts/quick-build.sh <branch> [tests...]      tests: e.g. HealthSyncTests/DailyMetricReadsTests; default: all unit
#                                                    tests (HealthSyncTests); "none" only builds
# Prints the errors and test results and exits non-zero when the build or a test failed. Also saves, and prints where:
#   quick-build-out/<run id>/test-output.log   the full test output: xcodebuild's output from the first test on
#                                               (print() lines, each failure's message; the build errors with context
#                                               when nothing was tested). Not the app's own print() lines during
#                                               screen (UI) tests: Xcode does not record them
#   quick-build-out/<run id>/screenshots/      the review-* screenshots the tests took, e.g. with
#                                               HealthSyncUITests/ScreenshotUITests/testConnectionsHub
# (quick-build-out/ is at the top of the checkout and ignored by git.) Check a changed screen with these screenshots
# before marking a PR ready (AGENTS.md). Later: python3 scripts/ci/review-shots.py --quick <branch | run id> <folder>.
set -euo pipefail
REPO=vasylyk8/Health-Sync
root=$(cd "$(dirname "$0")/.." && pwd)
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
out="$root/quick-build-out/$run"
mkdir -p "$out"
gh api "repos/$REPO/actions/jobs/$job/logs" > "$out/job.log"
python3 - "$out" "$root/scripts/ci/review-shots.py" <<'PY'
import importlib.util, os, re, sys
out, reader = sys.argv[1], sys.argv[2]
raw = open(os.path.join(out, "job.log"), encoding="utf-8", errors="replace").read()
summary, full, mode = [], [], None
for line in raw.splitlines():
    line = line.lstrip("﻿")
    text = re.sub(r"\x1b\[[0-9;]*m", "", line.split(" ", 1)[1] if re.match(r"\d{4}-\d\d-\d\dT\S+Z( |$)", line) else line)
    if text.startswith("##[group]"): mode = "group"; continue           # a step's own script, echoed by GitHub
    if text.startswith("##[endgroup]"): mode = None; continue
    if text == "QUICK-LOG-BEGIN": mode = "log"; continue
    if text == "QUICK-LOG-END": mode = None; continue
    if text.startswith("REVIEW-BEGIN "): mode = "shot"; continue
    if text == "REVIEW-END": mode = None; continue
    if mode == "log":
        full.append(text)
    elif mode is None and re.search(r"error:|Test Case .*failed|Executed [0-9]+ test|\*\* (BUILD|TEST)|QUICK-BUILD", text):
        summary.append(text.strip())
print("\n".join(list(dict.fromkeys(summary))[-60:]))
if full:
    with open(os.path.join(out, "test-output.log"), "w") as f:
        f.write("\n".join(full) + "\n")
    print(f"Full test output ({len(full)} lines): {os.path.join(out, 'test-output.log')}")
else:
    print("No full test output in this run's log.")
spec = importlib.util.spec_from_file_location("review_shots", reader)
shots = importlib.util.module_from_spec(spec); spec.loader.exec_module(shots)
folder = os.path.join(out, "screenshots")
saved = shots.extract(raw, folder)
if saved:
    print(f"{len(saved)} screenshot(s) in {folder}/: " + ", ".join(os.path.basename(p) for p in saved))
else:
    os.rmdir(folder)
    print("No review-* screenshots (only screenshot tests take them, e.g. HealthSyncUITests/ScreenshotUITests).")
PY
[[ "$(gh api "repos/$REPO/actions/runs/$run" --jq .conclusion)" == success ]]
