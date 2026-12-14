<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Concept2 Logbook

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #4
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.11

## Goal
RowErg, SkiErg and BikeErg results with splits and stroke rate.

## What KROK reads
Logbook results: date, type, distance, time, split pace, stroke rate, heart rate.

## What KROK sends
None.

## Sign-in and consent
OAuth at `log.concept2.com/oauth/authorize`, scope `user:read,results:read`.

## Provider API (verify on the official developer docs before building)
Notifications. Results must be in the Online Logbook (ErgData) first. Summaries, not guaranteed stroke-by-stroke.

## Access and owner tasks
Unknown: check Concept2's API page.

## Risks and terms
Small audience.

## Duplicates and precedence
ErgData can write to Apple Health; link, never add.

## AI tools
Workout rows with source.

## iPhone screens (mockup first)
Connect sheet.

## Definition of done
Every item of the shared checklist (README §3), plus: Real-user verification.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
