# Faster iPhone checks: the KROK laptop runner and CI rules

**16 Dec 2026: pull-request checks (`ios-ci`, `daily-check`) run on GitHub's Macs only; the laptop runs quick builds and TestFlight.** Two simulators at once on the 8 GB laptop kept failing checks with UI timeouts (Polar, 16 Dec: both checks failed after 33 and 43 min, then re-ran on GitHub), so the laptop's speed never paid off. GitHub's Macs take about 40–50 min, are free for this public repo, and failed for machine reasons far less often than the laptop this week. The rest of this page describes the laptop routing for checks, which no longer applies to them.

Why: on 10 Dec 2026 a Strava release took 3.5+ hours from "go". Real test time was ~45 min. The rest: GitHub had no
Mac free (jobs cancelled after 15 min, three times), a TestFlight upload refused for an already-approved version, a
deploy missing two new settings, Mac jobs cancelled by new pushes, a 6-Mac check on every merge that made TestFlight
wait, and agents checking back on 40-minute timers.

## What CI does now
- **Server settings** (`firebase/functions/test/unit/deploy-params.test.ts`, in `server-ci`, which now also runs on
  `scripts/**`): every `define*` parameter must be written by the `.env` block in `scripts/tasks/deploy.sh`. The deploy
  no longer retries a configuration error four times.
- **App version** (`scripts/tasks/app-version-check.py`, job `app-version` in `apple-auth-preflight` on every iOS PR,
  and job `version` before the TestFlight build): fails in seconds if Apple has already approved `MARKETING_VERSION`.
  Fix: raise `MARKETING_VERSION` in `ios/project.yml` in the same PR.
- **Drafts run no Mac jobs**: `ios-ci` and `daily-check` start when a PR is opened ready or marked ready.
- **The small-iPhone QA check (`qa-ios`) runs nightly** (05:17 UTC, on `main`, GitHub's Macs) and on demand, not on
  pull requests (owner, 12 Dec 2026: 80/20; at ~35 min it was the slowest check). A nightly failure sends the "A KROK
  check failed" alert. To check a risky screen change before merging, run it by hand on the branch
  (`workflow_dispatch`, ref = the branch).
- **Connection-screen and accessibility tests** (`StravaUITests`, `FinalSurgeUITests`, `IntervalsUITests`,
  `AuditUITests`, ~6 min) are skipped on pull requests (same decision). They run in `ios-ci` on `main` after each merge
  (a failure sends the alert) and in a manual `ios-ci` run (`workflow_dispatch` on the branch): do that for a change to
  those screens, and send the owner their screenshots from that run.
- **`daily-check`** no longer runs on merges to `main`. PRs touching the sync path (how the phone reads and
  syncs Health data, and the server's ingest) run the variant the phone ships (Release, width 2). Service-connection
  code in `ios/HealthSync/Backend/` doesn't trigger it: the check never runs that code (16 Dec 2026); the full 6-variant matrix runs nightly (07:23 UTC) and on demand.
- **Flaky tests**: in `ios-ci` (fastlane lane `test`), when 1–3 tests fail, only those run once more, alone and without
  rebuilding; failing twice still fails. xcodebuild's own `-retry-tests-on-failure` re-ran all 31 screen tests after one
  failure (~9 more minutes, seen 11 Dec 2026), so ios-ci no longer uses it. `qa-ios` does the same with `scripts/ci/xcodebuild-test.sh` (its retry
  re-ran the whole QA suite, ~8 more minutes, 12 Dec 2026). `ios-ci` prints a
  warning for every test that passed only on its retry (`fastlane/test_output/retried.txt`): fix those, don't ignore them.
- **No Mac from GitHub** ("The job was not acquired by Runner"): `mac-runner-retry` re-runs the run after 2 minutes,
  at most twice, only for the latest commit, and only when every failed job got no Mac.
- **Apple hiccups**: TestFlight retries App Store Connect server errors twice instead of rebuilding.
- **TestFlight frees the Mac at upload**: the Mac job (`upload`) ends when Apple accepts the build. Apple's processing
  (2 min typically, 70 min on 11 Dec 2026) is waited for by the Linux job `ready` (`scripts/tasks/testflight-wait.py`),
  which also makes sure the internal tester group has the build. "Uploaded" is the end of `upload`; "testers can
  install it" is the end of `ready`. Both are in the same run, so the next TestFlight build still waits its turn.
- **Xcode is pinned** in `ios/.xcode-version` (`scripts/ci/select-xcode.sh`, no sudo). A bare major version (`27`)
  takes the newest installed 27.x. Change it on purpose, in its own PR, after a green run with the new version.
- **Xcode 27.2** on GitHub's `xcode-27` image (macOS 27, standard size, free for this public repo), matching the laptop
  runner. A first try on 11 Dec 2026 was rolled back (screen tests ~30% slower, `daily-check` stuck at the iOS 27
  Health permission step); the second try fixes the permission step. The manual bench workflows still use
  `macos-latest`.
- **Simulators** are picked by `scripts/ci/pick-simulator.sh` (newest iOS; a regular "iPhone NN Pro", or the smallest
  for `qa-ios`), never a hard-coded name, and boot in the background while the build runs.

## The laptop runner
A spare M1 MacBook Pro registered to this repository as self-hosted runners (`krok-laptop` and `krok-laptop-2`, label
`krok-mac`). It runs under the owner's own Mac account (owner's choice, 11 Dec 2026; 8 GB M1), uses Homebrew's Ruby,
and keeps gems and build products in `~/krok-ci` between runs.

**Everything that can run on the laptop runs there** (owner, 12 Dec 2026). Every Mac job of a pull request's checks
(`ios-ci` `test` and `release-collector`, `daily-check` `check`) goes where its workflow's
`runner` job says (`scripts/ci/pick-mac.py`): the laptop when `KROK_MAC_RUNNER=on`, the change is from this repository
(never a fork) and a laptop runner is online (`RUNNER_STATUS_TOKEN`). A busy laptop is still used at first: the job
queues there for a runner (as many at a time as runners are online).
- **No waiting for a Mac** (owner, 12 Dec 2026: waiting was the biggest hold-up): a `watchdog` job on GitHub's free Linux
  machines runs next to each pull request's `ios-ci` and `daily-check` (`scripts/ci/mac-watchdog.py`) and checks every
  minute until a Mac job has started. On the laptop, nothing started after 5 minutes: it stops the run, to move it to
  GitHub's Macs. On GitHub's Macs, still waiting and a laptop runner is free: it stops the run, to move it back to the
  laptop. `laptop-fallback.yml` re-runs the stopped run and `pick-mac.py` sends the re-run to the other side (to the
  laptop only if a runner is free at that moment). It also moves a run GitHub gave up on ("The job was not acquired by
  Runner"). A run moves only while none of its Mac jobs has started (`test` and `release-collector` move together),
  at most until attempt 8. A run stopped by hand before any Mac job started is moved the same way.
- **Two Macs per change, not three** (owner, 14 Dec 2026): the laptop has two runners, and a change that touches the
  sync code used to need three Mac jobs (`ios-ci` `test` and `release-collector`, `daily-check` `check`), so one always
  waited 5 minutes and moved to a slow GitHub Mac (about 25 min there against 7-10 on the laptop). Now, when the
  daily-data check gets a laptop runner, it also runs the shipping-build tests (`scripts/ci/shipping-collector.sh`)
  after its own check, about 17 min in all, and `ios-ci` skips `release-collector`. When the daily-data check runs on
  GitHub's Macs, or the change has none, `release-collector` runs in `ios-ci` side by side as before (both one after
  the other on a GitHub Mac would take about 50 min). `ios-ci`'s `collector-where` job (`scripts/ci/collector-gate.py`)
  waits until the daily-data check has a Mac and decides; when unsure it lets `ios-ci` run them (twice is safe, never
  is not). A re-run of the daily-data check on GitHub's Macs after an attempt on the laptop runs them too.
- **Fallback after a failure** (`laptop-fallback.yml`, `scripts/ci/laptop-fallback.py`): a check that fails, times out
  or is stopped on the laptop after it started is re-run once, on GitHub's Macs, and stays there (the watchdog does not
  move it back). The change's other checks stay where they are. Only a pull request's newest commit is re-run. The next
  push starts on the laptop again.
- A real test failure therefore shows up twice: first on the laptop (about 15 min), then on GitHub (about 40 min plus
  any wait for a Mac). Read the laptop's failure at once; don't wait for GitHub's.
- A manual re-run of a check that ran goes to GitHub's Macs.
- Stays on GitHub: the check of `main` after a merge (nobody waits on it, and the laptop stays free for the TestFlight
  build), the nightly `daily-check` matrix (six jobs), the nightly `qa-ios`, branch pushes and manual runs, the bench workflows, deploys.
- TestFlight (below) takes a laptop runner only when one is free, with its own fallback to GitHub.
- **Quick build** (`quick-build.yml`, started by agents with `scripts/quick-build.sh`): builds a branch and runs the tests
  the agent names, on a free laptop runner, else GitHub's Macs at once (it never queues behind checks). Its job log also
  carries the review-* screenshots the tests took and the full test output (`scripts/ci/quick-build-output.sh`), which
  `quick-build.sh` saves in `quick-build-out/<run id>/` (`test-output.log`, `screenshots/`); `scripts/ci/review-shots.py
  --quick <branch>` re-reads the screenshots. Check a changed screen with them before marking a PR ready: run its
  screenshot test, e.g. `scripts/quick-build.sh <branch> HealthSyncUITests/ScreenshotUITests/testConnectionsHub`.
- On the laptop each job first runs `scripts/ci/laptop.sh`: its runner's own build folder, a stop of that runner's
  leftover builds and simulators, and a check that the simulator opens an app. Each job shuts its simulator down at the
  end: three left booted at once on 8 GB left none able to open an app (12 Dec 2026). `daily-check` erases its simulator first (fresh Health
  data, as on a new GitHub Mac); `qa-ios` resets the simulator to light mode and makes a small iPhone if none exists.

Two jobs at once (trial from 12 Dec 2026, owner's choice): a second runner, `krok-laptop-2`, on the same laptop and
account, label `krok-mac` too. `bash setup.sh <TOKEN> 2` installs it in `~/actions-runner-2`. Each runner has its own
build folder and gems (`~/krok-ci/DerivedData` and `bundle` for krok-laptop, `DerivedData-2` and `bundle-2` for
krok-laptop-2) and its own simulator (`pick-simulator.sh` makes "iPhone NN Pro (krok-laptop-2)" once). The clean-up of
leftover builds only stops its own runner's. About 5–7 GB more disk. Risk: 8 GB of memory for two builds and two
simulators may make both slower or stall a simulator; compare overlapping runs with single ones. Back to one:
`bash setup.sh --remove 2`, then delete `krok-laptop-2` on GitHub's Runners page.

Three jobs at once: tried and removed (15 Dec 2026). A third runner, `krok-laptop-3`, on the same 8 GB laptop: three
quick builds at once (unit tests plus one screen test, ~5 min alone) all failed. One simulator never opened an app, the
other two took ~30 min and their screen test failed with "does not have a process ID". Two at once is the most this
laptop can do. A third runner needs another Mac (16 GB or more, not the owner's everyday MacBook): the laptop setup
below on that Mac, then `bash setup.sh <TOKEN> 3`. The job scripts already handle any `krok-laptop-N` (own
`DerivedData-N`, gems `bundle-N`, simulator "iPhone NN Pro (krok-laptop-N)"), and a TestFlight build there holds the
App Store Connect key while it runs, so that account should hold no other work keys.

TestFlight builds use the laptop too (owner's choice, 12 Dec 2026, after the risk below was explained) when a laptop
runner is free. `ios-ci`'s check of `main` after a merge goes to GitHub's Macs so the laptop stays free for that merge's TestFlight
build. On the laptop:
- The App Store Connect key is in the job only while it runs: written to `ios/build/AuthKey.p8` and deleted after the
  build (and again by a final step). Signing is done in Apple's cloud, so no signing certificate is stored on the
  laptop, and fastlane's temporary keychain is not created there (it is the owner's own Mac account).
- No Google access: the workflow's Linux job downloads the app's Firebase config and hands it to the Mac.
- If the laptop's build fails or times out, or the laptop drops out mid-job, `upload-github` builds again on GitHub's
  Macs, so a release never depends on the laptop. A laptop that goes offline in the seconds between being picked and
  starting the job leaves the release waiting until it is back (switch `KROK_MAC_RUNNER` off and re-run to move it).
- Risk accepted by the owner: the App Store Connect key works for the whole Apple developer account (shared with
  another app). Code that ran on the laptop earlier (any branch's checks, its gems and Swift packages) could read it
  during a release. If the laptop is lost or anything looks wrong: revoke the key in App Store Connect > Users and
  Access > Integrations, make a new one and update the `ASC_KEY_*` secrets.

Before testing, the laptop job checks that the simulator boots and opens an app within a few minutes, and prints the
screen-lock and sleep state if not (11 Dec 2026: the build took 30 s, then the first test waited 59 minutes). The
test step stops after 40 minutes on any Mac. The laptop must stay awake and logged in with the screen on: a sleeping
display or a system prompt on screen can stall the simulator. A cancelled run can leave its xcodebuild running and holding
the simulator (12 Dec 2026: six were left), so the job stops KROK's leftover builds before and after testing and restarts
the simulator once if it does not open an app.

Security: the repository is public. The laptop runs only workflows from this repository's own branches, GitHub requires
a maintainer's approval before any fork's workflow runs (setting below), and Xcode on the laptop is not signed in to
the Apple developer account (it is shared with another app). The jobs can read what the owner's account can, so the
laptop should hold no other work keys. Agents never approve workflow runs from forks.

Switch it off at once: GitHub > Settings > Secrets and variables > Actions > Variables > `KROK_MAC_RUNNER` > `off`.

### Owner setup (once, ~45 min, mostly waiting for downloads)
On GitHub, in the browser:
1. Health-Sync > Settings > Actions > General > "Approval for running fork pull request workflows from contributors" >
   **Require approval for all external contributors** > Save.
2. github.com/settings/personal-access-tokens/new: name `KROK runner status`, expiration 1 year, Repository access
   **Only select repositories** > Health-Sync, Permissions > Repository > **Administration: Read-only**. Generate, copy.
3. Health-Sync > Settings > Secrets and variables > Actions > New repository secret: `RUNNER_STATUS_TOKEN`, paste.
4. Same page, Variables tab > New repository variable: `KROK_MAC_RUNNER` = `on`.

On the laptop, logged in to your own account (it must be an administrator):
1. Update macOS. App Store > install **Xcode**. Open Xcode once and let it finish. In Xcode > Settings > Accounts,
   remove the Apple developer account if it is there (nothing on this laptop needs it).
2. System Settings > Lock Screen > "Turn display off on power adapter" > **Never**. Keep FileVault on and skip
   automatic login: after a restart, just log in once.
3. GitHub > Health-Sync > Settings > Actions > Runners > New self-hosted runner > macOS. Copy the token from the
   `./config.sh --url ... --token XXXXX` line (valid 1 hour).
4. Terminal:
   `curl -fsSL https://raw.githubusercontent.com/vasylyk8/Health-Sync/main/scripts/mac-runner/setup.sh -o setup.sh && bash setup.sh XXXXX`
   Enter the Mac password when asked. When it says Done, the runner shows as **Idle** on the Runners page.
   Second runner (two jobs at once): a new token from the same page, then the same line ending in `bash setup.sh XXXXX 2`.
5. Leave it plugged in, lid open, logged in, on steady Wi-Fi. In System Settings > Lock Screen set "Turn display off on
   power adapter when inactive" and "Require password after screen saver begins or display is turned off" to Never.
   Logging out or shutting down stops it (checks then go to GitHub's Macs). Builds use most of its memory, so it will be slow to use while one runs.
   After a macOS or Xcode update, tell an agent.

## Rules for agents
- Push iOS work in progress to a **draft** PR; mark it ready once, and only after a passing quick build on the final
  code, with screenshots of every changed screen.
- After it's ready, push only to fix a failed check, with all fixes in one push. Don't push again while Mac checks run
  unless they already failed.
- Watch the PR's checks (PR activity events); no long timers. A job cancelled with "not acquired by Runner" is re-run
  automatically up to twice; after that, re-run it yourself.
- If `app-version` fails, bump `MARKETING_VERSION` in the same PR. If `deploy-params` fails, add the parameter to the
  `.env` block in `scripts/tasks/deploy.sh`.
