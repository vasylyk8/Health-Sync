# Agent builds on the owner's MacBook (only when the owner asks)

Agents normally check their iPhone changes with the quick build (`scripts/quick-build.sh`, on the KROK laptop or
GitHub's Macs, about 5–8 minutes, no taps; docs/MAC_RUNNER.md). The owner's MacBook (M4, 24 GB) is faster (first build
and 7 tests in 80 s, 13 Dec 2026) but every use needs the owner: they approve each command on their Mac, and before code
from a branch is put on it the agent shows them the commit and the files it changes and waits for their go (the rules
for using an attached computer). So agents use it only when the owner asks ("build on my Mac"), for example while they
work at it. Checks never run on this Mac (docs/MAC_RUNNER.md).

## What runs there, and what never does
- Runs: `scripts/mac-build.sh` in `~/KROK-agent-builds`, a copy of the repository only agents use: it checks out a
  pushed branch, generates the project, builds, and runs the tests named with `-only-testing` on a simulator, which it
  shuts down after. Build products go to `~/Library/Developer/KROK-agent`.
- Never: the owner's own copies (the script refuses any folder without the `.krok-agent-builds` file; an older copy is on
  the Desktop), signing, TestFlight, `fastlane beta`, deploys, Apple keys or certificates (the account is shared with
  Sniped), commits or pushes from the Mac, installing anything or changing settings without asking the owner.

## For agents
1. Push your work to your draft branch.
2. `list_computer_folders`; `request_computer_folder` for a folder on the owner's MacBook that is online (any shared
   folder works: the script lives in `~/KROK-agent-builds`). The owner approves the connection.
3. Show the owner the commit and the files it changes, as the attached-computer rules require, and wait for their go.
4. `bash ~/KROK-agent-builds/scripts/mac-build.sh <branch> -only-testing:HealthSyncTests/<Class> ...` (commands there
   run in zsh: call the script with bash). With no `-only-testing` it only builds. "Another agent is building here"
   means wait a few minutes. Report it as "checked on the owner's Mac (simulator)".

## Setup (done 13 Dec 2026)
`~/KROK-agent-builds` (clone of this repository plus the `.krok-agent-builds` file), Xcode 27.2 in /Applications,
xcodegen from Homebrew. The Mac's active developer folder is the Command Line Tools: the scripts pick Xcode themselves
(`scripts/ci/select-xcode.sh`).
