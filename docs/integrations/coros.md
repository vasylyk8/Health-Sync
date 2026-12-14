<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# COROS

- **Direction:** Out
- **Status:** Owner to apply (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #14: ask COROS for Open Platform access (workout upload); Step 3 (build once approved) #13
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §4.7

## Goal
Push completed Apple Watch workouts to COROS (Watch maker's platform).

## What KROK reads
None.

## What KROK sends
Completed workouts as FIT, through the same pipeline as Strava (delivery states, per-type choice, no automatic re-send of unknown results).

## Sign-in and consent
Observed sign-in host: `open.coros.com` ("COROS Open Platform" consent, mentions access to previous workouts within 24 hours). Prefer the provider's OAuth; never collect passwords in KROK.

## Provider API (verify on the official developer docs before building)
Check COROS's developer docs for an upload API and duplicate handling.

## Access and owner tasks
Partner approval. Owner: request API access when this integration's turn comes.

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
