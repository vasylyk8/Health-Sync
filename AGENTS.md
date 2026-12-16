# KROK – instructions for AI coding agents (Codex, Claude Code)

KROK mirrors Apple Health to a private EU server so Claude/ChatGPT can answer questions about the owner's training. Repo: `Health-Sync`. Overview: `README.md`. Source of truth for data: `docs/DATA_CONTRACT.md` and `shared/coverage.json`.

**Protect above all:** the correct numbers get from Apple Health to the AI. None lost, none wrong.

## Working with the owner
- The owner is non-technical and cannot review code. Refer to them as they/them.
- Talk in short, plain language. Lead with the result. No code, file names or commit IDs unless asked. Put technical detail in the PR, not the chat.
- Do every technical step yourself (merge, deploy, run workflows, fix CI). Only ask the owner for things only they can do: portal logins, checks on their real iPhone, legal approvals. Give those as a short list of exact taps.
- Recommend one option; don't hand over a menu. Treat their goal as the instruction and their suggested method as a hypothesis. Push back if the evidence says so.
- Decide and ship everything else yourself. The owner is asked only for:
  - design choices (a screen no approved mockup covers, see "Screen changes") and product choices;
  - turning a production flag on, sending anything to a provider, App Store or AI-directory submissions;
  - legal text, real cost, provider terms (especially on AI use), an irreversible action;
  - checks only they can do (their real iPhone, their accounts, portal logins);
  - something really wrong (below).
- **Really wrong** means stop and tell the owner plainly, with your recommendation: checks still red after 2 honest fix attempts; any risk to data correctness (numbers lost, wrong, double-counted or merged across sources); the work turns out much bigger than the plan; a red line would be touched; a production problem.
- If the owner is asking a question or discussing, answer and change nothing.
- Stay within the request. Don't fix unrelated things; mention them.
- If you can't do a step with your tools, say so plainly. Don't skip it or fake it.

## Shipping
No "ship it" is needed (owner, 15 Dec 2026). Once the work is done, checks are green and any owner OK the work needs is in (screenshots without an approved mockup, legal text, the other items under "Working with the owner"): merge it (merge commit), confirm the server deploy and its smoke test pass, confirm the TestFlight upload, then tell the owner it is out. No questions in between. Merging to `main` auto-deploys the server (`firebase/`, `shared/`, `scripts/`) and uploads the app to TestFlight (`ios/`, `shared/`). **Auto-merge** (owner, 16 Dec 2026): right after marking a PR ready, turn on GitHub's auto-merge with a merge commit (`gh api -X PUT repos/vasylyk8/Health-Sync/pulls/<n>/ccr/auto_merge -f merge_method=merge`), so it ships the moment checks are green even if no session is watching. `main` requires the `ready-to-merge` status (`scripts/ci/merge-gate.py`: every check that ran on the PR is green). If the PR still needs an owner OK, turn auto-merge on only once the OK is in. After it merges, still confirm the deploy and TestFlight and tell the owner. Shipping never turns a production flag on: that stays the owner's. If checks stay red, fix them; still red after 2 honest attempts is "really wrong": report. Never ship red.

## Screen changes
The owner is sent every changed iPhone screen before it merges:
- A real design change (new screen, layout or flow): first a mockup on the KROK mockups canvas, and build only after the owner OKs it. Recipe and when to skip it: `design/mockups/README.md`.
- Add or update the screen's screenshot in `ios/HealthSyncUITests/ScreenshotUITests.swift` (light mode, regular iPhone).
- Once `ios-ci` has run on the PR, save the images with `python3 scripts/ci/review-shots.py <branch>` and send the owner the changed screens only (before and after when useful).
- If every changed screen matches a mockup the owner already approved, send the screenshots as information and don't wait. If no approved mockup covers a changed screen, it is a design choice: merge only after the owner OKs those screenshots. Feedback means change, push, and send the new screenshots.
- Screenshots don't show motion, tilt or real Health data; say so when the change depends on those.

## Environment and speed
- The cloud has no Swift/Xcode. GitHub Actions (`ios-ci`, about 25–40 min) is where the app's checks run before merge. Batch iPhone changes into fewer pushes.
- Check iPhone changes yourself before marking the PR ready: push to your draft branch, then `scripts/quick-build.sh <branch> [tests]` builds the app and runs the tests you name (default: all unit tests) on a free laptop runner, else GitHub's Macs (about 5–8 min on the laptop), and saves the full test output and any review screenshots in the sandbox. Check changed screens with the quick check's screenshots before marking a PR ready. Fix what it finds there, not in `ios-ci`. Build on the owner's MacBook only when they ask: it needs their approval each time (`docs/OWNER_MAC_BUILDS.md`).
- Build sessions (Claude or Gemini) start with `docs/integrations/BUILD_PROMPT.md` §0, in order: run `scripts/plan-status.sh` and show the owner its snapshot as is; run `scripts/plan-status.sh --part "<part>"` and, if the part waits (⏸), stop, tell the owner in one line what it waits for and offer the ▶️ parts (never start a clashing part on your own; if it can't see open pull requests, say so and ask the owner); skip any part that already has an open PR; then open your own draft PR for the part, titled with its §2 name and a colon, as your very first change. Claude and Gemini sessions follow the same rules; a session missing a tool uses that file's "When a tool is missing" fallbacks.
- Open every PR as a draft (drafts run no Mac checks) and keep pushing there until the work is done. Mark it ready once, and only after a passing quick build on the final code, with screenshots of every changed screen. After that, push again only to fix a failed check, with all fixes in one push: each push restarts about 40 minutes of Mac checks and cancels the running ones. Don't update a PR from `main` just to keep it current: nothing requires it, and it restarts every Mac check. Update only when GitHub reports a conflict, or when the PR needs code that merged since (owner, 15 Dec 2026). Auto-merge ships it as soon as checks are green (see "Shipping").
- Review of a build: **until Codex usage returns, no `@codex review`** (owner, 16 Dec 2026). When you start the quick build, start a separate reviewer of your own kind (a fresh subagent or separate agent of the same AI) that sees only the PR diff, the docs it touches and the Code Review Rules below, not your reasoning. Post its findings as a PR comment, then fix them and the quick build's in one push before marking it ready; list what you rejected and why (`docs/integrations/BUILD_PROMPT.md` §2).
- Server: `cd firebase/functions && npm ci && npm run lint && npm run typecheck && npm test`. Run the relevant tests before pushing; CI runs the rest. Ask the server a question locally: `npx tsx scripts/local-probe.ts` (see `docs/SYNTHETIC_TESTING.md`).
- Known random UI-test failures (re-run once, don't investigate first): `testLaunchPerformance`, and any screen test failing with a simulator launch or quit error ("Failed to launch", "Failed to terminate", "does not have a process ID") while both laptop runners are busy: two simulators on the 8 GB laptop (15 Dec 2026). Any other repeat failure is a real bug: fix it.
- `workflow_dispatch` only works for workflows that exist on `main`.

## Red lines
- Never delete or purge accounts or data: real users, the synthetic monitor, or the reviewer account (`krok-reviewer-directory`). Actions hold production access. Never run `purge-all` in run mode.
- No App Store or AI-directory submission (`appstore-submit` with `submit=true`, listing uploads) unless the owner names it.
- Never put health values, routes, tokens or secrets in logs, analytics, commits or public pages. Public contact is `support@2ndopinions.ai` only; no personal address or email.
- The Apple developer account is shared with another app (Sniped). Never touch its certificates, keys or Services ID.

## Debugging production
Read-only tools only: the `ingest-notes` workflow, the `diag` task (via `bootstrap`), and `mcp-probe`. Past dead ends are in `docs/HANDOFF_DAILY_DATA_BUG.md`; don't retry them.

## Being honest about checks
Say which of these applies: not tested / tested and failed / checked on the owner's Mac (simulator) / checked in CI or the simulator / checked in production. Simulator results never prove phone behavior or speed. Always say what was not verified.

## Data rules that have bitten before
- If the phone reads new or fixed data, bump `dailyVersion` / `hourlyVersion` (`ios/HealthSync/Sync/SyncEngine.swift`) so installed apps re-read history once.
- HealthKit statistics come back empty for older years. Fill from raw samples, never replace what statistics return.
- The Watch wins over the iPhone for steps, distance and energy. Never add readings from different sources together.

## Code Review Rules
Used by the build's reviewer: a separate agent of the builder's kind until Codex usage returns (owner, 16 Dec 2026), then Codex again (the owner's outside auditor). Report only real problems, most severe first, and say which of these each one breaks:
1. Data correctness: numbers from Apple Health or a provider arrive unchanged; nothing lost, double-counted or merged across sources; every value keeps its source (`docs/DATA_CONTRACT.md`, `docs/integrations/README.md` §2a).
2. Safety and red lines above; provider terms (especially on AI use); privacy-policy promises (`docs/legal/`); no secrets or health values in code, logs or docs.
3. Integration PRs (plans in `docs/integrations/plans/`, and builds): matches the integration's scope file and the approved plan; follows the shared checklist (`docs/integrations/README.md` §3); simplest approach that works (no over-engineering); easy, clear, high-conversion user flow; KROK's look and iOS conventions; real user value.
4. Bugs, missing tests, and docs that now disagree with the code.

## This file
Don't edit `AGENTS.md`, `CLAUDE.md` or agent settings unless the owner asks. If docs and code disagree, the code and the latest merged PR win; fix the doc.
