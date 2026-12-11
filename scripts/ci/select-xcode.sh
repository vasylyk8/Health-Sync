#!/usr/bin/env bash
# Picks the Xcode named in ios/.xcode-version (GitHub's Macs and the KROK laptop runner alike) without sudo, so a new
# runner image or an App Store update of Xcode never changes the build silently. A bare major version ("27") takes the
# newest installed Xcode of that major version. Falls back to the newest Xcode with a warning. Sets DEVELOPER_DIR for later steps (GITHUB_ENV) and, when sourced, for this shell.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WANT="$(tr -d '[:space:]' < "$ROOT/ios/.xcode-version")"
version_of() { /usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$1/Contents/Info.plist" 2>/dev/null || true; }
PICK=""
if [[ "$WANT" =~ ^[0-9]+$ ]]; then
  BEST=""
  for app in /Applications/Xcode*.app; do
    [[ -d "$app" && ! -L "$app" ]] || continue
    v="$(version_of "$app")"
    if [[ "$v" == "$WANT" || "$v" == "$WANT".* ]]; then
      if [[ -z "$BEST" || "$(printf '%s\n%s\n' "$BEST" "$v" | sort -V | tail -1)" == "$v" ]]; then BEST="$v"; PICK="$app"; fi
    fi
  done
fi
[[ -n "$PICK" ]] || for app in /Applications/Xcode_"$WANT".app /Applications/Xcode_"$WANT".0.app /Applications/Xcode*.app; do
  [[ -d "$app" ]] || continue
  v="$(version_of "$app")"
  if [[ "$v" == "$WANT" || "$v" == "$WANT.0" ]]; then PICK="$app"; break; fi
done
if [[ -z "$PICK" ]]; then
  PICK="$(ls -d /Applications/Xcode*.app | sort -V | tail -1)"
  echo "::warning::Xcode $WANT (ios/.xcode-version) is not installed here; using $(version_of "$PICK") at $PICK"
fi
export DEVELOPER_DIR="$PICK/Contents/Developer"
[[ -n "${GITHUB_ENV:-}" ]] && echo "DEVELOPER_DIR=$DEVELOPER_DIR" >> "$GITHUB_ENV"
xcodebuild -version
