<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Garmin Connect

- **Direction:** In (+ out: workouts to the watch)
- **Status:** Owner to apply (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #1: apply to the Garmin Connect Developer Program (reported paused: apply anyway and ask to be queued); Step 3 (build once approved) #2
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.1

## Goal
Workouts with full detail (laps, power, FIT), sleep, HRV, stress, Body Battery, training load and VO2 max straight from Garmin, plus sending planned workouts to Garmin watches.

## What KROK reads
Activities (summary + FIT/detail), daily summaries, sleep, HRV, stress/Body Battery, body composition, blood pressure, SpO2/respiration, skin temperature. Decide which of these go into existing daily-context metrics vs new Garmin-only metrics (keep provider field names; don't invent scores).

## What KROK sends
Planned workouts to the watch through Garmin's Training API ("Workout Import" permission). Garmin puts them on the device at its next sync.

## Sign-in and consent
OAuth 2 with PKCE at `connect.garmin.com/oauth2Confirm`, login on `sso.garmin.com`. The scope is empty: the user picks categories on Garmin's consent screen (Activities, Women's Health, Daily Health Stats, Historical Data). **Historical Data starts off**, and without it Garmin sends nothing recorded before today, so KROK needs its own screen before Garmin's that tells the user to switch it on.

## Provider API (verify on the official developer docs before building)
Push after the device syncs (Garmin pings, server fetches). Backfill capped at roughly the last 31 days whatever the user grants. Full history only from the user's Garmin account export ZIP (Garmin Account Data Management → Export Your Data), which can be read on the phone and only the health/activity files sent. App-wide rate limit; a full sync needs many paced requests. Training Readiness is not in the API. Garmin does not re-deliver the same period twice. Verify all of this in the Garmin Connect Developer Program docs.

## Access and owner tasks
Garmin Connect Developer Program (company application). **Reported paused for new applications (Sep 2026).** Owner: apply as 2ndOp Inc and ask about AI-assistant use explicitly.

## Risks and terms
Garmin's 2026 terms reportedly bar passing Garmin data to services Garmin hasn't approved in writing; an AI assistant could count. Garmin has cut off unapproved data access (Oct 2026) and owns TrainingPeaks. Do not build any password-based route.

## Duplicates and precedence
The same workout also arrives through Apple Health (Garmin Connect writes it there). Keep both rows, never add them together; extend `firebase/functions/src/query/dedupe.ts` rules so a Garmin-direct row wins over Garmin's Apple Health copy (more detail) while the Watch-wins rules for Apple Watch stay.

## AI tools
Existing workout and daily tools return Garmin rows with their source. New metrics need `docs/DATA_CONTRACT.md` and `shared/coverage.json` entries. A send-to-watch tool would be KROK's first write tool (see `apple-watch-workouts.md`).

## iPhone screens (mockup first)
Connect sheet with the Historical Data explainer, connected state, optional "Import full history" (export ZIP picker) with progress, send-to-watch permission row.

## Definition of done
Every item of the shared checklist (README §3), plus: Connected in production for at least one real Garmin user; 31-day backfill plus export import verified on a real export; duplicates with the Apple Health copy verified; Garmin's written approval on file.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
