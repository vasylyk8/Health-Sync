<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Withings

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #2
- **Official docs (start here):** https://developer.withings.com
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.10

## Goal
Body composition detail, blood pressure, ECG and sleep from Withings devices.

## What KROK reads
Weight and body composition, sleep, steps/activity, workouts, temperature, SpO2. Not blood pressure or ECG: KROK's privacy policy says KROK never reads ECG, reproductive health, glucose, insulin, blood pressure or medications; do not request or store them.

## What KROK sends
None.

## Sign-in and consent
OAuth 2: authorize `account.withings.com/oauth2_user/authorize2`, scopes `user.metrics,user.activity,user.sleepevents` (skip `user.info` unless needed).

## Provider API (verify on the official developer docs before building)
Notifications. Shared scales: only measurements assigned to the connected person profile arrive; say so in the app.

## Access and owner tasks
Self-serve developer account (EU cloud).

## Risks and terms
Low added value (Withings writes most data to Apple Health). Read Withings' API terms on AI use.

## Duplicates and precedence
Never add Withings and Apple Health copies.

## AI tools
Daily-context rows with source.

## iPhone screens (mockup first)
Connect sheet, connected state.

## Definition of done
Every item of the shared checklist (README §3), plus: Real-user verification.

## Open decisions
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
