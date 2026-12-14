<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Polar

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 2 (build while waiting) #4: after the step 2 foundation (own storage, duplicate rules)
- **Official docs (start here):** https://www.polar.com/accesslink-api/
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.4

## Goal
Polar training sessions with full detail, Nightly Recharge, cardio load, sleep and continuous heart rate.

## What KROK reads
Training sessions (HR samples, routes, FIT), sleep, Nightly Recharge, cardio/training load, SleepWise, continuous heart rate, temperature, physical info (weight, VO2 max, max HR, thresholds). Not ECG or `tests` scopes: KROK's privacy policy says KROK never reads ECG, reproductive health, glucose, insulin, blood pressure or medications; do not request or store them.

## What KROK sends
None (check whether Polar accepts planned workouts; not researched).

## Sign-in and consent
Two separate authorizations: AccessLink v3 (live notifications, ~30 days, `accesslink.read_all`, user registration call; authorize at `flow.polar.com/oauth2/authorization`) and the newer v4 API (`:read` scopes, years of history; authorize at `auth.polar.com/oauth/authorize`). Request only the `:read` scopes KROK uses. Aim for one KROK screen that runs both consents in a row; verify whether v4 alone now covers notifications.

## Provider API (verify on the official developer docs before building)
Webhooks for new data. Live window ~30 days; history API goes back years. Verify which API serves what on Polar's developer site.

## Access and owner tasks
Polar AccessLink: self-serve and free.

## Risks and terms
Two authorizations confuse users; partial connection states must be visible.

## Duplicates and precedence
Polar Flow can write to Apple Health; never add the two.

## AI tools
Workout and daily tools with Polar source.

## iPhone screens (mockup first)
Connect sheet (both authorizations), connected state showing each.

## Definition of done
Every item of the shared checklist (README §3), plus: Both authorizations work for a real Polar user; history import verified.

## Open decisions
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 2 (build while waiting) #4.
