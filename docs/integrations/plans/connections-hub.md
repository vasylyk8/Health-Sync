# Plan: Connections screen and new home

Scope file: [`../connections-hub.md`](../connections-hub.md). Build order: step 2 #1 (README §2). Status: approved by the owner 14 Dec 2026 (all three decisions as recommended); building. Home redesigned after the first screenshots (owner picked Option A refined and its states on the canvas, 14 Dec 2026), and the question picker added to this build at the owner's request.

## What users get
- A calmer home screen (owner's pick, canvas page "Home A: refined + states"): one small status line under the KROK logo that rotates through the sync state and a few facts; a big, bold question picked for this person to ask their AI, with a copy icon; one black button that opens their AI; and a quieter Connections button under it.
- Questions that fit the person: each one only shows when their own data and connections can answer it, and the ones about something that just happened (this morning's run, a plan week that ended, a race coming up) come first.
- One "Connections" screen listing every service KROK connects to or plans to: what is on, what they can connect today, and a one-tap "Request" on the rest so the owner sees which service people want next.
- Nothing about the data changes. Today's Strava, Final Surge, Intervals.icu and AI setup sheets open from the new screens exactly as they do now.

## Technical approach
App screens plus one small server change (a flag and a few analytics names). No provider, no new data, no new AI tools.

**Reused, unchanged:** `SetupSheet` (Claude, ChatGPT, Gemini), `StravaSheet`, `FinalSurgeSheet`, `IntervalsSheet`, the status calls that feed them (`model.strava`, `finalSurge`, `intervals`, `status.setUp`), the `*Offered` rules, the sync progress view and `HeroMetricView`.

**New on the phone (`ios/HealthSync/Views/`):**
- `ServiceCatalog.swift`: one static list of services. Each entry: id (slug), name, section (AI, Data in, Data out), logo asset or none, and how it is reached (`builtIn(sheet)` or `notYet`). Every later integration changes its entry from `notYet` to `builtIn` and adds its sheet; nothing else. A static list is enough: a service can only become connectable with a new app version (its sheet is native code), so a server-driven list would add moving parts for no gain.
- `ConnectionsView.swift`: the Connections sheet (groups AI assistants, Data in, Data out; what is on first in each), one `ConnectionRow` per service: logo, name, optional grey line under the name, one control on the right.
- `HomeView` changes inside `ConnectView.swift`: the status line, the question and one button (see "Home") replace the assistant pills and the service chips **only when the flag is on**; with the flag off Home is exactly today's.
- `YourAISheet` (the AI section of Connections on its own, opened by "Connect your AI").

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

**Apple Health** is the first Data in row, "On" with the green dot, no control.

**Counts on Home:** "N on" = Apple Health, the AIs set up and the connected services. If anything needs the person (reconnect, Strava question), the Connections button shows an orange mark and "1 needs you" instead, so today's orange chip warning is not lost.

**Try asking:** see "Try asking: the question picker" below (replaces the first build's fixed list of six).

**Logos:** official logos only for services KROK actually connects to today (Apple Health per Apple's HealthKit guidelines, Strava per its brand guidelines, Final Surge and Intervals.icu per theirs, Claude/ChatGPT/Gemini per theirs). "Not yet" rows get a neutral tile with the service's first letter. Showing another company's logo next to a feature that doesn't exist reads as a partnership KROK doesn't have, and several providers' brand rules require approval first. Each later build swaps in the real logo when it ships (its scope file already says so).

**Feature flag:** `CONNECTIONS_ENABLED` (default `false`) and `CONNECTIONS_TESTERS` in `scripts/tasks/deploy.sh`, same pattern as `INSIGHTS_ENABLED`. The server returns `connections: { offered }` in the status call; the app shows the new Home only when it is true. The flag only switches screens; no connection or sync depends on it. The review account follows the flag like everyone else; the synthetic monitor has no app.

**Push or poll, history, rate limits, edits, deletions, revoked access:** none (no provider). Revoked access is shown through the existing statuses (Needs you).

## Home (approved: canvas "Home A: refined + states", then "Home B: one button + Connections groups", 14 Dec 2026, then "Home C: the question, copy and logos", 15 Dec 2026)
Flag on only; with the flag off Home is exactly today's.
- **Status line** under the logo, one line, small grey text, no dots. While nothing needs the person it rotates every few seconds: today's sync wording (`SyncStatus.lines`: "Up to date · checked 2 min ago", "Checking…"), then the facts the big number used to cycle through (`HeroMetrics`: days of history, workouts, …). During the first sync it shows the progress line instead and "keep KROK open". Anything that needs the person stops the rotation and stays in orange until fixed, during the first sync too: a sync issue or failed check ("Waiting to sync"), limited history access (tap opens the steps, as today), no data, or a service that needs the person (tap opens Connections). Tapping a plain status shows the full status text, as today. Nothing that today's Home warns about is lost.
- **Prompt (the hero, Home C):** label "TRY ASKING" (any number of AIs), "SOON YOU CAN ASK YOUR AI" (none yet, no copy button). The prompt in 34 pt bold; under it, on one line, a white "Copy prompt" button and the small dots; swipe sideways for the next prompt. The race medal, when a race edition is live, takes this spot as it does today.
- **One button** (Home B): no AI set up → black "Connect your AI", which opens Connections (AI assistants are its first group) and finishes onboarding. From the first AI on → the white Connections button instead, for good (back to black only if every AI is disconnected). No AI buttons on Home.
- **Opening the AI (Home C):** after "Copy prompt" is tapped, the button turns into "Open Claude ↗" (two or three AIs: "Open Claude ↗ ChatGPT ↗ Gemini ↗", fixed order, the dots hidden), all in the same bold text; no "Copied" text on screen (VoiceOver says it). It stays until the person swipes to another prompt. The copied prompt stays on screen: Home re-picks the order only on a new day or a new workout, never on a refresh or on coming back from the AI. Opening an AI opens its new-chat web address (claude.ai/new, chatgpt.com, gemini.google.com/app), which iOS hands to the installed app.
- **Connections button:** small tiles of what is on (Apple Health, the AIs, the services) and "N on" counting all of them; "1 needs you" with an orange dot when something needs the person.
- **Pull to refresh:** no spinner under the status line. Pulling past a short distance starts the check; the status line's dot turns into a small spinner with "Checking for new data…" until it finishes, then the line starts again from "Up to date · checked just now". The classic Home (flag off) keeps the system spinner.
- Removed from the first build: the sync dot beside the logo, the Try asking card with Copy/Open buttons and the "1 of 6" list, and the "Your AI" card. Removed in Home B: the AI buttons and the AI-only list.

**Connections (Home B):** no "Connected" group. Three groups: AI assistants, Data in, Data out. In each, what is on comes first with the green dot and "On" (Apple Health is always on, at the top of Data in, and says "On" like the rest), then what can be connected now, then "Request"; catalog order within each.

**Text styles (owner: consistent, not fragmented):** every screen uses four sizes in regular or semibold: title 28 (screen and sheet titles), body 17 (names; semibold for buttons), small 15 (values, explanations, small buttons), caption 13 (status line, grey line under a row, section labels in capitals). Text is Theme.ink or Theme.muted; orange or red only for a warning. Exceptions: the Home prompt (34, Home C) and, as artwork, the Welcome tagline and the big numbers on the medal and the metric. Internal-only screens (diagnostics, speed test) are left as they are.

## Try asking: the question picker
The owner's priority: the questions must be relevant and useful for this person's data and connections. Runs entirely on the phone; nothing new is sent anywhere.
1. **Library** (`shared/try-asking.json`, bundled in the app and read by the server's tests). Each question has an id, its text, what it needs (`needs`: all of; `needsAny`: one of) and the KROK tool calls that answer it (`checks`). Needs: `workouts`, `runs`, `rides`, `swims`, `gps`, `sleep`, `hrv`, `plan` (Final Surge or Intervals.icu connected), `race` (race goal set). About 15 questions to start; more are added over time by editing the file.
2. **Filter:** a question only shows when its needs are met. What the phone already knows: the sync totals (`SyncStatsSnapshot`: sleep minutes, HRV days, GPS points, cycling and swim distance), the workout types in Apple Health over the last 90 days (one local HealthKit read), the connections, and the race goal.
3. **Order:** "right now" questions first, then the rest rotated by day so Home doesn't repeat:
   - a workout that ended in the last 24 hours → "Break down today's run: splits, heart rate zones and drift." (run, ride, swim or other, today or yesterday);
   - a race within 8 weeks with a goal set → the race question;
   - plan connected and it's Sunday or Monday → the plan-vs-actual question.
   A question the person already copied moves to the back, "right now" ones included. The picker re-reads Apple Health after every finished check, so a workout recorded while KROK was in the background counts.
4. **Quality checks:** a server test runs every library question's tool calls on the synthetic dataset through the real MCP endpoint and fails if any errors or returns nothing, so a question KROK can't answer can't ship. Copy taps are counted per question (`try_asking_copy` plus the question id, never the text or any data) so weak questions can be rewritten or retired.
5. **Later (not this build):** more "right now" rules (a poor night against the person's usual, a big jump in load, a new best effort) once v1's copy counts show what people use.

## Data correctness
Nothing is read, stored or sent. The screens only display statuses the app already fetches. No `dailyVersion` / `hourlyVersion` bump. No AI tool or description changes.

## Analytics (owner's "which service next" signal)
Through the existing button-tap event (`action_tapped`), already shown in KROK Analytics → `usage_patterns` → buttons used. New names, added to the server's fixed list in `firebase/functions/src/analytics/contract.ts`:
- `request_<slug>` for each "Request" tap (service name and a count only; no health data, nothing typed). The app remembers the tap on the phone so the button stays "Requested ✓" and one person's taps don't inflate the count.
- `connect_your_ai` (Home's black button), `connections_open`, `try_asking_copy`, `ask_<question id>` (which question was copied), `open_ai_<claude|chatgpt|gemini>` (the link after copying), `sync_state`, and per-service row taps for built services (`connection_<slug>`). Pulls to refresh are already counted as syncs started by "pull". `your_ai_open` and the `your_ai` screen stay on the list for older app versions.
- **The connecting funnel, the same for every built service and every AI** (owner: "how many clicked each integration, and how many completed it"): tapped (`connection_<slug>`, `assistant_<ai>`), started (`started_<id>`: the sign-in page opened, the login was sent, or Allow was tapped for an AI), finished (`connected_<id>`: the app first saw it connected in the server's answer, so a connection finished in a browser counts too). `connected_` is counted once per connection: connections already on when the app is updated aren't counted, and connecting again after a disconnect counts again. Each shows in `usage_patterns` with the number of taps and of different people. A later integration gets all three by adding its id to `BUILT_SERVICES` and calling `reportStarted`.
- Screens: `connections`.
The server ships these names before the app sends them (the server deploys first on merge, and the app queues events it can't send).

## User experience
- Home, flag on: see "Home" above (the first build's sync dot beside the logo and the card layout were replaced after the owner's review).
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

Codex, 14 Dec 2026, on the redesigned Home and the question picker: five findings, all accepted and fixed.
1. A sync that stopped (or limited history) during the first sync was hidden behind the progress line: warnings now come first.
2. The picker only re-read Apple Health on opening Home or after the first sync: it now re-reads after every finished check.
3. The plan questions were checked on empty dates: the test now uses the sample plan's week and requires planned workouts and a matched day.
4. The "right now" run question asked for splits and drift, which a workout entered by hand can't answer: it now asks for a comparison with usual runs, answerable from the summary.
5. A copied "right now" question stayed first: copied questions now move back whatever their kind.

## Log
- 14 Dec 2026: plan written; Codex audit (one finding, fixed). Owner OK on the plan and all three decisions.
- 14 Dec 2026: built behind `CONNECTIONS_ENABLED`. Differences from the plan, decided at build time:
  - Logos: the built services also show a letter tile for now (Apple Health a heart). Each brand's rules for showing its logo in another app still have to be read; the tile is one line to swap (`ServiceTile`).
  - "Connecting…": shown only in the service's own sheet, which covers the row while it connects; the row then shows "Importing your plan" or "On".
  - The sync badge uses today's words: "Up to date", "Checking…", "Waiting to sync" (not "Not up to date").
- 14 Dec 2026: owner found the built Home too busy; five options on the canvas; owner chose Option A, refined it in comments (no dots on the status line; no icon on the AI button; logos on Connections; two or three AIs as one-tap buttons, fixed order) and approved it with its states. Owner asked for the question picker to be part of this build: section "Try asking: the question picker".
- 14 Dec 2026: owner asked for one button on Home, Connections grouped by type with what is on first, the refresh spinner on the status line, consistent text styles and a full connecting funnel in analytics; approved on the canvas ("Home B"), with Apple Health saying "On".
- 15 Dec 2026: owner asked for a bigger prompt, a copy button that belongs to it, no "Copied" text, the copied prompt staying put, quieter AI links and real logos; approved on the canvas ("Home C", option A with text links: "Open Claude ↗ ChatGPT ↗ Gemini ↗"). Logos: the owner chose to show them now (15 Dec 2026) although OpenAI and Google ask for permission first and Anthropic's and Intervals.icu's rules don't clearly allow it; if a company or App Review objects, its tile goes back to the letter (one line in `Service.tile` / `AIProvider.tile`). The AIs and the built services (Strava, Final Surge, Intervals.icu) show their logo mark in the same white tile, one size per place; services not built yet keep the letter.
