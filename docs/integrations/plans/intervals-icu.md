# Plan: Intervals.icu (send workouts, launch with the plan)

Build order: step 2 #2 (README §2). Scope file: `../intervals-icu.md`. Existing read side: `docs/INTERVALS.md`.
Prerequisites: foundation (step 2 #0) done, PR #239; Connections screen (step 2 #1) live. Intervals.icu approved KROK's OAuth app on 13 Dec 2026.
Status: plan, waiting for the outside audit and the owner's OK. Mockup: KROK mockups canvas, page "Intervals.icu: send workouts".

## What users get
- **Send workouts to Intervals.icu.** New Apple Health workouts (any app, Apple Watch first) go to the person's Intervals.icu automatically, as full files with route, heart rate, power, cadence and laps, so Intervals.icu's fitness chart, zones and coach view are complete. Today an Apple Watch user's workouts reach Intervals.icu only through Strava, which shows there as a bare placeholder.
- **The coach's plan in their AI**, already built, launches at the same time. One sign-in gives both.
- **Recent workouts**: the past year, each with Sync, Synced, Skipped ("Already on Intervals.icu") or a reason, as on Strava.

## Decisions taken in this plan (with the reason)
1. **Read wellness and activities: not now** (scope file's open decision). Intervals.icu's wellness records carry no source label, and much of it comes from Garmin, Oura or WHOOP, whose terms limit AI use (README §3 "upstream rules"; Intervals.icu API terms clause 7 and its November 2026 source notice). KROK can't tell which values it may pass to the AI, so it shouldn't read them. Activities do carry a source, but almost all of them are recorded by a watch whose own approval for AI use is pending (Garmin, Suunto, Amazfit/Zepp, Wahoo, Polar) or restricted (Hevy), and Apple Watch users already have them in Apple Health. Revisit once those approvals land; it becomes its own item.
2. **Scopes asked at sign-in: `CALENDAR:READ,ACTIVITY:WRITE`.** `WELLNESS:READ` is dropped from the scope file's list (decision 1; no scope before the feature that uses it). Intervals.icu says WRITE implies READ: KROK uses that read access only to check, before sending, whether Intervals.icu already has the session (start time, length, source, external id of activities around it). Nothing read is stored or shown to the AI.
3. **One flag for both halves**: the existing `INTERVALS_ENABLED` / `INTERVALS_TESTERS`. Read was never launched, so read and push launch together, as the scope file says. As today, the flag hides the connect option only; an existing connection keeps syncing and sending (testers only until launch).

## Technical approach
### Baseline (F/HF) and KROK's existing pattern
F (Freddy) reads Intervals.icu; it doesn't send to it. HF (HealthFit) builds a FIT file on the phone from Apple Health and uploads it, automatically for new workouts and by hand for old ones. KROK's Strava push already does exactly that: the phone builds the FIT file (`ios/HealthSync/Strava/FITEncoder.swift`, byte-identical to the server's reference `strava/fit.ts`), the server checks the workout against its own synced copy and relays it with the token only the server holds. Intervals.icu reuses that pipeline; nothing new is invented. (The owner's private research repo could not be attached in this session; this plan relies on the official docs and KROK's own code. The finished-PR audit rechecks against it if it can be attached.)

### Why the phone builds the file (not the server)
The server stores the route thinned to one point per 5 s and values rounded (`docs/DATA_CONTRACT.md` §1); the phone has the full recording. Strava's push already waits on the phone for a late GPS route and has the per-type rules, the queue and the screen. Building a second, server-side encoder path would duplicate all that.

### Phone: one upload queue for every destination (README §3, iPhone)
- Today `StravaPush` keeps one queue for Strava. It becomes a shared queue: each item (workout id, type, times; never measurements) has a state per destination (`strava`, `intervals`). The FIT file is built once per workout and handed to each destination that wants it, in one background slot. The Strava behaviour (rules, 15-minute wait for a route, held new types, Recent workouts, Sync again) is unchanged; its existing tests stay as they are and new ones cover two destinations.
- Source rules: the same file (`shared/strava-sources.json`) and classifier. Never sent: workouts Strava wrote into Apple Health (Strava's data, pending Strava's answer), manual Health app entries, unknown sources (held, as in Strava's pilot).
- Per-destination settings (All / Some workouts and types) and "only workouts that ended after connecting" come from the server status, as for Strava.

### Server
- New callable `intervalsUpload` (runs as `krok-intervals-sync`, the only identity that can decrypt Intervals.icu tokens; no new key or identity). Request: workout id, connection version, start hint, gzipped FIT, manual/again flags (same shape and limits as `stravaUpload`). The shared parts (`parseUploadRequest`, `decide`, `checkFit`, the workout lookup) move from `strava/` to a neutral `outbound/` module; Strava's code imports them from there with no behaviour change. The Strava firewall test still guards that no AI tool imports Strava code.
- Order of checks (never trust the phone): connection ok and `ACTIVITY:WRITE` granted → workout synced to KROK and allowed by the rules → `checkFit` (Garmin's decoder reads it; its session matches KROK's copy) → claim a delivery record (one in flight per workout) → **duplicate check** (below) → upload.
- Upload: `POST /api/v1/athlete/0/activities` (multipart, `file` = the FIT), with `external_id=krok-<workoutId>` and `device_name` = the recording device as Apple Health names it (e.g. "Apple Watch"). No name or description: Intervals.icu names it itself (no KROK line, unlike Strava; nothing to approve). Answer 201 = created (`processed`), 200 = Intervals.icu already had this exact file (`duplicate`); the activity id it returns is kept in KROK's own delivery record so a later "Sync again" can tell whether it still exists.
- **Duplicate check before sending** (README §3 data-out): `GET /api/v1/athlete/0/activities?oldest=<day before>&newest=<day after>&fields=id,start_date,elapsed_time,moving_time,source,external_id,oauth_client_id,type` (local dates around the workout). Skip as `already_there` when any activity overlaps KROK's workout by more than half of the shorter one, or (Strava placeholders, which may have no length) starts within 2 minutes of it. An activity with `external_id` `krok-…` or KROK's own `oauth_client_id` counts as already sent by KROK. Intervals.icu's own de-duplication only catches the identical file, so this check is what stops a second copy of a session the watch already sent there. Read results are used for this decision only, never stored, never logged, never given to the AI.
- Delivery states: Strava's (`claimed → posted → processed | duplicate | failed | delivery_unknown`, plus `skipped` with a reason). Intervals.icu answers the upload in the same request, so there is no status polling. A lost answer after the file left KROK is `delivery_unknown` and is never re-sent automatically: the next attempt runs the duplicate check first, which finds it if it arrived. Records live at `users/{uid}/intervalsDeliveries/{workoutId}` (KROK's workout id, connection version, state, reason, Intervals.icu activity id, times; no measurements).
- **Rate limits**: Intervals.icu allows about 100 calls per user per day, pooled across all users (5,000 minimum per app), and 1/8 of that per 15 minutes. A send costs 2 calls; the plan sync ~16 per user per day. A 429 answers the phone "retry later" with Intervals.icu's `Retry-After`; the existing `intervals problem` alert also fires at 70% of the daily pool (read from `X-RateLimit-Remaining`).
- **Edits and deletions**: a workout edited or deleted in Apple Health after it was sent is not changed on Intervals.icu (as Strava and HealthFit). Recent workouts still shows it as Synced; "Sync again" re-runs the duplicate check.
- **Sign-in**: the authorize URL asks `CALENDAR:READ,ACTIVITY:WRITE`. Intervals.icu lets the person untick either. The callback accepts any grant that includes at least one of them and stores the granted list (already stored as `scope`). The plan sync runs only with calendar access; sending only with `ACTIVITY:WRITE`. The sheet shows a missing half with "Connect again" (Intervals.icu issues one token per person per app; a new sign-in replaces it, so reconnecting just works).
- **Revoked access**: a 401/403 on upload marks the connection `reconnect` (as the sync does); the phone holds its queue and the sheet says "Connect again".
- **Disconnect and account deletion**: unchanged (`DELETE /api/v1/disconnect-app`, then the connection and plans are removed); the delivery records go with the connection. Workouts already on Intervals.icu stay there (said in the consent text). Account deletion already removes everything under `users/{uid}` and revokes through the same task.
- **Status for the app**: `intervalsStatus` gains `canSend`, `canReadPlan`, `connectedAt`, `connVersion` and the send settings (`mode`, `types`), stored on the connection; a new callable `setIntervalsSettings` saves them (as Strava's).

### Endpoints KROK calls (enforced in `intervals/client.ts` and tests)
`POST /api/oauth/token`, `GET /api/v1/athlete/{id}/events` (existing), `DELETE /api/v1/disconnect-app` (existing), new: `POST /api/v1/athlete/0/activities`, `GET /api/v1/athlete/0/activities` (with `fields`, only around a workout being sent).

## Data correctness
- **Nothing read into the AI changes.** No new data comes in; the AI tools and their descriptions are unchanged, so no ChatGPT re-review.
- **Nothing loops:** KROK never reads Intervals.icu activities into KROK; its uploads carry `external_id krok-<id>`, which the duplicate check and any future activity reader ignore.
- **Nothing doubles on Intervals.icu:** one claim per workout, the duplicate check by time before every upload, Intervals.icu's own file hash after it, and `delivery_unknown` never re-sent blind.
- **What is sent is KROK's own copy, unchanged:** `checkFit` refuses a file whose session (start, length, sport, distance, energy, heart rate) doesn't match the workout KROK holds. Values are Apple Health's; no invented scores, no KROK text.
- **Field mapping (FIT, as for Strava):** sport/sub-sport from Apple's activity type (`shared/strava-sports.json`; Intervals.icu maps FIT sports to its own types), start/end/pauses, GPS (lat, lon, altitude), heart rate, power, cadence, distance samples, Apple's totals (distance m, active kcal, ascent m, avg/max HR). Known gap, unchanged from Strava: strength sets and swim lengths are not in the file.
- **dailyVersion/hourlyVersion:** not bumped (the phone reads nothing new from Health for KROK's own sync; the push reader already exists).

## User experience
- **One sheet, one sign-in.** The Intervals.icu row in Connections (Data in) and the "Intervals.icu" row in Data out (today a Request row) open the same sheet, titled "Intervals.icu".
- **Before connecting** (mockup): what is read (calendar), what is sent (new workouts with route, heart rate and stats, to Intervals.icu Ltd in the UK), stored encrypted in the EU, deleted on disconnect, sent workouts stay on Intervals.icu; "By connecting, you agree that KROK sends this health and location data to Intervals.icu."
- **Connected** (mockup): plan status line as today; "Automatically sync" All / Some workouts (Strava's control, default All); "Workouts Intervals.icu already has (from your watch, Strava or another app) are skipped."; Recent workouts; Disconnect. Footer: "Official Intervals.icu connection. KROK reads your calendar and adds your workouts; you can also remove it in Intervals.icu under Settings."
- **Limitation line** under the name in Connections, true for KROK (from Intervals.icu's docs): Data in "Planned workouts and races"; Data out "Strength sets aren't sent". (The scope file's "workouts from Strava show only a start time" is Intervals.icu's limitation, not KROK's, so it is not shown.)
- **Every state**: not connected, connecting, connected, syncing, needs reconnect, one half not allowed ("Sending is off: you didn't allow it on Intervals.icu" + Connect again), and per workout: Sync, Syncing…, Synced, Skipped (Already on Intervals.icu / Recorded by Strava / Entered by hand), Failed, Check Intervals.icu (delivery unknown).
- **Highest connect rate:** one button, the official sign-in page, no explainer screen in between (Intervals.icu needs nothing switched on first).

## Design
Real design change (new section and a new title on an existing sheet), so mocked up first on the existing canvas: page **"Intervals.icu: send workouts"** (top row: the app today; bottom row: proposed). It reuses Strava's approved send-to pattern ("Send to" on the Connections page) unchanged; only the title, the consent bullets and the skip line are new. Screenshots added to `ScreenshotUITests.swift`: connect, connected with send settings, one half not allowed, Recent workouts with an "Already on Intervals.icu" row.

## User value and growth impact
Intervals.icu is where self-coached and coached endurance athletes plan and analyse; Apple Watch users can't get full workouts there without a paid third-party app. KROK becomes "Apple Watch to Intervals.icu, plus your coach's plan in your AI" in one connection: a concrete reason to install for that audience, and the first two-way integration.

## Ship readiness
- **Terms:** Intervals.icu API terms (England and Wales law, effective 31 Dec 2026) read in full on 15 Dec 2026: uploading on the athlete's authorisation is a documented use (cookbook); AI use of API data allowed (cl. 10.3); no fee; source restrictions (cl. 7) respected by decision 1; KROK must not imply endorsement (cl. 13): the sheet says "Official Intervals.icu connection" today, which reads as endorsement. **Change to "Connected through Intervals.icu's official sign-in."** Logo use allowed nominatively.
- **Legal text (owner approves the wording; drafts go in `docs/INTERVALS.md`, published only at launch):** privacy policy "Who receives it": Intervals.icu, if connected, receives the new workouts the person chooses (type, times, GPS route, heart rate, power, cadence, distance, elevation, calories) as an independent controller (Intervals.icu Ltd, UK; UK adequacy decision, so no extra transfer safeguard); KROK keeps only a record of what it sent. Reading the calendar is already drafted (`docs/INTERVALS.md`). DPIA and HealthKit-sharing assessment: same two additions. `ios/project.yml` Health permission text: add "and to send your workouts to services you connect, such as Strava or Intervals.icu" (Apple 5.1.3 requires the purpose to be stated).
- **App Store privacy answers:** Health & Fitness and Precise Location shared with a third party when the user turns it on (already answered for Strava; Intervals.icu added to the review notes).
- **Reviewer account and monitor:** the reviewer gets an Intervals.icu sample plan on a date apart from Final Surge's (the `prepare-reviewer.mjs` reseed replaces only that provider's sample), so Intervals.icu can be offered to it. Push is not demonstrable without a real Intervals.icu account: the review notes say so. Never offered to the synthetic monitor.
- **Tests:** server unit tests with recorded fake Intervals.icu answers (201, 200 duplicate, 401, 403, 429 with Retry-After, 5xx, lost answer), the duplicate check (overlap, Strava placeholder by start time, KROK's own external id, other time zone), partial scopes in the callback, settings, disconnect during an upload (connVersion), a canary token never in logs; emulator test for the claim transaction. iPhone: queue tests with two destinations (file built once, Strava unchanged), sheet states, screenshots. Strava's existing tests unchanged and green.
- **Owner tasks:** `INTERVALS_CLIENT_ID` and `INTERVALS_CLIENT_SECRET` GitHub secrets if not already set; in Intervals.icu's Manage App page, tick "Require PKCE" (KROK always sends it); approve the legal wording; real-iPhone checks below.
- **Definition of done:** scope file plus the README §3 checklist; read live for everyone; push live with delivery states and duplicate checks; checked on the owner's iPhone with a real Intervals.icu account: connect (both scopes, then with one unticked), a Watch run arrives with route and heart rate, a Garmin- or Strava-recorded session is skipped as already there, disconnect removes KROK from Intervals.icu → Settings → Apps.

## §3 checklist items that apply
- [ ] Terms read in full; AI use allowed (cl. 10.3); upstream rules respected (no wellness or activities read).
- [ ] Credentials: existing KMS key `krok/intervals-token`, purpose bound to the uid; decrypt only by `krok-intervals-sync`, which also runs `intervalsUpload`.
- [ ] OAuth: existing hashed single-use state, PKCE S256, `krok-connect` callback; scopes only for features that ship now.
- [ ] Sync/push: push from the phone's queue; 429 and Retry-After honoured; revoked access shows Connect again.
- [ ] Feature flag `INTERVALS_ENABLED` (off) / `INTERVALS_TESTERS`; hides the connect option only, existing connections keep syncing and sending.
- [ ] `intervals problem` alert covers upload failures, delivery_unknown and rate usage (`scripts/tasks/monitoring.sh`, `docs/ALERTS.md`).
- [ ] Disconnect revokes and deletes; account deletion does the same; never the reviewer account.
- [ ] Data-out: never send what Intervals.icu already has (time check); uploads tagged `krok-<workoutId>`; Strava delivery states reused.
- [ ] AI tools unchanged (no new data in).
- [ ] Reviewer sample plan; synthetic monitor never offered it; fake provider answers in tests.
- [ ] Mockup approved; screenshots added and OK'd; sign-in on Intervals.icu's own page; one upload queue for all destinations.
- [ ] Privacy policy, DPIA, HealthKit-sharing text and `ios/project.yml` permission text: owner approves.
- [ ] Checked in production with a real Intervals.icu account (owner's iPhone).
- [ ] Scope file Status and Log, README §2 row.
Not applicable: new data into KROK (`DATA_CONTRACT.md` mapping for incoming data, `coverage.json`), dailyVersion bump, AI-directory listing changes.

## Decisions for the owner (with recommendation)
1. **Launch scope: plan + sending now; wellness and activities later** (recommended; reasons in decision 1 above).
2. **New workouts only, plus Sync by hand from Recent workouts** (recommended, as Strava). A one-tap "send my past year" for Intervals.icu's fitness chart is a good follow-up but costs about a day and up to 200 uploads per person against the shared daily limit; not in this build.
3. **Approve the mockup** on the canvas page "Intervals.icu: send workouts".

## Log
- 15 Dec 2026: plan written; official API spec, OAuth guide, cookbook and API terms read; mockup published.
