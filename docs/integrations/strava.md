<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Strava

- **Direction:** Out
- **Status:** Live (pilot, 10-athlete cap) (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #8: chase the review that lifts the 10-athlete cap; Step 2 (build while waiting) #6: possible additions only (off choice, body weight)
- **Existing doc (source of truth for what is built):** `docs/STRAVA.md`
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §4.1

## Goal
Automatic, selective push of Apple Health workouts to Strava.

## What KROK reads
None (KROK never reads Strava).

## What KROK sends
Built (see `docs/STRAVA.md`). Possible additions: an "off" choice for automatic sending (today all/some), body weight upload (other apps send it daily; owner decision).

## Sign-in and consent
Built.

## Provider API (verify on the official developer docs before building)
Built.

## Access and owner tasks
Strava review to lift the 10-athlete cap. Owner: submit/chase the review.

## Risks and terms
See `docs/STRAVA.md`.

## Duplicates and precedence
Built (server overlap checks).

## AI tools
None (never read by AI tools).

## iPhone screens (mockup first)
Existing.

## Definition of done
Every item of the shared checklist (README §3), plus: Cap lifted; any additions shipped with screenshots.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
