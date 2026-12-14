<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Polar

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 2 (build while waiting) #4
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.4

## Goal
Polar training sessions with full detail, Nightly Recharge, cardio load, sleep and continuous heart rate.

## What KROK reads
Training sessions (HR samples, routes, FIT), sleep, Nightly Recharge, cardio/training load, SleepWise, continuous heart rate, temperature, ECG/tests, physical info (weight, VO2 max, max HR, thresholds).

## What KROK sends
None (check whether Polar accepts planned workouts; not researched).

## Sign-in and consent
OAuth 2 at `auth.polar.com/oauth/authorize`. Polar has two separate authorizations: AccessLink live sync (notifications, ~30 days) and a newer full-history API with `:read` scopes (activity, sleep, training_sessions, nightly_recharge, continuous_samples, ppi_data, temperature_measurement, skin_contact, tests, sports, training_targets, profile, calendar, devices). One does not grant the other. Aim for one KROK screen that runs both consents in a row.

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
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
