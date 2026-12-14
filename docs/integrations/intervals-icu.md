<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Intervals.icu

- **Direction:** In + out
- **Status:** Read: built, OAuth app approved by Intervals.icu (13 Dec 2026), not launched. Push: not started (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #5: chase the pending app approval; confirm `ACTIVITY:WRITE` and `WELLNESS:READ` can be added; Step 2 (build while waiting) #2: build push behind the flag; launch read and push together
- **Existing doc (source of truth for what is built):** `docs/INTERVALS.md`
- **Official docs (start here):** https://forum.intervals.icu/t/intervals-icu-oauth-support/2759 · terms https://www.intervals.icu/api-terms/
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.6, §4.3

## Goal
Planned workouts (live once approved), then wellness/activities, then pushing completed Apple Watch workouts to Intervals.icu.

## What KROK reads
Today: calendar events (`CALENDAR:READ`). Next: activities, wellness (HRV, resting HR, sleep, weight), fitness/fatigue/form, FTP and zones; the full calendar (races, notes) as an option.

## What KROK sends
Completed workouts as FIT (`ACTIVITY:WRITE`). Activities that reach Intervals.icu through Strava show only a start time, so a direct push is real value for Apple Watch users.

## Sign-in and consent
OAuth already built (`docs/INTERVALS.md`); the server requires `CALENDAR:READ` and accepts extra scopes. Intervals.icu is not live yet, so add `ACTIVITY:WRITE` (and `WELLNESS:READ` if wellness is read) now and launch read and push together: nobody has to reconnect, and no scope is requested before the feature that uses it ships.

## Provider API (verify on the official developer docs before building)
See `docs/INTERVALS.md`. Push: `POST` activity upload endpoint; check Intervals.icu API docs for duplicates and limits.

## Access and owner tasks
KROK's OAuth app is pending approval. Owner: chase the approval; ask whether the scope list can change before approval.
Application text and route: `APPLICATIONS.md` §5. Checked 14 Dec 2026: scopes are requested in each sign-in, not registered on the app, so adding `ACTIVITY:WRITE` and `WELLNESS:READ` needs no change to the registration. Approval questions: support@intervals.icu.

## Risks and terms
Intervals.icu's terms allow AI use with consent but require respecting the upstream source: activities that came from Strava (stubs) or other restricted sources must not be read into KROK's AI tools.

## Duplicates and precedence
Push: skip workouts Intervals.icu already has (from Garmin, Strava or another sync), matched by start time. Tag KROK uploads (external id `krok-<workoutId>`) and ignore them when reading back.

## AI tools
Plan tools already service-neutral. Activities/wellness would add source-labelled rows.

## iPhone screens (mockup first)
Existing sheet; add a push section with Strava-style per-type choice.

## Definition of done
Every item of the shared checklist (README §3), plus: Read live for everyone; push live with delivery states and duplicate checks.

## Open decisions
- Read wellness and activities too, or only plans plus push?

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §5; route checked on the provider's site.
- 14 Dec 2026: Intervals.icu approved KROK's OAuth app (owner, 13 Dec 2026).
- 13 Dec 2026: Intervals.icu made the approved OAuth app "KROK" public at the owner's request.
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 2 (build while waiting) #2.
