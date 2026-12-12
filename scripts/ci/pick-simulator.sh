#!/usr/bin/env bash
# Picks an iPhone simulator from the newest iOS runtime installed with the selected Xcode, so no workflow names a device
# that a new runner image may not have. Usage: pick-simulator.sh [regular|small] [--boot]
#   regular (default): an "iPhone NN Pro" when there is one (the regular-size phone the review screenshots use).
#   small: the smallest iPhone (SE, mini, or an "e" model).
#   --boot: starts booting it in the background, so it is ready by the time the build finishes.
# Writes SIM_DEVICE (name) and SIM_UDID to GITHUB_ENV.
# On a second runner on the KROK laptop (krok-laptop-2, docs/MAC_RUNNER.md) it uses that runner's own copy of the phone,
# "iPhone NN Pro (krok-laptop-2)", created once, so two jobs at once never share a simulator.
set -euo pipefail
KIND="${1:-regular}"
# The laptop keeps the phones Xcode made at install, which may include no small one: make one once, from the smallest
# iPhone model the newest runtime supports, so the small-device check never quietly runs on a regular-size phone.
if [[ "$KIND" == "small" && "${RUNNER_ENVIRONMENT:-}" == "self-hosted" ]]; then
  read -r SMALL_TYPE SMALL_RUNTIME SMALL_NAME < <(python3 - <<'PY'
import json, re, subprocess
run = lambda *a: json.loads(subprocess.check_output(["xcrun", "simctl", "list", *a, "-j"]))
ver = lambda k: tuple(int(x) for x in re.search(r'iOS-(\d+)-(\d+)', k).groups()) if re.search(r'iOS-(\d+)-(\d+)', k) else (0, 0)
small = lambda n: n.startswith('iPhone') and '(' not in n and ('SE' in n or 'mini' in n or n.endswith('e'))
runtimes = [r for r in run("runtimes")["runtimes"] if r.get("isAvailable") and r["identifier"].count("iOS")]
if runtimes:
    newest = max(runtimes, key=lambda r: ver(r["identifier"]))
    devices = run("devices", "available")["devices"].get(newest["identifier"], [])
    if not any(small(d["name"]) for d in devices):
        types = [t for t in newest.get("supportedDeviceTypes", []) if small(t["name"])]
        if types:
            t = sorted(types, key=lambda t: t["name"])[-1]
            print(t["identifier"], newest["identifier"], t["name"])
PY
  ) || true
  if [[ -n "${SMALL_TYPE:-}" ]]; then
    xcrun simctl create "$SMALL_NAME" "$SMALL_TYPE" "$SMALL_RUNTIME" >/dev/null && echo "Made a small iPhone simulator: $SMALL_NAME"
  fi
fi
read -r UDID TYPE RUNTIME NAME < <(xcrun simctl list devices available -j | python3 -c "
import json, re, sys
kind = sys.argv[1]
d = json.load(sys.stdin)['devices']
def ver(k):
    m = re.search(r'iOS-(\d+)-(\d+)', k)
    return (int(m.group(1)), int(m.group(2))) if m else (0, 0)
# Runner-owned copies, named like 'iPhone 18 Pro (krok-laptop-2)', are never picked directly.
own = lambda x: x['name'].startswith('iPhone') and '(' not in x['name']
phones = [x for k in sorted((k for k in d if 'iOS' in k), key=ver, reverse=True) for x in d[k] if own(x)]
if not phones: sys.exit('no iPhone simulator installed')
newest = ver(next(k for k in sorted((k for k in d if 'iOS' in k), key=ver, reverse=True) if any(own(x) for x in d[k])))
phones = [dict(x, runtime=k) for k in d if 'iOS' in k and ver(k) == newest for x in d[k] if own(x)]
names = lambda f: [x for x in phones if f(x['name'])]
if kind == 'small':
    pick = names(lambda n: 'SE' in n) or names(lambda n: 'mini' in n) or names(lambda n: n.endswith('e')) or phones
else:
    pick = names(lambda n: re.fullmatch(r'iPhone \d+ Pro', n)) or names(lambda n: re.fullmatch(r'iPhone \d+', n)) or phones
pick.sort(key=lambda x: x['name'], reverse=True)
p = pick[0]
print(p['udid'], p['deviceTypeIdentifier'], p['runtime'], p['name'])" "$KIND")
SLOT=""
[[ "${RUNNER_ENVIRONMENT:-}" == "self-hosted" && "${RUNNER_NAME:-}" == krok-laptop?* ]] && SLOT="$RUNNER_NAME"
if [[ -n "$SLOT" ]]; then
  COPY="$NAME ($SLOT)"
  UDID=$(xcrun simctl list devices available -j | python3 -c "
import json, sys
print(next((x['udid'] for x in json.load(sys.stdin)['devices'].get(sys.argv[2], []) if x['name'] == sys.argv[1]), ''))" "$COPY" "$RUNTIME")
  [[ -n "$UDID" ]] || UDID=$(xcrun simctl create "$COPY" "$TYPE" "$RUNTIME")
  echo "This runner's own copy: $COPY"
fi
echo "Using $NAME ($UDID)"
if [[ -n "${GITHUB_ENV:-}" ]]; then
  echo "SIM_DEVICE=$NAME" >> "$GITHUB_ENV"
  echo "SIM_UDID=$UDID" >> "$GITHUB_ENV"
fi
if [[ "${2:-}" == "--boot" ]]; then
  # Booting takes a minute or two on CI Macs; xcodebuild waits for a simulator that is still booting.
  nohup xcrun simctl boot "$UDID" >/dev/null 2>&1 &
fi
