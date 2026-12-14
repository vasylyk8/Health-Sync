<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Intervals.icu

- **Direction:** In + out
- **Status:** Read: built, waiting on Intervals.icu approval. Push: not started (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #5: chase the pending app approval; ask to add `ACTIVITY:WRITE` and `WELLNESS:READ` now; Step 2 (build while waiting) #1: add the extra scopes and the push code behind the flag now, so it goes live the day approval lands
- **Existing doc (source of truth for what is built):** `docs/INTERVALS.md`
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.6, §4.3

## Goal
Planned workouts (live once approved), then wellness/activities, then pushing completed Apple Watch workouts to Intervals.icu.

## What KROK reads
Today: calendar events (`CALENDAR:READ`). Next: activities, wellness (HRV, resting HR, sleep, weight), fitness/fatigue/form, FTP and zones; the full calendar (races, notes) as an option.

## What KROK sends
Completed workouts as FIT (`ACTIVITY:WRITE`). Activities that reach Intervals.icu through Strava show only a start time, so a direct push is real value for Apple Watch users.

## Sign-in and consent
OAuth already built (`docs/INTERVALS.md`). Add `ACTIVITY:WRITE` (and `WELLNESS:READ`, `SETTINGS:READ` if reading more) **before** users connect, so nobody has to reconnect later.

## Provider API (verify on the official developer docs before building)
See `docs/INTERVALS.md`. Push: `POST` activity upload endpoint; check Intervals.icu API docs for duplicates and limits.

## Access and owner tasks
KROK's OAuth app is pending approval. Owner: chase the approval; ask whether the scope list can change before approval.

## Risks and terms
Changing scopes after launch forces reconnects.

## Duplicates and precedence
Push: never send a workout Intervals.icu already has from Strava or Garmin (check by start time); reuse Strava's overlap rule.

## AI tools
Plan tools already service-neutral. Activities/wellness would add source-labelled rows.

## iPhone screens (mockup first)
Existing sheet; add a push section with Strava-style per-type choice.

## Definition of done
Every item of the shared checklist (README §3), plus: Read live for everyone; push live with delivery states and duplicate checks.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
