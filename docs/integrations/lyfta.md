<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Lyfta

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 2 (build while waiting) #6: check Lyfta's terms first; after the foundation
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.15

## Goal
Sets, reps, weights and estimated one-rep max from Lyfta.

## What KROK reads
Workouts with exercises and sets, personal records, estimated 1RM (labelled as an estimate).

## What KROK sends
None.

## Sign-in and consent
User pastes an API key from Lyfta's API Access page (`my.lyfta.app/community/api`; shown once). Check Lyfta's terms for multi-user apps and AI use first (Hevy, the closest equivalent, requires OAuth and approval).

## Provider API (verify on the official developer docs before building)
Polling.

## Access and owner tasks
Check terms before building; apply if needed.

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
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 2 (build while waiting) #6.
