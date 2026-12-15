# Intervals.icu: training plan in, workouts out

Intervals.icu plans reach the AI through the same plan tools as Final Surge (`get_planned_workouts`, `compare_plan_to_actual`,
`compare_workout_intervals`). Plan: `docs/plans/PLAN_SERVICES_BUILD_PLAN.md`. Sending workouts to Intervals.icu ("push"):
`docs/integrations/plans/intervals-icu.md`, and "Sending workouts" below.

## Status (10 Dec 2026)
- Server built and tested (unit tests, Firestore emulator, and the reader checked against the owner's test account). Not deployed.
- Off for everyone (`INTERVALS_ENABLED=false`); `INTERVALS_TESTERS` (labels, as for Final Surge) would see it once switched on.
- Intervals.icu approved KROK's OAuth app (owner, 13 Dec 2026). Done: GitHub secrets `INTERVALS_CLIENT_ID` and
  `INTERVALS_CLIENT_SECRET` (used by deploys), "Require PKCE" ticked on Intervals.icu's app page (owner). Legal wording below
  approved by the owner (15 Dec 2026; published at launch). Still to do: the reviewer's sample plan before launch; the
  owner's real-iPhone check, which the owner does once all integrations are built (open item).
- 15 Dec 2026: sending workouts built (server and iPhone), behind the same flag.
- Not offered to the App Review account until it has a sample plan (it would be an empty feature otherwise).

## How it works
1. Connect (official OAuth, KROK never sees the password). The app calls `startIntervalsConnect`, opens the returned
   address in `ASWebAuthenticationSession` (callback scheme `krok-connect`, no app registration needed). KROK asks for
   `CALENDAR:READ,ACTIVITY:WRITE` (the person may untick either; the callback accepts a grant with at least one and stores
   what was granted), with PKCE (S256) and a single-use `state` kept 10 minutes in `intervalsAttempts/{sha256(state)}`.
2. Intervals.icu sends the browser to `https://krok-1d60a.web.app/connect/intervals/callback` (hosting rewrite to
   `intervalsCallback`). The callback consumes the state once, exchanges the code within Intervals.icu's 2 minutes,
   checks the scope, encrypts the token (Cloud KMS key `krok/intervals-token`, bound to the uid) and starts the import.
   It ends on `krok-connect://intervals?status=ok|denied|error`; the app then reads `intervalsConnectResult`.
3. Sync (`intervalsSyncTask`, runs as `krok-intervals-sync`, the only identity that can decrypt tokens; every 3 hours from
   `intervalsSchedule`). First import: 12 months back, 6 weeks ahead. Routine: 7 days back (back to the last good run after
   a gap), 6 weeks ahead. One call per 31 days: `GET /api/v1/athlete/{id}/events?category=WORKOUT,RACE_A,RACE_B,RACE_C&resolve=true`.
   A connection without calendar access reads nothing and is marked ok.
4. Disconnect (`disconnectIntervals`): hidden and its plans deleted at once; the sync identity then revokes the token
   (`DELETE /api/v1/disconnect-app`) and removes the connection and its delivery records (gives up after 5 tries; KROK
   keeps nothing usable). Account deletion: before the purge, `intervalsBeforeDelete` queues the revoke with the
   still-encrypted token (the purge removes the connection); `intervalsSyncTask` decrypts and revokes it. If queueing fails
   the purge stops and retries.

## Sending workouts (push; built 15 Dec 2026, behind the same flag)
1. The phone runs a second instance of the Strava queue (`StravaPush` with destination `.intervals`, its own store in
   Application Support/intervals): same source rules (`shared/strava-sources.json`), new workouts that ended after
   connecting, "All" or chosen types (an unticked type is skipped, never asked about), past year by hand from Recent
   workouts. It builds the FIT file (`FITEncoder.swift`) and calls `intervalsUpload` (runs as `krok-intervals-sync`).
2. The server never trusts the phone: connection version and `ACTIVITY:WRITE`, then the workout synced to KROK and allowed
   (`decideIcu`; no Strava neighbour rule), then `checkFit` against KROK's copy, then a claim on
   `users/{uid}/intervalsDeliveries/{workoutId}` (one in flight; a claim older than 10 min is taken over), then the
   **duplicate check**: `GET /api/v1/athlete/0/activities` from the day before to the day after, fields
   `id,start_date,start_date_local,elapsed_time,moving_time,external_id` only. Already there when an activity has
   `external_id krok-<workoutId>`, overlaps by more than half of the shorter, or (no length: Strava's placeholders) starts
   within 2 minutes. Only then `POST /api/v1/athlete/0/activities?external_id=krok-<workoutId>`.
3. Answers: 201 `processed`, 200 `duplicate` (Intervals.icu already had the identical file), `already_there`, other 4xx
   `failed`, no answer or 5xx `delivery_unknown` (never re-sent blindly: the next try runs the duplicate check first),
   401/403 set the connection to `reconnect`, 429 makes the phone retry after `Retry-After`. Nothing read is stored or logged.
4. Rate: OAuth apps share 100 calls per user per day (minimum 5,000 per app), 1/8 per 15 minutes. A send costs 2 calls.
   `intervals problem` with `check: rate_usage` fires when less than 30% of the daily allowance is left (`X-RateLimit-*`).

## Legal wording (approved by the owner 15 Dec 2026; published only at launch)
- **Privacy policy, "Who receives it":** "**Intervals.icu:** if you connect it from the KROK app, KROK reads your
  Intervals.icu calendar (planned workouts and races) so your AI assistant can compare plan and actual, and sends your
  workouts to your own Intervals.icu account: new workouts automatically (all of them, or only the types you choose), and
  any workout from the past year that you tap Sync on. Each one includes its type, times, full GPS route, heart rate, power,
  cadence, distance, elevation and calories. Before sending, KROK checks whether Intervals.icu already has that session and
  then doesn't send it. Intervals.icu Ltd (United Kingdom) is an independent controller of what it receives. KROK stores
  the access Intervals.icu gives it, encrypted with a key kept in the EU. Disconnecting in the app, or deleting your
  account, ends KROK's access and deletes the stored access and plans. Workouts already sent stay on Intervals.icu.
  KROK is not affiliated with Intervals.icu."
- **Legal basis:** explicit consent (Art. 9(2)(a)) given by tapping Connect Intervals.icu after the screen that says what is
  read and sent. The UK has an EU adequacy decision, so no further transfer safeguard is needed.
- **DPIA:** a section like Strava push's: same data sent; risk of duplicate sessions on Intervals.icu (mitigation: the
  duplicate check, `external_id`, no blind resend); token leak (mitigation: KMS bound to the uid, one identity, revoke on
  disconnect and deletion); retention: KROK's delivery record until disconnect or account deletion.
- **HealthKit sharing assessment:** Intervals.icu added beside Strava (user-initiated, to the user's own account).
- **Health permission text** (`ios/project.yml`, changed in this build): "If you connect Strava or Intervals.icu, KROK sends
  the new workouts you choose (with their route, heart rate and other measurements) to that account."

## What is stored (users/{uid}/plannedWorkouts/icu-{athleteId}-{eventId}, provider "intervals")
- `rowJson`: the event as Intervals.icu sent it, without fitness figures and bookkeeping (`icu_ctl`, `icu_atl`, `updated`...).
- `planHash`: what the coach prescribed (no resolved targets, thresholds or estimates). A change adds `history` (≤3);
  a new threshold that only moves the resolved targets does not.
- `preDay`: the version seen before the plan's day began anywhere (UTC+14). Comparisons use it, so an edit after the
  workout cannot rewrite what was prescribed; the AI is told `changed_after_the_day`.
- `removedAt`: set when a complete listing no longer has the event (a listing with unreadable events never removes).
  Hidden from the AI, kept so older comparisons still work. Back to null if the coach restores it.
- Events the coach hid from the athlete (`hide_from_athlete`) are never stored.

## What the AI sees
The coach's targets as written (`*_relative` with unit, `*_zone`), plus Intervals.icu's own absolute conversion labelled
`resolved_by: "Intervals.icu"` with `resolved_from` and the thresholds used (`resolved_with`). A distance step's time and
a timed step's distance are `estimate`s; totals of structured workouts are `estimated_totals`. Text-only workouts are
`structure_status: "text_only"`; races have `is_race` and `race_priority`. A step over 6 hours is flagged
`suspect_duration` ("400m" in Intervals.icu means 400 minutes; metres are "400mtr").
With both services connected, each plan carries its `source`, coverage is listed per service, and the same sport on
the same day in both services is `unresolved` (the AI asks; it never adds or picks).

## Real data shape (owner's test account, field names and formats only)
`start_date_local` "YYYY-MM-DDTHH:MM:SS" without offset (00:00:00 = no time); `id` integer; `created_by_id` equals
`athlete_id` when the athlete made it; races have `workout_doc: null`; text-only workouts have `workout_doc.steps: []`.
`resolve=true` adds `_hr` (bpm), `_power` (W), `_pace` (m/s, start = slower) and `_distance` (estimate) beside the coach's
targets; the doc carries `lthr`, `ftp`, `threshold_pace` (m/s). `category=WORKOUT` alone leaves out races.

## Terms that shape this (Intervals.icu API terms, effective 31 Dec 2026; owner approved 10 Dec 2026)
Storage, commercial and AI use allowed, no fee (4.2, 10.3, 12.1). KROK is an independent controller of the health data it
reads (6.1–6.3). Keep source flags for third-party data (7).

## Operating it
- Alert "Intervals.icu sync needs attention": log line `intervals problem` (API changed, key/identity broken, queueing failed,
  client secret missing, revoke given up; sending: `fit_rejected`, `delivery_unknown`, `rate_usage`, `revoke_on_delete`). One user's expired access is `intervals sync failed`, not an alert.
- Switch on for testers: set `INTERVALS_TESTERS` (deploy.sh default is the owner's label). For everyone: `INTERVALS_ENABLED=true`.
