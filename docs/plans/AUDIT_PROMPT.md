# Audit request: adding Intervals.icu and TrainingPeaks training plans to KROK

> Historical: this prompt audited plan v1. Plan v2 (docs/plans/PLAN_SERVICES_BUILD_PLAN.md) takes in the audit results.

You are a senior engineer and product-risk reviewer. Please audit the build plan below **before any code is written**. Be blunt. I want the problems, not praise.

## Context
- **KROK** is an iPhone app plus an EU server (Firebase, europe-west1, TypeScript Cloud Functions, Firestore, Cloud KMS). It mirrors a person's Apple Health data (workouts, heart rate, GPS, sleep, HRV and more) to their private server account. Claude and ChatGPT read it through KROK's MCP server (OAuth; read-only tools such as `get_workouts`, `workout_splits`, `workout_hr_zones`, `get_training_load`, `assess_race_readiness`).
- The top rule: the correct numbers get from Apple Health to the AI, none lost and none wrong. The AI must never be shown a guess as a fact. Ambiguity is returned as `unresolved` with a note.
- The owner is non-technical and solo. Development is done by AI coding agents. The app compiles only in GitHub Actions (no Xcode in the dev environment). The dev sandbox cannot reach trainingpeaks.com or intervals.icu; production and GitHub Actions can.
- **Already live: Final Surge.** Final Surge has no public API, so KROK uses the JSON API behind Final Surge's own website, with the user's email and password (KMS-encrypted, bound to the user, decryptable only by a dedicated sync identity). It syncs every 3 hours (first import 365 days back and 42 ahead; then 7 back and 28 ahead). It stores each planned workout's raw JSON whole, with a hash, the first time it was seen, and the last 3 versions after coach edits. All data lives under `users/{uid}`, so account deletion removes it. It is behind a feature flag and has an alert. The owner knowingly accepted the terms-of-service risk and asked Final Surge for partner access in parallel.
- Three AI tools read the plan: `get_planned_workouts`, `compare_plan_to_actual` (matches by calendar day and sport; several candidates are `unresolved`) and `compare_workout_intervals` (pairs plan steps with the Apple Watch's recorded intervals). Their names, descriptions and inputs are deliberately service-neutral ("the training-plan service the user connected (currently Final Surge)"). This matters because ChatGPT freezes one tool list per approved app version, and changing descriptions means another OpenAI review.
- The Apple developer account is shared with another app. App Review uses a reviewer account with sample data. Nothing may log health values, tokens or passwords.

## What I want from you
1. **Blocking issues:** anything that would lose or corrupt plan data, show the AI wrong numbers, leak credentials, or break Final Surge.
2. **Security review** of the Intervals.icu OAuth flow (state, redirect back to the app, token storage, revocation) and of storing TrainingPeaks passwords.
3. **Risk judgement** on the unofficial TrainingPeaks login, now that Garmin owns TrainingPeaks and is actively cutting off unapproved data access. Is the go/no-go rule enough? What would you add or do differently, including not doing it at all?
4. **Data-model review:** storage keys, multi-service duplicates, per-source coverage, % targets vs absolute values, time zones and calendar days, coach edits and deletions.
5. **Product review:** is KROK's value clear for Intervals.icu users, now that Intervals.icu has its own official Claude/ChatGPT connector? Is "several services at once" the right call?
6. **Gaps in testing and rollout**, and anything that is unverified but treated as fact.
7. Answer the open questions at the end.

Please reply with: (a) blocking issues, (b) important but not blocking, (c) nice-to-have, (d) answers to the open questions, (e) a revised phase order if you'd change it. Flag where you are unsure rather than guessing, and say which claims you checked against primary sources (API docs, terms) and which you didn't.

---

# Build plan: Intervals.icu and TrainingPeaks training plans

Status: proposal, not built. Written 10 Dec 2026. Owner decisions are marked **(owner)**.

## Goal
Let a KROK user connect **Intervals.icu** and/or **TrainingPeaks** (as well as Final Surge) so their AI assistant can read the workouts their coach planned and compare them with what Apple Health recorded. The existing tools stay the same: `get_planned_workouts`, `compare_plan_to_actual`, `compare_workout_intervals`.

## Decisions already made
- **(owner)** Build both. TrainingPeaks goes first through the same **unofficial login** approach as Final Surge, and the owner applies for TrainingPeaks partner access at the same time. When partner access is granted, KROK moves to the official OAuth API.
- **(owner)** A user can connect **several plan services at once**. Plans are shown together and each carries its `source`.
- **(owner)** No test accounts with a coach's plan exist yet. Real-data checks wait until the owner creates them (Phase 0).
- Intervals.icu uses its **official OAuth API** (it is open to commercial apps, needs no approval, and is free).

## What the research found (sources at the end)

### Intervals.icu
- Size: says 160,000+ athletes (undated, self-reported). It said 100,000+ in 2024.
- API: public and free; its API terms (effective 23 Oct 2025) are reported to allow "any lawful purpose, including commercial use". OAuth 2.0 scopes include `CALENDAR:READ`, `ACTIVITY:READ`, `WELLNESS:READ` and `SETTINGS:READ`. The owner registers the app while logged in to Intervals.icu (`intervals.icu/oauth/apply`, or the Settings page in newer posts). Redirect URIs must match exactly; no wildcards. Reported: no refresh token (long-lived token); token endpoint path differs between sources (`/api/oauth/token` vs `/api/v1/oauth/token`).
- Planned workouts: `GET /api/v1/athlete/{id}/events?oldest=YYYY-MM-DD&newest=YYYY-MM-DD&category=WORKOUT`. Each event has `name`, `description`, `start_date_local`, `type`, `moving_time`, `distance`, `icu_training_load` and `workout_doc` (parsed steps with nested repeats and targets as % FTP / % HR / % pace). `resolve=true` turns % targets into watts/bpm/pace using the athlete's thresholds. A coach writes into the athlete's own calendar, so the athlete's token sees coach plans.
- Rate limits (forum draft, may have changed): 100 requests per user per day (floor 5,000/day for the app), 15-minute limit of 1/8 of that, 10/s per IP, HTTP 429 + `Retry-After`.
- **Garmin restriction:** after Garmin's new developer terms (Oct 2026), Intervals.icu's founder said Garmin-sourced data will likely be blocked or "stubbed" in its API. Planned workouts created in Intervals.icu are not Garmin data, so plans should be unaffected. Unverified.
- **Overlap:** Intervals.icu now has its own official connector for Claude/ChatGPT (reported to need the $4/month Supporter plan). KROK's value for these users is plan **compared with Apple Health/Apple Watch**, which the official connector does not have.

### TrainingPeaks
- Size: about 1.8M Android installs (third-party estimate), the market leader. Garmin bought it on 22 Jul 2026.
- **Official partner API (to use later):** the request page currently says TrainingPeaks is **not accepting new API partners** while it does maintenance (no date given). It doesn't accept personal-use requests. OAuth 2.0 code flow; production `https://oauth.trainingpeaks.com/OAuth/Authorize` and `/oauth/token`; access token about 600 s plus a refresh token; a sandbox that resets weekly; credentials are promoted to production after a validation review.
  - `GET /v2/workouts/{start}/{end}` (scope `workouts:read`), max 45 days per call. Fields for all athletes include `Title`, `Description` (with `includeDescription=true`), `WorkoutDay`, `WorkoutType`, `TotalTimePlanned`, `DistancePlanned`, `StartTimePlanned`, `PreActivityComment`, `Structure`, `LastModifiedDate`, `Completed`. Premium-only fields include `TssPlanned`, `IFPlanned`, `VelocityPlanned`.
  - The wiki says this endpoint "will be made available to services and apps that upload workout files" to check for duplicates. **A read-only app may not be granted `workouts:read`.** This must be asked in the application.
  - `GET /v1/workouts/plan` (scope `workouts:plan`) returns structure but **requires a Premium athlete** (trials excluded), the start date at most 7 days in the past, and max 45 days per call.
  - Structure format: steps with `IntensityClass` (WarmUp/Active/Rest/CoolDown), `Length` {Second|Meter|Repetition}, `IntensityTarget` with unit `PercentOfFtp | PercentOfMaxHr | PercentOfThresholdHr | PercentOfThresholdSpeed | Rpe` and Min/Max values, nested `Steps` for repetitions, `OpenDuration`.
  - No hard rate limit; "a few hundred users" is fine.
- **Unofficial route (owner's choice for now):** community tools log in to the TrainingPeaks website with email and password to get the `Production_tpAuth` session cookie, swap it for a token, and call the website's own API at `tpapi.trainingpeaks.com`. Undocumented, can break without notice; captcha behaviour unknown; users who sign in with Google/Apple/Facebook have no password and cannot use it. None of this has been verified by us.

## Risks (read before building)
1. **TrainingPeaks unofficial login.** Against TrainingPeaks' terms (which, like Final Surge's, almost certainly forbid automated access; to check). TrainingPeaks is now Garmin's, and Garmin is actively shutting down unapproved data access (Intervals Pro shut down 12 Oct 2026). Possible outcomes: logins blocked, users' TrainingPeaks accounts flagged, Apple asking for proof of permission (guideline 5.2.2), and a worse chance of the partner application being approved if TrainingPeaks notices. Mitigations: off by default behind a flag, low request volume, an honest User-Agent, nothing that bypasses a captcha or bot check (if one appears, stop and tell the owner), and a one-switch kill.
2. **Intervals.icu Garmin stubs:** plans copied into Intervals.icu from Garmin or TrainingPeaks may come back as stubs. Show them as "not available from the service", never as an empty day.
3. **Duplicates across services:** coaches often copy one plan into two services. KROK never merges them; it flags `possible_duplicate` and asks the assistant to say so.
4. **ChatGPT tool list is frozen per approved version:** tool names, descriptions and inputs must not change, or OpenAI must review again. All new detail travels in the data (`source`, notes), as already designed.
5. **Privacy and legal:** two new processors of plan data and, for TrainingPeaks, stored passwords. The privacy policy, the in-app wording and the DPIA must be updated and approved by the owner before release.

## Design

### Shared (do first, no behaviour change for Final Surge)
- **Storage:** keep `users/{uid}/integrations/finalsurge` and the existing `plannedWorkouts/{key}` documents as they are (no migration). New services use `integrations/intervals` and `integrations/trainingpeaks`. Planned workouts from new services are stored as `plannedWorkouts/{provider}_{id}` with a new `provider` field; a missing `provider` means Final Surge. Everything stays under `users/{uid}` so account deletion removes it.
- **Provider interface** (`src/plans/`): `connect`, `sync(window)`, `normalize(raw) → PlannedWorkout`, `disconnect`. The present Final Surge code becomes one provider; `plan.ts` keeps its normalizer and `PlanStep/PlanTarget` stay the shared shape. New target types: `power` (W or % FTP), `pct_threshold_hr`, `pct_max_hr`, `pct_threshold_speed`, `rpe`. Keep the service's own % values. Add absolute values only when the service resolved them itself (Intervals `resolve=true`); KROK never computes thresholds.
- **Tools:** read all connected services. Each plan keeps `source` ("Final Surge" | "Intervals.icu" | "TrainingPeaks"). `coverage` becomes per source. When two sources have a workout on the same day, sport and roughly the same duration/distance (±10%), both are returned with `possible_duplicate: true` and `compare_plan_to_actual` reports the match as `unresolved` with a note, never guessed. The tool descriptions do not change (they already say "the training-plan service the user connected (currently Final Surge)"). Whether that sentence is still truthful enough is a question for the audit.
- **Flags:** `INTERVALS_ENABLED`, `INTERVALS_TESTERS`, `TRAININGPEAKS_ENABLED`, `TRAININGPEAKS_TESTERS`, all off by default, like `FINAL_SURGE_ENABLED`.
- **Secrets:** a new KMS key per service (`krok/intervals-token`, `krok/trainingpeaks-login`), bound to the uid, and each service's sync runs as its own identity, the only one that can decrypt. The Intervals.icu OAuth client secret lives in Secret Manager.

### Intervals.icu
- **Connect:** the app opens a web sign-in (`ASWebAuthenticationSession`) to a KROK server URL. The server creates a one-time `state` (random, bound to the uid, 10-minute expiry, stored hashed), then redirects to Intervals.icu's authorize page asking only for `CALENDAR:READ`. The callback (an HTTPS function in europe-west1) checks `state`, swaps the code for a token, stores the token KMS-encrypted together with the athlete id from the token response, queues the first import, and returns to the app via its URL scheme. Errors and cancels come back as a status, never a token.
- **Sync:** the same windows as Final Surge (first import 365 days back and 42 ahead, then every 3 hours 7 back and 28 ahead), in ≤31-day chunks. One list call per chunk returns everything including `workout_doc`, so there are no detail calls. About 8–20 calls per user per day, well under 100. Honour 429/`Retry-After`; back off 1 h → 24 h. A 401/403 sets `reconnect`. Store the raw event JSON whole (minus anything volatile), hash it for change detection, keep `history[≤3]` as now. Removals only after a complete listing.
- **Which events:** `category=WORKOUT` plus race categories if present (to check in the spike). Calendar `NOTE` events are not read in v1.
- **Disconnect:** revoke the token at Intervals.icu (endpoint to confirm), then delete the connection and that provider's planned workouts.

### TrainingPeaks (unofficial now, official later)
- **Phase 0 spike before any code:** in a read-only GitHub Actions task (the cloud dev environment cannot reach trainingpeaks.com), sign in with the owner's test account and record only field names and formats, like `finalsurge-shapes`. Go/no-go rule: if login needs a captcha, 2-factor, a browser fingerprint or anything beyond a plain form post, **stop** and report to the owner; don't work around it.
- **Connect / sync:** a copy of the Final Surge pattern. Email and password are checked once, KMS-encrypted, the session is reused until rejected, a rejected password sets `reconnect`, max 10 attempts an hour, the same windows, the smallest number of calls, at least 1 s between calls, and an honest User-Agent naming KROK. Anything unexpected is treated as `changed` and alerts.
- **Data:** store TrainingPeaks' raw workout JSON whole; normalize the title, description, coach comments, planned duration/distance and `Structure` (the same structure format as the official API, if the website uses it; to confirm in the spike). Planned-only: ignore completed workouts, because Apple Health is the record of what was done.
- **Later, official:** swap the client for OAuth (scopes `athlete:profile workouts:read`, plus `workouts:plan` for Premium structure), keeping the stored data and the tools unchanged. Users reconnect once.
- **Partner application (owner sends):** draft below.

### App (one TestFlight build for both)
- Home: the "Connect Final Surge" pill becomes **"Connect your training plan"**, opening a sheet that lists Final Surge, Intervals.icu and TrainingPeaks, each with its status (Not connected / Syncing / Connected, last checked / Sign in again) and Connect/Disconnect. Only offered services are shown.
- Intervals.icu: one "Continue with Intervals.icu" button (web sign-in). TrainingPeaks: an email/password form like Final Surge, with a line saying it does not work with Google/Apple sign-in accounts.
- No HealthKit change, so no `dailyVersion`/`hourlyVersion` bump.
- UI tests for the new sheet in the existing style (fakes in `App/Fakes.swift`).

### Review account, monitoring and docs
- Add a sample plan for each new service to `krok-reviewer-directory` (marked `sample`, never synced) matching the synthetic 1 Jan 2024 run, so reviewers can try each one.
- Alerts "Intervals.icu sync needs attention" and "TrainingPeaks sync needs attention", built like the Final Surge one.
- Shape tasks `intervals-shapes` and `trainingpeaks-shapes` in `bootstrap` (field names only, no values).
- Docs: `docs/INTERVALS.md`, `docs/TRAININGPEAKS.md`, `DATA_CONTRACT.md`, `shared/coverage.json` if it lists sources, privacy policy, `privacy.html`, DPIA, App Store review notes.

## Phases
| # | What | Who | Done when |
|---|---|---|---|
| 0 | Create test accounts with a plan; register the Intervals.icu OAuth app; send the TrainingPeaks application; run both shape tasks | Owner (accounts, registration, email); agent (tasks) | Real field shapes saved in the docs; TrainingPeaks go/no-go decided |
| 1 | Provider-neutral storage, reader and tools; duplicate flag; per-source coverage | Agent | All existing Final Surge tests pass unchanged; new unit tests for multi-source and duplicates |
| 2 | Intervals.icu connect, callback, sync, normalizer, disconnect, flag, alert | Agent | Unit and integration tests; works for the owner's tester account in production with the flag on for testers only |
| 3 | TrainingPeaks connect, sync, normalizer, flag, alert (only if Phase 0 is "go") | Agent | The same as Phase 2 |
| 4 | App: plan-services sheet, web sign-in, UI tests; one push | Agent | `ios-ci` green; TestFlight build |
| 5 | Review samples, docs, privacy texts | Agent drafts, owner approves legal text | Reviewer verify scripts pass; owner approval recorded |
| 6 | Owner checks on their iPhone with Claude and ChatGPT; then turn on for everyone | Owner (phone check), agent (flags) | The owner confirms the plan answers match their calendars |

## How it will be checked
- Server: `npm run lint && npm run typecheck && npm test`, new unit tests per normalizer built from the recorded real shapes, plus the existing `local-probe` for tool answers.
- Production: tester-only flag, `mcp-probe` against the tester account, the sync alert quiet for 48 hours.
- **Not verifiable by the agent:** the real iPhone sign-in flow, TrainingPeaks' reaction to the unofficial login over time, and whether Intervals.icu stubs coach plans that came from Garmin.

## Owner checklist (Phase 0)
1. Create a free Intervals.icu account and add 3–4 planned workouts over the next two weeks (one with intervals).
2. Register the KROK app in Intervals.icu (the agent gives the exact name, description, logo, privacy URL and redirect URL).
3. Create a TrainingPeaks athlete account with an email and password (not Google/Apple sign-in) and get a planned workout on it (a coach friend, or a trial). Tell the agent whether it is free or Premium.
4. Send the TrainingPeaks partner application from support@2ndopinions.ai at api.trainingpeaks.com/request-access (text below).
5. Approve the updated privacy text when the agent sends it.

## TrainingPeaks partner application (draft)
> KROK is an iPhone app (EU-hosted) that lets athletes ask Claude or ChatGPT about the workouts Apple Health recorded. We'd like athletes to authorize KROK, read-only, to see the workouts their coach planned in TrainingPeaks so the assistant can compare plan and actual. Scopes requested: athlete:profile, workouts:read (planned workouts incl. Structure and Description), and workouts:plan for Premium athletes' structured plans. We don't upload files or write to TrainingPeaks. Data is stored encrypted under the user's account and deleted on disconnect or account deletion. We expect a few hundred athletes in year one. Please let us know when partner applications reopen and whether a read-only integration qualifies for workouts:read.

## Sources
- Intervals.icu OAuth announcement and API threads: https://forum.intervals.icu/t/intervals-icu-oauth-support/2759 , https://forum.intervals.icu/t/api-access-to-intervals-icu/609 , https://forum.intervals.icu/t/downloading-planned-workouts-from-the-api/93737
- Intervals.icu API terms: https://www.intervals.icu/api-terms/ , https://forum.intervals.icu/t/intervals-icu-api-terms-and-conditions/114087 , ToS https://www.intervals.icu/terms-of-service/
- Intervals.icu official AI connector: https://www.intervals.icu/connector/
- Garmin terms and Intervals.icu: https://the5krunner.com/2026/10/14/garmin-api-intervals-third-party-apps/ , https://github.com/platypus45/domestique/issues/29
- TrainingPeaks Partner API wiki (read directly): https://github.com/TrainingPeaks/PartnersAPI/wiki (OAuth, API-Endpoints, Workouts-Get, Planned-Workouts-Get, Workouts-Object, Workout-Structure-Object, Premium-vs-Basic-Athlete, Pre-Production-Validation, FAQ)
- TrainingPeaks request page (not accepting new partners): https://api.trainingpeaks.com/request-access
- Garmin acquisition: https://www.cyclingnews.com/cycling-tech-components/garmin-aqcuires-training-platforms-trainingpeaks-and-trainheroic/
- Unofficial TrainingPeaks tools: https://pypi.org/project/tp-mcp-server/ , https://github.com/sqerison/trainingpeaks-mcp

---

## Open questions for the auditor
1. Does the sentence "the training-plan service the user connected (currently Final Surge)" in the frozen tool descriptions become misleading once three services are possible, and is that a real problem for answer quality if each plan carries `source`?
2. Is `plannedWorkouts/{provider}_{id}` with "missing provider = Final Surge" safe, or should Final Surge documents be migrated?
3. Is the ±10% same-day/same-sport duplicate rule sensible, or should KROK never try to detect duplicates and only label the source?
4. For Intervals.icu, should KROK store both raw % targets and `resolve=true` absolute targets (two calls), or just one? Which one is more correct for comparing with Apple Watch data?
5. TrainingPeaks' `/v2/workouts` "will be made available to services and apps that upload workout files". Should the partner application offer something (for example uploading Apple Watch workouts to TrainingPeaks) to qualify, and would that clash with "Apple Health is the record"?
6. Is a 3-hour sync right for both services, given the 100 requests per user per day limit at Intervals.icu?
7. Anything in the App Store guidelines (especially 5.2.2 third-party services and 5.1 privacy) that the unofficial TrainingPeaks login makes likely to cause a rejection, and how did similar apps handle it?
