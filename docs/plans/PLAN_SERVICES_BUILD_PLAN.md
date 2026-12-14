# Build plan: Intervals.icu training plans (TrainingPeaks parked)

Status: proposal v2, not built. 10 Dec 2026. v1 was audited by two outside AIs (ChatGPT, Gemini); this version takes their findings in. Owner decisions are marked **(owner)**.

## Goal
Let a KROK user connect **Intervals.icu** (as well as Final Surge) so their assistant can read the workouts their coach planned and compare them with what Apple Health recorded, through the existing tools `get_planned_workouts`, `compare_plan_to_actual` and `compare_workout_intervals`.

## Decisions
- **(owner)** Build Intervals.icu through its official OAuth API.
- **(owner, after audit)** **No unofficial TrainingPeaks login**, and no test login against TrainingPeaks either. Apply for official partner access now; TrainingPeaks becomes its own project if and when TrainingPeaks approves. Reasons: TrainingPeaks' terms (28 Jul 2026) forbid automated access; the Apple developer account is shared with another app; and it would likely sink the partner application.
- **(owner)** A user may connect several plan services at once. Same-day, same-sport plans from different services are never merged or picked between (see Design).
- **Needed from the owner later:** one ChatGPT tool-description update (see "Tool wording"). It needs an OpenAI re-review, which is the owner's call.

## Gates before any code (Phase 0)
1. **Intervals.icu API terms: read 10 Dec 2026 (effective 31 Dec 2026).** They allow KROK's use: clause 4.2/10.3 permit storing, analysing, commercial use and AI "including as part of paid Applications". No API fee (12.1). Multi-user apps must use OAuth, not personal keys (3.1). KROK is its own controller and must meet the GDPR health-data rules itself (6.1-6.3); KROK's existing consent covers this, to recheck in the DPIA. Clause 7: data that came from third-party sources (e.g. Garmin) may carry its own restrictions; keep any source flags the API returns. Owner to approve.
2. **Intervals.icu app approval.** New OAuth apps start as **Pending** and can't sign anyone in until Intervals.icu approves them. Register now; Phase 2 testing waits for approval.
3. **Real data shapes: done 10 Dec 2026 (see "Real data shape").** Originally planned as a read-only `intervals-shapes` task against the owner's test account, comparing `resolve=true` with `resolve=false`. It records field names and value types only. Hardening: native `fetch`, values replaced by their type in memory before anything is printed, errors logged as the HTTP status only, the token masked in GitHub logs. The script is short enough to check in full before it runs.
4. **Test account.** The owner creates a free Intervals.icu account with a structured workout, a plain-text workout ("60 min easy"), a race (A/B/C), and one workout across midnight in a different time zone if possible.

## Design

### Real data shape (owner's Intervals.icu test account, read 10 Dec 2026; names and formats only)
Seven test events were created with the owner's personal key (structured HR, power and pace workouts, text-only, a 23:30 workout, a past one and an A race) and read back.
- **One call is enough:** `GET /api/v1/athlete/{id}/events?oldest&newest&resolve=true` keeps the coach's original targets and adds resolved ones next to them: `hr {start,end,units:"%lthr"}` plus `_hr {value,start,end}` in bpm; `power {value|start,end, units:"%ftp"}` plus `_power` in watts. The doc gains `lthr`, `ftp`, `pace_units`, `target`. **Hash and history must ignore every `_`-prefixed target and these doc-level threshold fields.**
- **Pace:** targets come as `units:"%pace"` or `units:"pace_zone"` (zone number in `value`). With no threshold pace set in the athlete's settings, there is no resolved pace at all: return the original target and say it couldn't be converted.
- **Categories:** `category=WORKOUT` alone **drops races**. Use `category=WORKOUT,RACE_A,RACE_B,RACE_C` (verified). A race has `workout_doc: null`.
- **Text-only workout:** `workout_doc` exists with `steps: []`; `moving_time` is whatever the coach entered → `structure_status: text_only`.
- **Estimates are not prescriptions:** for distance steps Intervals.icu also fills `duration` (and for time steps sometimes `distance`), and computes totals in `workout_doc.duration/distance`, `moving_time`, `icu_training_load`. Only the dimension the coach wrote is the target; the other is labelled `estimated_by: "Intervals.icu"`.
- **DSL trap:** in Intervals.icu's workout text `400m` means 400 **minutes**; metres are `400mtr`. A coach typo gives an absurd step (seen: 24,000 s). KROK passes on what Intervals.icu parsed, plus the coach's text, and flags steps longer than 6 hours as `suspect_duration`.
- **Dates:** `start_date_local` "YYYY-MM-DDTHH:MM:SS" without offset (00:00:00 when no time set); `end_date_local` is next midnight for all-day events. Athlete `timezone` is on the athlete record (IANA name).
- Other useful fields: `id` (int), `uid`, `updated` (timestamp), `created_by_id` (who made it: coach or athlete), `hide_from_athlete`, `athlete_cannot_edit`, `paired_activity_id` (Intervals.icu's own match to a completed activity; not used: Apple Health is the record), `external_id`, `plan_name`/`plan_applied` (when from a training plan), `workout_doc.steps[]` with `warmup`/`cooldown`, `reps` + nested `steps`, `text`, `duration` (s), `distance` (m).
- Open: whether `hide_from_athlete: true` events are returned to an athlete's own OAuth token (to check with a coach account), and Garmin-sourced stubs (none on this account).

### Storage (Final Surge keeps working unchanged)
- ~~Backfill `provider: "finalsurge"`~~ **Decided at build time (10 Dec 2026): no backfill.** Nothing queries by `provider`: every reader and clean-up lists the user's plans and filters in memory with `providerOf()`, which reads a missing `provider` as Final Surge. No production document is rewritten.
- Intervals.icu plans: `plannedWorkouts/icu_{athleteId}_{eventId}` (IDs kept as text, checked against `[A-Za-z0-9-]+`), `provider: "intervals"`. Connection: `integrations/intervals`. Everything stays under `users/{uid}`; account deletion already uses `recursiveDelete`, so subcollections go with it.
- **Calendar day** = the literal first 10 characters of `start_date_local`, checked against `YYYY-MM-DD`, never passed through `Date`. The time of day is kept as text for display and tie-breaks only.
- **Change detection** hashes only the coach's prescription: name, description, day, type, planned time/distance, and the steps with their *original* targets. Values computed from thresholds are excluded, so a threshold change doesn't look like a coach edit.
- **Revisions:** keep the latest 3 as now, **plus the version last seen before the workout's day**, kept until disconnect. A comparison uses that pinned version and says so. If KROK only first saw a plan after its day, the prescription at the time is `unresolved` (extends the existing `plan_first_seen_after_the_day`).
- **Removals:** a plan missing from a complete listing of the verified window is marked `removed_at` and hidden from the current plan, but kept as a revision, not deleted. Removals happen only after every chunk of the window loads and validates, inside the window actually read, for the same athlete and category. Coverage is written only after the plan writes finish.
- **One sync at a time** per connection (the lease, as now), and every write is checked against the connection version so an old job can't write after a disconnect or reconnect. The raw event JSON is capped in size (as Final Surge's 200 KB); over the cap, the import is marked incomplete rather than cut silently.

### What a plan looks like to the AI
- `source: "Intervals.icu"` on every plan.
- `structure_status`: `structured` (steps can be paired), `text_only` (the coach wrote prose; day and duration can be compared, intervals can't), or `restricted` (the service says the details are withheld; the AI must say "a workout exists, details unavailable", never "rest day"). `restricted` is used only when the API actually signals it; an event that is simply missing is not assumed to be one.
- **Targets:** the coach's original target (e.g. 88–92% of threshold HR) is always returned. When Intervals.icu resolves it itself (`resolve=true`), the absolute value is added with `resolved_by: "Intervals.icu"`, the threshold Intervals.icu used, and when KROK read it. KROK never computes thresholds. Pace comes back as metres per second: it is converted to seconds per km/mile with the low and high swapped (faster speed = lower pace), with unit tests. For past workouts resolved after a later threshold change, the comparison says the threshold may differ from the one in force that day.
- **Categories:** `WORKOUT,RACE_A,RACE_B,RACE_C` (verified). Notes, sick and holiday entries are not read in v1.
- **Coach text** is returned as quoted data, never as instructions.
- **Interval pairing** (`compare_workout_intervals`) only when the step structure and the Watch's recorded intervals line up. Ramps, open-duration steps, distance steps, nested repeats or extra laps that break the order return `counts_differ` or `unresolved`, as the tool already does.

### Several services at once
- Any day where two services each have a plan of the same sport: all of them are returned with `multi_source_same_day: true`, and `compare_plan_to_actual` returns `unresolved` for that day. No ±10% similarity rule; it would let a real conflict pass silently.
- The connect sheet warns when a second service is connected: "If both hold the same plan, KROK will mark those days as unclear. Disconnect a service you no longer use."
- Coverage: the existing fields stay as they are; a per-source list is added alongside (dates read, last complete read, partial windows and why).

### Tool wording
The frozen descriptions say "the training-plan service the user connected (currently Final Surge)". Both auditors expect an assistant to tell an Intervals.icu-only user that KROK doesn't support Intervals.icu, without even calling the tool. So:
1. In tester rollout, test "What's on my Intervals.icu plan tomorrow?" and similar prompts in Claude and in the published ChatGPT app.
2. Prepare one description update, "the training-plan services the user connected", with names and inputs unchanged. Claude picks it up at once; ChatGPT needs a re-scan and OpenAI approval. **(owner decides when to submit.)** Done December 2026: the descriptions now name no service ("the training-plan services the user connected"), so later services need no description change.
3. Intervals.icu isn't turned on for everyone until the ChatGPT routing test passes or the update is approved.

### Intervals.icu connect (OAuth)
1. The app calls an **authenticated POST** on KROK's server (Firebase token in the header, never in a URL). The server creates a single-use attempt: random `state` and a PKCE S256 verifier (Intervals.icu supports S256; once live, tick "Require PKCE" on the app page), bound to the uid, the attempt and the connection version, expiring after 10 minutes and stored hashed. It returns the Intervals.icu authorize URL (scope `CALENDAR:READ` only).
2. The app opens that URL in `ASWebAuthenticationSession`.
3. Intervals.icu redirects to a fixed HTTPS callback on KROK's server: `https://krok-1d60a.web.app/connect/intervals/callback` (a new hosting rewrite to a new function in europe-west1). The server consumes the attempt atomically (denials and errors too), rejecting expired, replayed or superseded ones. It exchanges the code within the 2-minute window at `POST /api/oauth/token` (verified in the provider guide: form fields `client_id`, `client_secret`, `code`, `code_verifier`; response has `access_token`, `scope`, `athlete.id`; no refresh token) and checks the granted scope and the athlete id. A **different athlete than before** is never mixed in: the old athlete's plans are removed in the same step, and the user is told.
4. The callback returns to the app with a **status word only** (`ok`/`denied`/`error`, no code, state or token). The app then asks KROK for the result over its authenticated connection, so a link alone can never mark a connection as made.
5. The token is encrypted with Cloud KMS, with the uid, provider and connection version bound in as additional authenticated data, on a key used only for OAuth tokens. Only the Intervals.icu sync and disconnect functions can decrypt. The client secret lives in Secret Manager. Codes, state and tokens are kept out of every log; this is checked with a fake canary token in tests.
6. **Disconnect:** hide the plans from the AI at once, cancel pending attempts and queued syncs, delete the token and plans, then revoke at Intervals.icu (`DELETE /api/v1/disconnect-app`, documented by Intervals.icu; retried a few times). If revoking can't be confirmed, the app says: "Also remove KROK in Intervals.icu → Settings → Apps." A 403 is treated as unclear (revoked, missing scope or policy) and shown as "sign in again", not as an empty plan.

### Sync
- First import 365 days back and **42 ahead**; routine runs every 3 hours over **7 days back and 42 ahead**, the same forward range as the first import so no part of it goes stale. About 16 calls per user per day against a reported 100 (to confirm). After a gap of more than 7 days (reconnect, outage), the next run reaches back over the gap plus 7 days, at most 365.
- 0–15 minutes of random spread per user; a cap for the whole app; `429`/`Retry-After` honoured per user and for the whole app; backoff 1 h → 24 h.
- Older history past the routine window isn't re-read, and coverage says when each date range was last checked.

### App (one TestFlight build)
- The Home pill becomes "Connect your training plan", opening one sheet with Final Surge and Intervals.icu (each with its status and Connect/Disconnect). Intervals.icu has one "Continue with Intervals.icu" button; the multi-service warning appears there.
- UI tests with fakes as now. They can't catch the real sign-in problems (window anchoring of the sign-in sheet, callback handling), so **the owner checks the real flow on TestFlight** before review material is written.

### Review, monitoring, privacy
- Reviewer account: a separate Intervals.icu sample on a different date from the Final Surge sample, so the samples don't make each other "unclear".
- Alert "Intervals.icu sync needs attention", plus checks that syncs actually ran (fresh `lastSyncAt`), no stuck imports, no spikes in removals, and no Final Surge regressions. Logs carry no health values or credentials.
- The privacy policy, in-app text and DPIA name Intervals.icu as a new source and say what's stored, for how long, and that plan data goes to the user's chosen assistant (Apple 5.1.2(i)). The owner approves the text. Each party's role is set out in the DPIA rather than assumed.

## Phases
| # | What | Who | Done when |
|---|---|---|---|
| 0 | Gates above; TrainingPeaks application sent | Owner: read/approve the API terms, register the app, create the test account, send the TrainingPeaks email. Agent: shapes task | Terms OK'd in writing; app approved; shapes recorded |
| 1 | Record what Final Surge's tools return today; backfill `provider`; shared reader; calendar-day rule; prescription hash; pinned revision; `removed_at`; multi-source `unresolved`; per-source coverage | Agent | Final Surge tool answers identical to the recorded ones; new unit tests (midnight/DST strings, m/s→pace, multi-source, removal) |
| 2 | Intervals.icu server: OAuth start/callback/result, KMS, sync, normaliser, disconnect, flag, alert | Agent | Unit + integration tests green; works in production for the tester account behind the flag |
| 3 | App sheet + web sign-in; one push | Agent; owner checks the real iPhone on TestFlight | `ios-ci` green; owner confirms sign-in, reconnect and disconnect |
| 4 | Routing test in Claude and ChatGPT; description update if needed | Agent tests; owner submits to OpenAI | Assistants call the tool for Intervals.icu questions |
| 5 | Reviewer sample, privacy/DPIA, a soak covering at least one Sunday→Monday coach-plan cycle, then turn on for everyone | Agent drafts; owner approves legal text and checks answers | Reviewer scripts pass; zero alerts over the soak; owner sign-off |
| Parked | TrainingPeaks via official OAuth, if approved | — | See "TrainingPeaks later" |

## TrainingPeaks later (only with official approval)
- Keep workouts marked `Completed` that carry planned fields. TrainingPeaks puts plan and actual on the same record, so dropping completed ones would delete the plan right after the athlete trains. Keep the planned fields; ignore the actual ones (Apple Health is the record).
- `/v2/workouts` is documented for apps that upload files; `/v1/workouts/plan` needs Premium athletes (no trials) and starts at most 7 days back. The owner now wants the full integration (Dec 2026): plan reading, completed-workout upload and daily wellness, so the application asks for all three. Reported partner limits: planned workouts readable only 7 days back and 7 days ahead; ask for exceptions.

- **TrainingPeaks API terms limit stored data to 7 days** (unless their cache header allows longer) and require removing a workout once it is gone from TrainingPeaks. A year of plan history and pinned pre-workout versions would need their written permission. The application asks for it.

### Partner application (owner sends now, from support@2ndopinions.ai)
**Superseded 14 Dec 2026:** TrainingPeaks takes applications through its request-access form; the field-by-field answers are in `docs/integrations/APPLICATIONS.md` §8.

> KROK is an iPhone app (EU-hosted) that lets athletes ask their own AI assistant (Claude or ChatGPT) about the workouts Apple Health recorded. We'd like athletes to authorize KROK to (1) read the workouts their coach planned in TrainingPeaks (athlete:profile and planned workouts with Structure and Description), so their assistant can compare plan and actual; (2) upload their completed Apple Watch workouts as FIT files, so the coach sees them; and (3) optionally send daily resting heart rate, HRV and SpO2 when the athlete turns it on. The athlete's data is shown only to the assistant the athlete connects; it is never used to train AI models. Data is encrypted under the user's account and deleted on disconnect or account deletion. KROK compares plans over several weeks, so we'd need written exceptions to the 7-day storage limit and to the 7-day planned-workout window. We expect a few hundred athletes in year one. Please let us know whether this qualifies and what you need from us.

## Not in this project (found by the audit, applies to Final Surge today)
Final Surge's routine sync looks 28 days ahead while its first import looked 42; it deletes plans missing from a listing instead of marking them; and it keeps only 3 revisions. Phase 1 builds the shared fixes. Switching Final Surge to them is a separate, small follow-up for the owner to approve.

## How it will be checked
- Server: `npm run lint && npm run typecheck && npm test`; normaliser tests from the recorded real shapes; `local-probe` for tool answers.
- Production: tester flag, `mcp-probe` on the tester account, freshness and alert checks through the soak.
- **Can't be verified by the agent:** the real iPhone sign-in, the new Intervals.icu API terms (until the page can be opened), the real rate limits, whether Garmin-sourced plans come back withheld, and ChatGPT's routing in the published app.

## Sources
- Intervals.icu: OAuth https://forum.intervals.icu/t/intervals-icu-oauth-support/2759 · API https://forum.intervals.icu/t/api-access-to-intervals-icu/609 · planned workouts https://forum.intervals.icu/t/downloading-planned-workouts-from-the-api/93737 · API terms https://www.intervals.icu/api-terms/ · terms of service https://www.intervals.icu/terms-of-service/ · connector https://www.intervals.icu/connector/
- TrainingPeaks: partner wiki https://github.com/TrainingPeaks/PartnersAPI/wiki · request page https://api.trainingpeaks.com/request-access · terms https://www.trainingpeaks.com/legal/terms-of-use/
- Garmin and Intervals.icu: https://the5krunner.com/2026/10/14/garmin-api-intervals-third-party-apps/
- Apple App Review Guidelines: https://developer.apple.com/app-store/review/guidelines/
- Firestore deletes and limits: https://firebase.google.com/docs/firestore/manage-data/delete-data · https://firebase.google.com/docs/firestore/quotas
