#!/bin/sh
# Xcode Cloud: the Xcode project is generated from project.yml (it is not stored in git), so build it here first.
set -e
cd "$CI_PRIMARY_REPOSITORY_PATH/ios"
brew install xcodegen
# The same values the GitHub release build passes (KROK's app ID, Apple team and server); public, not secrets.
BUNDLE_ID="${BUNDLE_ID:-com.vasylyk.krok}" APPLE_TEAM_ID="${APPLE_TEAM_ID:-AAZHPDPD2B}" \
  PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-https://krok-1d60a.web.app}" xcodegen generate --spec project.yml
# The package lock lives inside the generated project, so let Xcode resolve packages itself.
defaults write com.apple.dt.Xcode IDEPackageOnlyUseVersionsFromResolvedFile -bool NO
defaults write com.apple.dt.Xcode IDEDisableAutomaticPackageResolution -bool NO
