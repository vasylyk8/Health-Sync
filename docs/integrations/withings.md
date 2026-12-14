<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Withings

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #2
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.10

## Goal
Body composition detail, blood pressure, ECG and sleep from Withings devices.

## What KROK reads
Weight and body composition, blood pressure, sleep, steps/activity, workouts, ECG, temperature, SpO2.

## What KROK sends
None.

## Sign-in and consent
OAuth 2 at `account.withings.com/oauth2_user/login`, scopes `user.info,user.metrics,user.activity,user.sleepevents`.

## Provider API (verify on the official developer docs before building)
Notifications. Shared scales: only measurements assigned to the connected person profile arrive; say so in the app.

## Access and owner tasks
Self-serve developer account (EU cloud).

## Risks and terms
Low added value: Withings already writes most data to Apple Health.

## Duplicates and precedence
Never add Withings and Apple Health copies.

## AI tools
Daily-context rows with source.

## iPhone screens (mockup first)
Connect sheet, connected state.

## Definition of done
Every item of the shared checklist (README §3), plus: Real-user verification.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
