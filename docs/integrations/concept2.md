<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Concept2 Logbook

- **Direction:** In
- **Status:** Owner to apply (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #16: apply for live Logbook API access; Step 3 (build once approved) #15
- **Official docs (start here):** https://log.concept2.com/developers/documentation/
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.11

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
Reported: the live Logbook API needs Concept2's approval (a development server is open). Owner: apply.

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
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
