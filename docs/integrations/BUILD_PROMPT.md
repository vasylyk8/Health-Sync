# Build one integration

The owner starts a fresh chat (Claude, or Gemini in Antigravity) with: "Read AGENTS.md, then docs/integrations/BUILD_PROMPT.md and build <part>." Build that one item or part, nothing else. Everything you need is here or linked from here; nothing depends on an earlier conversation.

KROK is an iPhone app that mirrors Apple Health to a private EU server so the user's own AI assistant (Claude, ChatGPT, Gemini) can answer questions about their training. The owner is non-technical. Follow `AGENTS.md` exactly: plain-language updates, red lines, draft PRs, screen-review rules, shipping rules (no "ship it" needed), when to ask the owner and what counts as "really wrong", and being honest about what was and wasn't checked.

## Handing over to a new chat (owner's rule, 14 Dec 2026)
Whenever the work reaches a point where a new plan is needed, tell the owner plainly and give the exact line to paste into a new chat, in its own block, for example:

> Read AGENTS.md, then docs/integrations/BUILD_PROMPT.md and build Garmin Connect

This applies every time:
- **At the end of a build** (after merge, or when the build stops for good): name the next item in the approved order (README §2) that is ready to start, and give its line. If nothing is ready, say what it's waiting for (e.g. "Garmin: waiting for approval").
- **When you stop at step 0** (a prerequisite is missing): give the line for the prerequisite to build first.
- **When work outside this item turns up** that needs its own plan (a split-off piece, a follow-up the owner approved): give the line for it, with the item name as it appears in README §2 or a short new name.
- **When a provider approval or refusal arrives** (in any chat): say which item is now ready and give its line.
Use the item names from README §2. Never tell the owner to reuse `KICKOFF.md`; that setup is done.

## 0. Before anything: snapshot, clash check, claim
Do these first, in this order (owner, 15 Dec 2026). Claude and Gemini sessions run the same commands, so the owner sees the same thing.
1. **Status snapshot.** Run `scripts/plan-status.sh` and show the owner its output as is (it is written for a phone screen). It reads §2 of `docs/integrations/README.md` and the open pull requests. If it says "in-progress list unavailable", say so.
2. **Clash check for your part.** Run `scripts/plan-status.sh --part "<part>"` with the part's name from §2.
   - ▶️ "can start now": carry on.
   - ⏸ (it waits for a "Needs first" part, shares a "Touches" area with a part being built, or is already being built): **stop.** Tell the owner in one line what it is waiting for, and offer the ▶️ parts from the snapshot, each with its line to paste. Never start a clashing part on your own.
   - "can't see open pull requests": say so and ask the owner before starting.
3. **Is someone already on it?** The check above counts an open PR whose title starts with the part's §2 name. Also look at the open PRs yourself (`gh api "repos/vasylyk8/Health-Sync/pulls?state=open&per_page=100"`): if one already covers this part under another title, skip it, tell the owner in one line which PR has it, and offer the next ▶️ part.
4. **Claim it first.** Your very first change is your own draft PR for the part: commit a stub `docs/integrations/plans/<slug>.md` (title and "plan in progress"), push it and open it as a draft titled with the part's name exactly as in §2, then a colon (for example "Polar: read sessions and sleep"). That title is how other sessions see the part is taken. Everything below happens in that PR.
5. **A clash that shows up mid-build** (another part's PR changes the same core area): the part whose draft PR was opened later waits for the other to merge, then updates from `main` and continues. Otherwise don't update from `main` just to keep current: only on a real conflict, or when you need code that merged since (each update restarts about 40 minutes of Mac checks). Tell the owner in one line.
6. **The plan fixes its own row.** If the plan finds the part's "Needs first" or "Touches" in §2 is wrong, correct it in this PR.

### Is it this item's turn?
- Find the item in the build order (`docs/integrations/README.md` §2, approved by the owner on 14 Dec 2026) and open its scope file (`docs/integrations/<slug>.md`). If the name is ambiguous, pick the closest row and say which.
- Check its prerequisites and stop with a short plain note to the owner if one is missing (and give the line for the prerequisite, see above):
  - Every data-in integration needs the §2a foundation merged first (step 2 #0).
  - Every new connect screen needs the Connections screen (`connections-hub.md`, step 2 #1) merged first.
  - Step 3 items need the provider's approval, plus any written OK on AI use the row names. Check the scope file's Status and Log; if the approval isn't recorded there, ask the owner whether it arrived (don't search their mailbox unless they ask).
- If an earlier item in the order isn't done, say so in one line and carry on: the owner chose this one.

## 1. Required reading
- This repo (main): `AGENTS.md`, `README.md`, `docs/integrations/README.md` (build order, §2a foundation, §3 shared checklist, §4 out of scope), the item's scope file, `docs/integrations/APPLICATIONS.md` (what was promised to the provider), `docs/DATA_CONTRACT.md`, `shared/coverage.json`, `docs/plans/PLAN_SERVICES_BUILD_PLAN.md`, `design/mockups/README.md`, and the existing integration docs it resembles: `docs/STRAVA.md`, `docs/FINAL_SURGE.md`, `docs/INTERVALS.md`.
- The related KROK code: the existing provider of the same kind (OAuth: Intervals.icu; web login: Final Surge; push destination: Strava), the AI tools it touches, and the iPhone screens it changes.
- The provider's official developer docs and terms, read in full (the scope file links them). The scope file's facts were copied from research and may be out of date: the official docs win. Fix the scope file when they disagree.
- The owner's private research repo (attach it read-only; ask the owner for its name if it isn't in your session): `analysis/INTEGRATIONS_BUILD_REFERENCE.md` (the corrections box in §0 overrides the rest) and `healthfit-walkthrough/REPORT.md`. "F" is Freddy (pulls data in from many providers); "HF" is HealthFit (pushes Apple Health workouts out). They are the baseline for how each integration works and is presented.
- The approved design: the KROK mockups canvas, "connections" page (`design/mockups/README.md` has the slug and recipe).
- This repo is public: never copy competitor wording, screenshots, user numbers or client IDs into it. Put what you need in your own words.

## 2. Plan first (draft PR)
Write `docs/integrations/plans/<slug>.md` in your draft PR (opened in step 0). Cover:
- **Technical approach:** F/HF as the baseline, the provider's best practice, KROK's existing patterns reused, no over-engineering. Push or poll, history import, rate limits, edits, deletions, revoked access.
- **Data correctness:** storage (the §2a per-provider area), a field-by-field mapping with units, duplicates and which copy wins, source labels in every AI answer. Nothing lost, double-counted or merged across sources.
- **User experience:** fewest taps, clear wording, honest about what is shared, highest connect rate. Use the approved patterns; the limitation line under the service's name must be true for KROK (write it from the provider's docs).
- **Design:** KROK's look and iOS conventions. If the item needs a screen the approved mockups don't cover (a real design change), mock it up on the existing canvas first (never a new canvas) and wait for the owner's OK.
- **User value and growth impact,** in two or three lines.
- **Ship readiness:** terms and legal (privacy policy, DPIA and Health-sharing text the owner must approve), tests, the rollout flag, and the definition of done (scope file plus the §3 checklist).

Then:
1. **Outside audit of the plan, only when it's needed** (owner, 15 Dec 2026: one outside review per item, not two). Audit the plan for the Foundation, the first item of each new kind (first OAuth pull, first web login, first push destination, and so on), and anything that changes how data is stored, matched or deduplicated. Skip it for an item that copies a pattern KROK already has; say in the PR which pattern it copies. The finished build is always audited (step 4).
   **The auditor route** (used here and in step 4): **until Codex usage returns, don't use Codex** (owner, 16 Dec 2026). Start a separate reviewer of your own kind (Claude session: a fresh subagent; Gemini session: a separate agent) and give it only the PR, the docs it touches and the "Code Review Rules" in `AGENTS.md`, never your reasoning. Ask it for real problems only, most severe first. Post its findings as a PR comment and say which reviewer was used. Fix what holds up; list what you rejected and why in the PR. Once the owner says Codex usage is back: comment `@codex review` instead (it puts 👀 on the PR when it starts and posts within a few minutes), with this reviewer as the fallback if there's no 👀 within 5 minutes or no review 15 minutes after it.
2. **Owner summary.** Send the owner a short plain summary: what users get, what they'll see, anything only the owner can do or decide (with your recommendation). It is information: **carry on building** without waiting. Wait for their OK first only if the plan has a product or design choice (including a screen no approved mockup covers), real cost, legal or privacy text, provider terms (especially on AI use), an irreversible step, or departs from the approved build order or the scope file. Say plainly which of these you're waiting on.

## 3. Build (same PR)
- Follow the §3 shared checklist; copy the items that apply into the PR description and tick them as you go.
- Everything new sits behind its feature flag, off by default.
- Server: `cd firebase/functions && npm ci && npm run lint && npm run typecheck && npm test`.
- iPhone: push to the draft branch and run `scripts/quick-build.sh <branch> [tests]`; fix what it finds there, not in `ios-ci`. Batch iPhone changes into few pushes.
- If the phone reads new or fixed data, bump `dailyVersion` / `hourlyVersion`.
- Add or update each changed screen in `ios/HealthSyncUITests/ScreenshotUITests.swift`.
- Never use real provider credentials in tests or commits; never log tokens or health values.

## 4. Audit the finished PR
When the code is done, do two things at once: start the review (same auditor route as step 2, through the same lenses plus "does it match the plan") and start `scripts/quick-build.sh <branch> [tests]` with the unit tests and the screenshot test of every changed screen. Fix the reviewer's findings that hold up and the quick build's findings in one push; note what you rejected. Mark the PR ready once, and only after a passing quick build on that final code, screenshots included. After that, push only to fix a failed check, all fixes in one push (each push restarts about 40 minutes of Mac checks).

## 5. Owner review and shipping
- Once `ios-ci` has run, save the screenshots with `python3 scripts/ci/review-shots.py <branch>` and send the owner the changed screens only (before and after when useful). Say what screenshots can't show (motion, real Health data, the real provider page).
- If every changed screen matches a mockup the owner already approved, the screenshots are information: don't wait. If a changed screen has no approved mockup, it's a design choice: wait for their OK. No "ship it" is needed: follow "Shipping" in `AGENTS.md` (turn on auto-merge when you mark it ready, or once any needed owner OK is in; confirm the server deploy and smoke test, confirm the TestFlight upload).
- Turning the flag on in production, and anything only the owner can check (OAuth client registration, a real account of the service, their iPhone), go into [`LAUNCH_CHECKLIST.md`](LAUNCH_CHECKLIST.md) as a short list of exact taps (the owner will do all of them together in one final pre-launch pass, not after each build). Report each check as: not tested / tested and failed / checked in CI or the simulator / checked in production.

## 6. Close out
- Update the scope file's Status and Log, its row in `docs/integrations/README.md` §2, and append its pre-launch steps to [`LAUNCH_CHECKLIST.md`](LAUNCH_CHECKLIST.md).
- If this file, the scope file or the README turned out to be wrong, fix it in the same PR so the next chat inherits the fix.
- Tell the owner it's out, then hand over: the next ready item and its exact line (see "Handing over to a new chat").

## Sessions without Claude's tools (Gemini in Antigravity, or any chat missing one)
Some sessions can't see the KROK mockups canvas, the owner's private research repo or open pull requests, or can't run `scripts/quick-build.sh`. If that's you:
- Say in the PR which of these you couldn't see or run. Carry on from the scope file and the provider's official docs (they win anyway).
- Can't see open pull requests: say so and ask the owner before starting (step 0).
- **Never start a part that needs a new screen design** (a new screen, layout or flow beyond a row on the approved Connections pattern): stop and tell the owner in one line. Without the canvas you can't check it against the approved mockups.
- Leave the PR as a draft when the code is done. **A Claude session runs the quick build** (and screenshots) before the PR is marked ready: tell the owner in one line and give the exact line to paste into a Claude chat: "Read AGENTS.md, then docs/integrations/BUILD_PROMPT.md and finish and ship <part> (PR <number>)." The Claude session then does the quick build, marks it ready and turns on auto-merge. Don't mark it ready, merge or update it from `main` yourself, and don't change files outside the part (e.g. regenerating `package-lock.json`).
- Everything else in this file and `AGENTS.md` applies as written.

## Rules
- One integration per chat, in the owner's order. Stay within the item; mention unrelated problems instead of fixing them.
- Don't ask the owner what you can decide. Ask only what `AGENTS.md` ("Working with the owner") leaves to them: design and product choices, turning features on, legal, cost and provider-terms questions, irreversible actions, checks only they can do, and anything really wrong.
- Never send anything to a provider, submit to an app store or AI directory, or turn on a production flag unless the owner names it.
- A tool that changes anything outside KROK (sending a workout) is a write tool: annotations, consent text, the terms of service and the directory listings change first, with the owner's approval.
