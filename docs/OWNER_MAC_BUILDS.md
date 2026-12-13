# Agent builds on the owner's MacBook

The cloud has no Xcode, so without this an agent learns about a compile error or a broken test only from CI, 25–40
minutes after pushing. When the owner's MacBook (M4, 24 GB) is awake with the Claude app open, an agent builds the app and
runs the tests for its change there first, in about 1–5 minutes (owner's choice, 13 Dec 2026). CI still checks every
change before merge; this only catches mistakes sooner. Checks themselves never run on this Mac (docs/MAC_RUNNER.md).

## What runs there, and what never does
- Runs: `scripts/mac-build.sh` in `~/KROK-agent-builds`, a copy of the repository only agents use: it checks out a
  pushed branch, generates the project, builds, and runs the tests named with `-only-testing` on a simulator, which it
  shuts down after. Build products go to `~/Library/Developer/KROK-agent`.
- Never: the owner's own working copy (the script refuses any folder without the `.krok-agent-builds` file), signing,
  TestFlight, `fastlane beta`, deploys, Apple keys or certificates (the account is shared with Sniped), commits or pushes
  from the Mac, installing anything or changing settings without asking the owner.

## For agents
1. Push your work to your draft branch (drafts run no Mac checks).
2. `list_computer_folders`: if `KROK-agent-builds` on the owner's MacBook is online, `request_computer_folder` for it
   (the owner approves once per session). Offline, asleep, declined or refused: carry on without it, as before.
3. On the Mac: `scripts/mac-build.sh <branch> -only-testing:HealthSyncTests/<Class> ...` for the tests your change
   touches (screen tests: `-only-testing:HealthSyncUITests/<Class>/<test>`). With no `-only-testing` it only builds.
   "Another agent is building here" means wait a few minutes and try again.
4. Fix, push, repeat; then mark the PR ready as usual. Report it as "checked on the owner's Mac (simulator)".

## Setup (once, by the owner)
1. In Terminal on the MacBook:
   `git clone https://github.com/vasylyk8/Health-Sync.git ~/KROK-agent-builds && touch ~/KROK-agent-builds/.krok-agent-builds`
2. Claude desktop app: Settings → Claude Code → Remote Control → add the folder `KROK-agent-builds` (the same way as
   `KROK-research`).
3. An agent then connects once, checks the Xcode version (27.x, `ios/.xcode-version`) and xcodegen, and does a test
   build.
