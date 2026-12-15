#!/usr/bin/env bash
# Turns a Mac into KROK's GitHub Actions runner (label krok-mac). Run once, in Terminal, from the Mac account that will run
# the jobs (the owner's own account on the spare laptop), with the registration token GitHub shows under Settings > Actions > Runners > New self-hosted runner:
#   bash setup.sh <TOKEN>
# A second runner on the same Mac, so two jobs can run at once (its own folder ~/actions-runner-2, name krok-laptop-2):
#   bash setup.sh <TOKEN> 2
# A runner on another Mac: give it the next free number, e.g. bash setup.sh <TOKEN> 3 (name krok-laptop-3). Never run it
# without a number on a second Mac: that would take over the first laptop's registration (krok-laptop).
# Safe to run again (it replaces the earlier registration). Remove the second runner: bash setup.sh --remove 2
# See docs/MAC_RUNNER.md.
set -euo pipefail
TOKEN="${1:?usage: bash setup.sh <registration token from GitHub> [2]}"
SLOT="${2:-}"
[[ -z "$SLOT" || "$SLOT" =~ ^[2-9]$ ]] || { echo "The second argument is the runner number (2-9), or nothing."; exit 1; }
DIR="$HOME/actions-runner${SLOT:+-$SLOT}"
NAME="krok-laptop${SLOT:+-$SLOT}"
if [[ "$TOKEN" == "--remove" ]]; then
  [[ -n "$SLOT" ]] || { echo "Only an extra runner can be removed this way: bash setup.sh --remove 2"; exit 1; }
  cd "$DIR" || { echo "No runner folder $DIR."; exit 1; }
  ./svc.sh stop || true; ./svc.sh uninstall || true
  echo "Stopped $NAME. Delete it on GitHub > Settings > Actions > Runners, then the folders $DIR, ~/krok-ci/DerivedData-$SLOT and ~/krok-ci/bundle-$SLOT."
  exit 0
fi
REPO_URL="https://github.com/vasylyk8/Health-Sync"
say() { echo; echo "==> $*"; }

[[ "$(uname -s)" == "Darwin" && "$(uname -m)" == "arm64" ]] || { echo "This needs an Apple silicon Mac."; exit 1; }
XCODE="$(ls -d /Applications/Xcode*.app 2>/dev/null | sort -V | tail -1 || true)"
[[ -n "$XCODE" ]] || { echo "Install Xcode from the App Store first, open it once, then run this again."; exit 1; }

say "Keep the Mac awake on power (asks for your Mac password)"
sudo pmset -c sleep 0 disksleep 0 displaysleep 0 powernap 0
sudo xcodebuild -license accept
sudo xcodebuild -runFirstLaunch

say "Homebrew and XcodeGen"
if ! command -v brew >/dev/null && [[ ! -x /opt/homebrew/bin/brew ]]; then
  NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
fi
eval "$(/opt/homebrew/bin/brew shellenv)"
grep -q 'brew shellenv' ~/.zprofile 2>/dev/null || echo 'eval "$(/opt/homebrew/bin/brew shellenv)"' >> ~/.zprofile
brew install xcodegen ruby@3.3

say "iPhone simulators for $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$XCODE/Contents/Info.plist")"
# An extra runner may be on the same Mac (simulators already there) or on another Mac (none yet): check, don't assume.
if DEVELOPER_DIR="$XCODE/Contents/Developer" xcrun simctl list runtimes 2>/dev/null | grep -q '^iOS'; then
  echo "Already installed."
else
  DEVELOPER_DIR="$XCODE/Contents/Developer" xcodebuild -downloadPlatform iOS
fi

say "GitHub Actions runner $NAME${SLOT:- (the first runner; add a number such as 2 for another one)}"
mkdir -p "$DIR" ~/krok-ci && cd "$DIR"
if [[ -x ./svc.sh ]]; then ./svc.sh stop || true; ./svc.sh uninstall || true; fi
# config.sh refuses to run over an earlier local registration ("already configured"); drop it here and let --replace
# take over the same name on GitHub, so running this again really does repair a broken runner.
rm -f .runner .runner_migrated .credentials .credentials_migrated .credentials_rsaparams
VERSION=$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest | python3 -c "import json,sys; print(json.load(sys.stdin)['tag_name'].lstrip('v'))")
curl -fsSL -o runner.tar.gz "https://github.com/actions/runner/releases/download/v$VERSION/actions-runner-osx-arm64-$VERSION.tar.gz"
tar xzf runner.tar.gz && rm runner.tar.gz
./config.sh --url "$REPO_URL" --token "$TOKEN" --name "$NAME" --labels krok-mac --work _work --unattended --replace
cat > .env <<ENV
PATH=/opt/homebrew/opt/ruby@3.3/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
LANG=en_US.UTF-8
ENV
./svc.sh install
./svc.sh start

say "Done"
echo "The runner '$NAME' should now show as Idle under GitHub > Settings > Actions > Runners."
echo "Keep this Mac plugged in, lid open, logged in to this account, on steady Wi-Fi. In System Settings > Lock Screen set"
echo "'Turn display off on power adapter when inactive' and 'Require password after screen saver begins...' to Never."
