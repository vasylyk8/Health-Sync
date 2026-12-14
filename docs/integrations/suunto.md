<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Suunto

- **Direction:** In + out
- **Status:** Owner to apply (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #4: apply to the Suunto partner program; Step 3 (build once approved) #5
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.5, §4.7

## Goal
Suunto workouts with the FIT file and routes, sleep and recovery; optionally send Apple Watch workouts to Suunto.

## What KROK reads
Workouts (FIT: laps, pool lengths, pauses, zones, beat-to-beat), routes, sleep, recovery, daily steps and calories.

## What KROK sends
Optional: completed workouts as FIT (other phone apps offer this).

## Sign-in and consent
OAuth 2 at `cloudapi-oauth.suunto.com` (empty scope observed; login with Suunto app account, Facebook or Apple).

## Provider API (verify on the official developer docs before building)
Webhooks. History per data type; training and daily records can cover different dates. Only fields present in the shared record exist.

## Access and owner tasks
Suunto partner program: approval, companies only. Owner: apply as 2ndOp Inc.

## Risks and terms
Approval.

## Duplicates and precedence
Suunto writes to Apple Health; never add the copies.

## AI tools
Workout tools with Suunto source.

## iPhone screens (mockup first)
Connect sheet, connected state; push uses the Strava-style per-type choice.

## Definition of done
Every item of the shared checklist (README §3), plus: Approval; real-user read verified; push (if built) verified with delivery states.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
