# Plan: Connections screen and new home

Scope file: [`../connections-hub.md`](../connections-hub.md). Build order: step 2 #1 (README §2). Status: approved by the owner 14 Dec 2026 (all three decisions as recommended); building.

## What users get
- A home screen that leads with their AI: "Your AI" is the main button, a "Try asking" card gives a ready question to copy into it, and the sync state shrinks to a green dot and "Up to date" beside the KROK logo once the first sync is done.
- One "Connections" screen listing every service KROK connects to or plans to: what is on, what they can connect today, and a one-tap "Request" on the rest so the owner sees which service people want next.
- Nothing about the data changes. Today's Strava, Final Surge, Intervals.icu and AI setup sheets open from the new screens exactly as they do now.

## Technical approach
App screens plus one small server change (a flag and a few analytics names). No provider, no new data, no new AI tools.

**Reused, unchanged:** `SetupSheet` (Claude, ChatGPT, Gemini), `StravaSheet`, `FinalSurgeSheet`, `IntervalsSheet`, the status calls that feed them (`model.strava`, `finalSurge`, `intervals`, `status.setUp`), the `*Offered` rules, the sync progress view and `HeroMetricView`.

**New on the phone (`ios/HealthSync/Views/`):**
- `ServiceCatalog.swift`: one static list of services. Each entry: id (slug), name, section (AI, Data in, Data out), logo asset or none, and how it is reached (`builtIn(sheet)` or `notYet`). Every later integration changes its entry from `notYet` to `builtIn` and adds its sheet; nothing else. A static list is enough: a service can only become connectable with a new app version (its sheet is native code), so a server-driven list would add moving parts for no gain.
- `ConnectionsView.swift`: the Connections sheet (sections Connected, AI assistants, Data in, Data out), one `ConnectionRow` per service: logo, name, optional grey line under the name, one control on the right.
- `HomeView` changes inside `ConnectView.swift`: the new top bar dot, the Try asking card, the Your AI button and the Connections button replace the assistant pills and the service chips **only when the flag is on**; with the flag off Home is exactly today's.
- `YourAISheet` (the AI section of Connections on its own, opened by "Your AI") and `TryAskingView` (grouped questions with Copy).

**Row states** (scope: "Every state"), all derived from data the app already has:

| State | When | Line under the name | Control |
|---|---|---|---|
| Connected | AI set up; service `connected` and status ok | the service's short role (e.g. "Brings in your plan", "Sends your workouts") | "On" with green dot; opens its sheet |
| Syncing | Intervals.icu or Final Surge `status == "syncing"`; Strava uploads waiting | "Importing your plan" | small spinner; opens its sheet |
| Needs you | `needsReconnect`, or Strava's waiting question | "Sign in again" / "A question is waiting" | orange mark; opens its sheet |
| Connecting | between tapping Connect and the server's answer (the sheet already shows this; the row mirrors it) | "Connecting…" | spinner |
| Not connected | built and offered | limitation line if the service has one (see below) | "Connect"; opens its sheet |
| Not yet in KROK | `notYet`, or built but its flag is off for this account | none | "Request" → "Requested ✓" |
| Not available | reserved for a service KROK has decided not to offer | the reason | none |

"Not available" ships as a state in code but no service uses it now: the only candidates (Oura, WHOOP) are still being decided by the providers, and naming a provider's refusal in the app is a claim KROK shouldn't make until it is final and in writing.

**Apple Health** is the first Connected row, "Always on", no control.

**Counts on Home:** "N on" = connected data services plus Apple Health (not AIs; those are on the Your AI button). If anything needs the person (reconnect, Strava question), the Connections button shows an orange mark and "1 needs you" instead, so today's orange chip warning is not lost.

**Try asking:** a fixed list of questions, each tied to tools that exist today (recovery, workout splits/zones/drift, best efforts, training load, race readiness, plan vs actual). The plan question is shown only when a plan service is connected and the race question only when a race goal exists, so we never suggest a question KROK can't answer. Home shows one question at a time ("1 of 6 ›" opens the full list). "Copy" puts the text on the clipboard; "Open <AI>" opens the connected assistant's web address (claude.ai, chatgpt.com, gemini.google.com), which iOS hands to the installed app. The "Put tomorrow's workout on my Apple Watch" question from the mockup is left out until that feature exists.

**Logos:** official logos only for services KROK actually connects to today (Apple Health per Apple's HealthKit guidelines, Strava per its brand guidelines, Final Surge and Intervals.icu per theirs, Claude/ChatGPT/Gemini per theirs). "Not yet" rows get a neutral tile with the service's first letter. Showing another company's logo next to a feature that doesn't exist reads as a partnership KROK doesn't have, and several providers' brand rules require approval first. Each later build swaps in the real logo when it ships (its scope file already says so).

**Feature flag:** `CONNECTIONS_ENABLED` (default `false`) and `CONNECTIONS_TESTERS` in `scripts/tasks/deploy.sh`, same pattern as `INSIGHTS_ENABLED`. The server returns `connections: { offered }` in the status call; the app shows the new Home only when it is true. The flag only switches screens; no connection or sync depends on it. The review account follows the flag like everyone else; the synthetic monitor has no app.

**Push or poll, history, rate limits, edits, deletions, revoked access:** none (no provider). Revoked access is shown through the existing statuses (Needs you).

## Data correctness
Nothing is read, stored or sent. The screens only display statuses the app already fetches. No `dailyVersion` / `hourlyVersion` bump. No AI tool or description changes.

## Analytics (owner's "which service next" signal)
Through the existing button-tap event (`action_tapped`), already shown in KROK Analytics → `usage_patterns` → buttons used. New names, added to the server's fixed list in `firebase/functions/src/analytics/contract.ts`:
- `request_<slug>` for each "Request" tap (service name and a count only; no health data, nothing typed). The app remembers the tap on the phone so the button stays "Requested ✓" and one person's taps don't inflate the count.
- `connections_open`, `your_ai_open`, `try_asking_open`, `try_asking_copy`, `try_asking_open_ai`, and per-service row taps for built services (`connection_<slug>`).
- Screens: `connections`, `your_ai`, `try_asking`.
The server ships these names before the app sends them (the server deploys first on merge, and the app queues events it can't send).

## User experience
- Home, flag on: the sync state beside the logo follows the same rules as today's status lines (`SyncStatus.lines`): a green dot and "Up to date" only when the last check found everything visible to the AI; a grey dot and "Checking…" while a check runs; an orange dot and "Not up to date" when the last check failed or there is a sync issue. Tapping it shows today's full status text. Anything that needs the person stays as a line under the number, unchanged from today: the sync issue warning, the "Past 30 days" history-access line with its button, and the "no data" message. During the first sync, today's progress lines stay where they are until it finishes. the big number; Try asking card (only once an AI is connected; before that the space goes to the number and "Your AI" reads "Connect your AI"); "Your AI" black button with the connected AI's logo and name, "+ Add another"; "Connections" glass button with up to three small logos and "N on".
- Connections: one scrolling list, no search (owner, canvas comment), all services listed (no "All services" button). Rows are glass cards. Each line fits on one line (owner, canvas comment): long names truncate, the control never wraps.
- Tapping a built service opens its existing sheet on top; closing it returns to Connections with the row updated.
- VoiceOver reads each row as "Strava, on" / "Garmin Connect, not in KROK yet, Request". Large text sizes: rows grow, the control moves under the name.

**Limitation lines (must be true for KROK):** only built services get one, written from what KROK does today: Intervals.icu "Brings in your planned workouts", Final Surge "Brings in your planned workouts", Strava "Sends your finished workouts". "Not yet" rows show none (scope file: write those when each service is built). This drops the provider lines on the mockup's "Notify me" rows (e.g. "Keeps only your last 7 days"): they describe other apps' experience and may not be true for KROK.

## Design
Matches the approved mockups (canvas "Connections (all services)" page, Home C revised, Connections, States, Try asking). Liquid Glass on iOS 26 (`.glassEffect` on cards and the Connections button), the closest system material on iOS 17–25. KROK's fonts, colours and spacing from `Theme.swift`. One change from the mockup: "Notify me" becomes "Request" (see decisions). No new mockup needed: that is a wording change.

## User value and growth
Today the home screen gives equal weight to three assistant pills and three service chips; the new one leads with the user's own AI and a question to ask it, which is the activation step (first AI question) the funnel measures. Every later integration only adds a row, and the Request counts tell the owner which application to chase next.

## Ship readiness
- **Terms and legal:** no new data, so no privacy policy, DPIA or Health-sharing change. Request taps are product analytics under the existing analytics notice (service name and count only).
- **App Review risk (stated plainly):** Apple's completeness rule (guideline 2.1) has been used to reject apps that show features "coming soon", and naming other companies' services can be read as implying a partnership. Mitigation built in: the rows are framed as a request vote ("Request"), not as features that exist; no logos for those services; no promise of a date. Not verified with Apple; if a reviewer objects, the fallback is to hide the "not yet" rows for the review account with one flag.
- **Tests:** unit tests for the row-state mapping (each status → state, count and "needs you"), the top-bar sync state (up to date, checking, failed, sync issue), the catalog (every slug unique, matches the analytics list), and which Try asking questions show. Server: contract test for the new action and screen names, status test for `connections.offered`. UI screenshots added to `ScreenshotUITests.swift`: new Home (no AI yet; AI connected and up to date; first sync running), Connections (mixed states), Your AI, Try asking. Existing UI tests for the AI setup flows and the Strava/Final Surge/Intervals sheets run with the flag both off and on.
- **Definition of done:** scope file's (the three sheets open from Connections unchanged; Home's AI setup flows still work; a service with its flag off isn't connectable) plus the §3 items that apply: screenshots added and OK'd by the owner, flag off by default, Status and Log updated.
- **Not covered here:** Liquid Glass on a real iPhone (screenshots are simulator), the Open <AI> hand-off to installed apps (needs a real phone), turning the flag on (owner says when).

## §3 checklist items that apply
- [ ] Mockup approved (done 14 Dec 2026) and screens built from it.
- [ ] Screenshots in `ScreenshotUITests.swift`; owner OKs them before merge.
- [ ] Feature flag `CONNECTIONS_ENABLED`, off by default; it switches screens only, no sync depends on it.
- [ ] Analytics names added to the server's fixed list; no health values.
- [ ] Integration file Status and Log; README §2 row.
All other §3 items (credentials, sync, data contract, AI tools, reviewer data, legal) don't apply: no provider and no data.

## Decisions for the owner (with recommendation)
1. **"Notify me" → "Request".** Recommend "Request" (then "Requested ✓"), counted anonymously, no notification promised. "Notify me" promises a message KROK can't send today (push is off, and it would need a per-person list of wanted services stored on the server). When a service ships its row simply turns into "Connect".
2. **Logos only for services KROK connects to today; a letter tile for the rest.** Recommended for brand and App Review reasons above.
3. **No grey line under "not yet" rows** until each service is built (the scope file's rule; differs from the mockup).

## Audit
Codex (outside auditor), 14 Dec 2026, one finding, accepted: the first draft collapsed the sync state into a green "Up to date" without saying what happens when a later sync fails or history access is limited. Fixed: the dot follows today's status rules (green, checking, orange on failure) and the warnings and the history-access button stay on Home. Nothing rejected.

## Log
- 14 Dec 2026: plan written; Codex audit (one finding, fixed). Owner OK on the plan and all three decisions.
- 14 Dec 2026: built behind `CONNECTIONS_ENABLED`. Differences from the plan, decided at build time:
  - Logos: the built services also show a letter tile for now (Apple Health a heart). Each brand's rules for showing its logo in another app still have to be read; the tile is one line to swap (`ServiceTile`).
  - "Connecting…": shown only in the service's own sheet, which covers the row while it connects; the row then shows "Importing your plan" or "On".
  - The sync badge uses today's words: "Up to date", "Checking…", "Waiting to sync" (not "Not up to date").
