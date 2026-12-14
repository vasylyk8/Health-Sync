<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Lyfta

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 2 (build while waiting) #5
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.15

## Goal
Sets, reps, weights and estimated one-rep max from Lyfta.

## What KROK reads
Workouts with exercises and sets, personal records, estimated 1RM (labelled as an estimate).

## What KROK sends
None.

## Sign-in and consent
User pastes an API key from Lyfta's API Access page (`my.lyfta.app/community/api`; shown once).

## Provider API (verify on the official developer docs before building)
Polling.

## Access and owner tasks
Self-serve.

## Risks and terms
Key storage (KMS, as Hevy).

## Duplicates and precedence
Link to the Apple Health strength workout, never add.

## AI tools
Same as Hevy (build Hevy first and reuse).

## iPhone screens (mockup first)
Connect sheet with key field.

## Definition of done
Every item of the shared checklist (README §3), plus: Real-user verification.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
