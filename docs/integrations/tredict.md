<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Tredict

- **Direction:** Out
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #19
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §4.7

## Goal
Push completed Apple Watch workouts to Tredict (German training platform; OAuth with write scopes (upload activity files, edit titles, create plans, upload body values)).

## What KROK reads
None.

## What KROK sends
Completed workouts as FIT, through the same pipeline as Strava (delivery states, per-type choice, no automatic re-send of unknown results).

## Sign-in and consent
Observed sign-in host: `tredict.com`. Prefer the provider's OAuth; never collect passwords in KROK.

## Provider API (verify on the official developer docs before building)
Check Tredict's developer docs for an upload API and duplicate handling.

## Access and owner tasks
Unknown. Owner: request API access when this integration's turn comes.

## Risks and terms
Small audience.

## Duplicates and precedence
Never send a workout the destination already has.

## AI tools
None.

## iPhone screens (mockup first)
Connect sheet and push section (shared design for all push destinations).

## Definition of done
Every item of the shared checklist (README §3), plus: Real-account upload verified.

## Log
- 14 Dec 2026: scope file created from the integrations research.
