#!/usr/bin/env bash
# Prints a quick build's screenshots and full test output into its job log (.github/workflows/quick-build.yml), where the
# cloud sandbox can read them through the GitHub API (the artifact storage host is not reachable from there):
# - every screenshot attachment named review-* (ScreenshotUITests), as a small JPEG between REVIEW-BEGIN <name> and
#   REVIEW-END, the same blocks ios-ci prints (scripts/ci/review-shots.py saves them as images);
# - the full test output between QUICK-LOG-BEGIN and QUICK-LOG-END: xcodebuild's output from the first test on (print()
#   lines of unit tests, each failure's message), or the build errors with context when nothing was tested, then the
#   test run's console log from the result bundle when there is one. The app's own print() lines during screen (UI)
#   tests are not in either: the app runs as a separate process whose output Xcode does not record.
# scripts/quick-build.sh saves both. Run from ios/ after the "Build and test" step (build.log, quick.xcresult).
set -uo pipefail

if [[ -d quick.xcresult ]]; then
  rm -rf quick-shots && mkdir -p quick-shots
  xcrun xcresulttool export attachments --path quick.xcresult --output-path quick-shots >/dev/null 2>&1 || true
  if [[ -f quick-shots/manifest.json ]]; then
    python3 - <<'PY'
import base64, json, os, subprocess
for test in json.load(open("quick-shots/manifest.json")):
    for a in test.get("attachments", []):
        name = a.get("suggestedHumanReadableName", "")
        if not name.startswith("review-"):
            continue
        src = os.path.join("quick-shots", a["exportedFileName"])
        out = os.path.join("quick-shots", name.split("_")[0] + ".jpg")
        subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "70", "-Z", "1000", src, "--out", out],
                       check=True, capture_output=True)
        print("REVIEW-BEGIN " + os.path.basename(out))
        print(base64.b64encode(open(out, "rb").read()).decode())
        print("REVIEW-END")
PY
  fi
fi

# Test output can contain "::" lines; don't let GitHub read them as workflow commands.
token="quick-log-$RANDOM$RANDOM"
echo "::stop-commands::$token"
echo "QUICK-LOG-BEGIN"
[[ -f build.log ]] && python3 - <<'PY'
MAX = 40000
lines = open("build.log", errors="replace").read().splitlines()
start = next((i for i, l in enumerate(lines) if l.startswith("Test Suite '") or "Testing started" in l), None)
if start is None:
    print("=== No tests ran. Build errors with the lines after them, then the end of the build output:")
    for i, l in enumerate(lines):
        if "error:" in l:
            print("\n".join(lines[i:i + 4]))
    section = lines[-60:]
else:
    print("=== xcodebuild output from the first test on:")
    section = lines[start:]
if len(section) > MAX:
    print(f"... {len(section) - MAX} earlier lines left out ...")
    section = section[-MAX:]
print("\n".join(section))
PY
# The result bundle's console log, when Xcode recorded one (none for screen tests on Xcode 27, 14 Dec 2026).
if [[ -d quick.xcresult ]] && console=$(xcrun xcresulttool get log --path quick.xcresult --type console 2>/dev/null) && [[ -n "$console" ]]; then
  echo "=== Console log of the test run (result bundle):"
  tail -n 20000 <<<"$console"
fi
echo "QUICK-LOG-END"
echo "::$token::"
