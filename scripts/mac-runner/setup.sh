#!/usr/bin/env bash
# Turns a dedicated Mac into KROK's GitHub Actions runner (label krok-mac). Run once, in Terminal, while logged in as the
# Mac user "runner", with the registration token GitHub shows under Settings > Actions > Runners > New self-hosted runner:
#   bash setup.sh <TOKEN>
# Safe to run again (it replaces the earlier registration). See docs/MAC_RUNNER.md.
set -euo pipefail
TOKEN="${1:?usage: bash setup.sh <registration token from GitHub>}"
REPO_URL="https://github.com/vasylyk8/Health-Sync"
say() { echo; echo "==> $*"; }

[[ "$(uname -s)" == "Darwin" && "$(uname -m)" == "arm64" ]] || { echo "This needs an Apple silicon Mac."; exit 1; }
# ruby/setup-ruby's prebuilt Ruby only works from /Users/runner/hostedtoolcache, so the Mac user must be called runner.
[[ "$(whoami)" == "runner" ]] || { echo "Log in as the Mac user named 'runner' and run this again."; exit 1; }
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
brew install xcodegen

say "iPhone simulators for $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$XCODE/Contents/Info.plist")"
DEVELOPER_DIR="$XCODE/Contents/Developer" xcodebuild -downloadPlatform iOS

say "GitHub Actions runner"
mkdir -p ~/actions-runner ~/krok-ci ~/hostedtoolcache && cd ~/actions-runner
if [[ -x ./svc.sh ]]; then ./svc.sh stop || true; ./svc.sh uninstall || true; fi
VERSION=$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest | python3 -c "import json,sys; print(json.load(sys.stdin)['tag_name'].lstrip('v'))")
curl -fsSL -o runner.tar.gz "https://github.com/actions/runner/releases/download/v$VERSION/actions-runner-osx-arm64-$VERSION.tar.gz"
tar xzf runner.tar.gz && rm runner.tar.gz
./config.sh --url "$REPO_URL" --token "$TOKEN" --name krok-laptop --labels krok-mac --work _work --unattended --replace
cat > .env <<ENV
PATH=/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
RUNNER_TOOL_CACHE=/Users/runner/hostedtoolcache
LANG=en_US.UTF-8
ENV
./svc.sh install
./svc.sh start

say "Done"
echo "The runner 'krok-laptop' should now show as Idle under GitHub > Settings > Actions > Runners."
echo "Keep this Mac plugged in, lid open, logged in as runner (turn on automatic login), on steady Wi-Fi."
