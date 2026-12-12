#!/bin/bash
# Runs `xcodebuild test`; if 1-3 tests fail, runs only those once more, alone and without rebuilding. Failing again
# still fails. xcodebuild's own -retry-tests-on-failure re-ran the whole QA suite after one failure (~8 more minutes,
# 12 Dec 2026). Same rule as fastlane's lane test (ios/fastlane/Fastfile). Tests that needed the retry are listed as a
# warning, so they get fixed rather than hidden.
#
#   xcodebuild-test.sh NAME [xcodebuild arguments...]
# Writes NAME.xcresult and NAME.log (and NAME-retry.xcresult / NAME-retry.log after a retry). The log shown in the job
# is filtered to QA- lines, test results and errors.
set -uo pipefail
name=$1; shift
show() { grep -E "QA-|Test Case|error:|Executed|TEST (SUCCEEDED|FAILED)" || true; }

xcodebuild test "$@" -resultBundlePath "$name.xcresult" | tee "$name.log" | show
status=${PIPESTATUS[0]}
[[ $status -eq 0 ]] && exit 0

failed=$(python3 "$(dirname "$0")/failed-tests.py" "$name.xcresult")
count=$(grep -c . <<<"$failed" || true)
if [[ $count -lt 1 || $count -gt 3 ]]; then
  echo "$count failed tests: not retried."
  exit "$status"
fi
# The retry keeps every argument except the test selection, and selects only the failed tests.
args=()
for a in "$@"; do [[ $a == -only-testing:* || $a == -skip-testing:* ]] || args+=("$a"); done
only=()
while read -r t; do only+=("-only-testing:$t"); done <<<"$failed"
echo "::warning::Running only the failed tests once more: $(paste -sd, - <<<"$failed")"
xcodebuild test-without-building "${args[@]}" "${only[@]}" -resultBundlePath "$name-retry.xcresult" | tee "$name-retry.log" | show
exit "${PIPESTATUS[0]}"
