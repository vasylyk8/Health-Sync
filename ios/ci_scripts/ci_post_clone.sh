#!/bin/sh
# Xcode Cloud: the Xcode project is generated from project.yml (it is not stored in git), so build it here first.
set -e
cd "$CI_PRIMARY_REPOSITORY_PATH/ios"
brew install xcodegen
xcodegen generate --spec project.yml
# The package lock lives inside the generated project, so let Xcode resolve packages itself.
defaults write com.apple.dt.Xcode IDEPackageOnlyUseVersionsFromResolvedFile -bool NO
defaults write com.apple.dt.Xcode IDEDisableAutomaticPackageResolution -bool NO
