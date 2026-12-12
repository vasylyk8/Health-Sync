# Intervals.icu training plan

Intervals.icu plans reach the AI through the same plan tools as Final Surge (`get_planned_workouts`, `compare_plan_to_actual`,
`compare_workout_intervals`). Plan: `docs/plans/PLAN_SERVICES_BUILD_PLAN.md`.

## Status (10 Dec 2026)
- Server built and tested (unit tests, Firestore emulator, and the reader checked against the owner's test account). Not deployed.
- Off for everyone (`INTERVALS_ENABLED=false`); `INTERVALS_TESTERS` (labels, as for Final Surge) would see it once switched on.
- Waiting on: Intervals.icu approving KROK's OAuth app (status "Pending"), then the client id and secret as GitHub secrets
  `INTERVALS_CLIENT_ID` and `INTERVALS_CLIENT_SECRET`; the iPhone sheet; privacy text approved by the owner.
- Not offered to the App Review account until it has a sample plan (it would be an empty feature otherwise).

## How it works
1. Connect (official OAuth, KROK never sees the password). The app calls `startIntervalsConnect`, opens the returned
   address in `ASWebAuthenticationSession` (callback scheme `krok-connect`, no app registration needed). KROK asks for
   `CALENDAR:READ` only, with PKCE (S256) and a single-use `state` kept 10 minutes in `intervalsAttempts/{sha256(state)}`.
2. Intervals.icu sends the browser to `https://krok-1d60a.web.app/connect/intervals/callback` (hosting rewrite to
   `intervalsCallback`). The callback consumes the state once, exchanges the code within Intervals.icu's 2 minutes,
   checks the scope, encrypts the token (Cloud KMS key `krok/intervals-token`, bound to the uid) and starts the import.
   It ends on `krok-connect://intervals?status=ok|denied|error`; the app then reads `intervalsConnectResult`.
3. Sync (`intervalsSyncTask`, runs as `krok-intervals-sync`, the only identity that can decrypt tokens; every 3 hours from
   `intervalsSchedule`). First import: 12 months back, 6 weeks ahead. Routine: 7 days back (back to the last good run after
   a gap), 6 weeks ahead. One call per 31 days: `GET /api/v1/athlete/{id}/events?category=WORKOUT,RACE_A,RACE_B,RACE_C&resolve=true`.
4. Disconnect (`disconnectIntervals`): hidden and its plans deleted at once; the sync identity then revokes the token
   (`DELETE /api/v1/disconnect-app`) and removes the connection (gives up after 5 tries; KROK keeps nothing usable).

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
  client secret missing, revoke given up). One user's expired access is `intervals sync failed`, not an alert.
- Switch on for testers: set `INTERVALS_TESTERS` (deploy.sh default is the owner's label). For everyone: `INTERVALS_ENABLED=true`.
