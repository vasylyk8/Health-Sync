#!/usr/bin/env bash
# Picks an iPhone simulator from the newest iOS runtime installed with the selected Xcode, so no workflow names a device
# that a new runner image may not have. Usage: pick-simulator.sh [regular|small] [--boot]
#   regular (default): an "iPhone NN Pro" when there is one (the regular-size phone the review screenshots use).
#   small: the smallest iPhone (SE, mini, or an "e" model).
#   --boot: starts booting it in the background, so it is ready by the time the build finishes.
# Writes SIM_DEVICE (name) and SIM_UDID to GITHUB_ENV.
set -euo pipefail
KIND="${1:-regular}"
read -r UDID NAME < <(xcrun simctl list devices available -j | python3 -c "
import json, re, sys
kind = sys.argv[1]
d = json.load(sys.stdin)['devices']
def ver(k):
    m = re.search(r'iOS-(\d+)-(\d+)', k)
    return (int(m.group(1)), int(m.group(2))) if m else (0, 0)
phones = [x for k in sorted((k for k in d if 'iOS' in k), key=ver, reverse=True) for x in d[k] if x['name'].startswith('iPhone')]
if not phones: sys.exit('no iPhone simulator installed')
newest = ver(next(k for k in sorted((k for k in d if 'iOS' in k), key=ver, reverse=True) if any(x['name'].startswith('iPhone') for x in d[k])))
phones = [x for k in d if 'iOS' in k and ver(k) == newest for x in d[k] if x['name'].startswith('iPhone')]
names = lambda f: [x for x in phones if f(x['name'])]
if kind == 'small':
    pick = names(lambda n: 'SE' in n) or names(lambda n: 'mini' in n) or names(lambda n: n.endswith('e')) or phones
else:
    pick = names(lambda n: re.fullmatch(r'iPhone \d+ Pro', n)) or names(lambda n: re.fullmatch(r'iPhone \d+', n)) or phones
pick.sort(key=lambda x: x['name'], reverse=True)
print(pick[0]['udid'], pick[0]['name'])" "$KIND")
echo "Using $NAME ($UDID)"
if [[ -n "${GITHUB_ENV:-}" ]]; then
  echo "SIM_DEVICE=$NAME" >> "$GITHUB_ENV"
  echo "SIM_UDID=$UDID" >> "$GITHUB_ENV"
fi
if [[ "${2:-}" == "--boot" ]]; then
  # Booting takes a minute or two on CI Macs; xcodebuild waits for a simulator that is still booting.
  nohup xcrun simctl boot "$UDID" >/dev/null 2>&1 &
fi
