# Integrations buildout: kickoff instructions

**Status (14 Dec 2026): all four phases are done.** Applications were sent (`APPLICATIONS.md`), the owner approved the connections design (KROK mockups canvas, "connections" page) and the build order (`README.md` §2). To build an integration, use [`BUILD_PROMPT.md`](BUILD_PROMPT.md), not this file. This file stays as the record of how the buildout was set up. Its sign-off rules (plan OK, "ship it", two audits) were replaced on 15 Dec 2026: `AGENTS.md` and `BUILD_PROMPT.md` win.

Start a new chat with: "Read `docs/integrations/KICKOFF.md` in the Health-Sync repo and follow it." Everything the chat needs is here or linked from here, so nothing depends on an earlier conversation.

You are starting KROK's integrations buildout. KROK is an iPhone app that mirrors Apple Health to a private EU server so the user's own AI assistant (Claude, ChatGPT, Gemini) can answer questions about their training. The owner is non-technical. Follow `AGENTS.md` exactly (plain-language updates, red lines, screen-review rules, draft PRs, "ship it" rules).

## Required reading (before doing anything)
- This repo (`vasylyk8/Health-Sync`, main): `AGENTS.md`, `README.md`, `docs/integrations/README.md` (build order, tracker, §2a foundation, shared checklist, out-of-scope list), `docs/integrations/TEMPLATE.md`, the files of the integrations you touch, `docs/DATA_CONTRACT.md`, `docs/STRAVA.md`, `docs/FINAL_SURGE.md`, `docs/INTERVALS.md`, `docs/plans/PLAN_SERVICES_BUILD_PLAN.md`, `design/mockups/README.md`.
- The owner's private research repo (attach it read-only; ask the owner for its name if it isn't in your session): read `analysis/INTEGRATIONS_BUILD_REFERENCE.md` (the corrections box in §0 overrides the rest) and `healthfit-walkthrough/REPORT.md` with its screenshots. "F" is Freddy (pulls data in from 18 providers, connects to many AI clients); "HF" is HealthFit (pushes Apple Health workouts out to 28 platforms). They are the baseline for how each integration works and how it is presented to users.
- This repo is public: never copy competitor wording, screenshots, user numbers or client IDs into it.

## Outside audits (how they work)
- **Reviews:** until Codex usage returns (owner, 16 Dec 2026), each build is reviewed by a separate agent of the builder's own kind under the "Code Review Rules" in `AGENTS.md` (route: `BUILD_PROMPT.md` §2). After that, Codex (ChatGPT Plus, the owner's plan, not paid API usage) again: comment `@codex review` on the PR. Either way, read the findings, fix what holds up, and note in the PR what you rejected and why.
- Codex can only see this repo. Put any evidence it needs from the private research into the plan in your own words, without competitor wording.
- If Codex hasn't reviewed within about 30 minutes, or the owner's plan limit is hit, run a separate agent of your own kind as the auditor. Give it only the PR, the docs, and the AGENTS.md review rules, not your reasoning. Say which auditor was used.
- Gemini: there is no automatic route on the owner's plan. Skip it unless the owner pastes a Gemini review into the chat.

## Phase 1: applications (finish before anything else)
Step 1 of the build order in `docs/integrations/README.md` lists every provider that needs approval, plus the small workout destinations to ask.
1. Find each provider's official application route (form, portal or email) on their developer site, and what it requires.
2. Draft every application in one document (`docs/integrations/APPLICATIONS.md`; update it rather than starting a new one). The owner sends them from support@2ndopinions.ai; you never send or submit anything.
   - Write each application to get a yes (owner's instruction, 14 Dec 2026): lead with what the provider's members gain and how carefully KROK handles data, keep it short. It still says that members use KROK with their own AI assistant (several providers' terms restrict exactly that, so an approval given without knowing it wouldn't hold), and it never promises what KROK can't keep.
   - It asks only for what the scope file needs.
   - It asks the open questions the scope file lists.
3. Give the owner one short checklist, most-wanted first: for each provider, where to go, what to paste, what to attach.
4. When the owner confirms what was sent, set those scope files and their tracker rows to "Applied" in a docs PR, then ship it yourself (docs only).

## Phase 2: design session (before any integration code)
Show where every integration lives in the app and how each type looks, on the existing KROK mockups canvas. Follow the recipe in `design/mockups/README.md` and never create a new canvas. Cover:
- **Where connections live.** Today Strava, Final Surge and Intervals.icu each have their own sheet. Propose one place for 50+ services: grouped (data in / send workouts to / AI assistants), searchable.
- **One pattern per type:**
  - OAuth sign-in, including a KROK explainer screen before the provider's page (e.g. Garmin's Historical Data switch);
  - pasted key;
  - partner sign-in;
  - push destination with automatic on/off and workout types (Strava's sheet is the model);
  - sending a planned workout to the Apple Watch.
- **States:** not connected, connecting, connected, syncing, needs reconnect, waiting for approval / coming soon, blocked.
- **Sources in answers:** if any screen is affected, how an AI answer shows which source a number came from.

Principles:
- Keep KROK's current look (kit plus real screenshots) and follow Apple's Human Interface Guidelines.
- Keep it simple; aim for the highest connect rate: fewest taps, clear value, honest about what is shared.
- Use F/HF as the reference for what users already understand, not as something to copy.

Wait for the owner's OK on the design before any build uses it.

## Phase 3: the owner reviews the list
Give the owner the integrations list in build order. For each one, give:
- one line on user value;
- effort (S/M/L);
- approval status;
- your recommendation (build / later / drop), optimised for user value and startup growth.

Recommend one order. The owner picks and reorders. Write their decision into the tracker (docs PR, ship it yourself).

## Phase 4: the per-integration prompt (don't build an integration in this chat)
Write `docs/integrations/BUILD_PROMPT.md` and ship it (docs only). The owner pastes "Read `docs/integrations/BUILD_PROMPT.md` and build <integration>" into a fresh chat for each integration. It must make that chat:
1. Read everything in "Required reading", that integration's scope file, the related KROK code, and the provider's official docs and terms.
2. Write a build plan as `docs/integrations/plans/<slug>.md` in a draft PR. Cover:
   - **Technical approach:** F/HF as the baseline, best practice, no over-engineering, reuse of KROK's existing patterns.
   - **Data correctness:** storage, duplicates, source labels.
   - **User experience:** fewest steps, clear wording, conversion.
   - **Design:** KROK's look plus iOS conventions, with a mockup if it's a real design change.
   - **User value and growth impact.**
   - **Ship readiness:** terms and legal, tests, the rollout flag, and the definition of done.
3. Get the outside audit on the plan (see "Outside audits"). Fix what holds up and list what was rejected. Send the owner a short plain summary. Build only after their OK.
4. Build in the same PR, following the shared checklist. Check iPhone changes with `scripts/quick-build.sh` and run the server tests.
5. Get the outside audit on the finished PR, through the same lenses, plus "does it match the approved plan". Fix what holds up.
6. Send the owner the changed screens per `AGENTS.md`. Wait for their OK and their "ship it".
7. Update the scope file's Status and Log, and the tracker.

## Rules
- Build integrations one at a time, in the order the owner approves. The §2a foundation (separate storage per provider, fixed duplicate rules) comes before the first data-in integration.
- Don't ask the owner what you can decide. Ask only about product choices, real costs, irreversible actions or legal approvals.
- Always say what was and wasn't verified.
- When this file or `BUILD_PROMPT.md` turns out to be wrong, fix it in the same PR, so the next chat inherits the fix.
