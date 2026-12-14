<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Concept2 Logbook

- **Direction:** In
- **Status:** Not started (no approval needed to read) (14 Dec 2026)
- **Build order (README §2):** Step 1 #16: nothing to send (read-only needs no approval); Step 2 (build while waiting) #5: moved up from step 3 (owner, 14 Dec 2026); after the foundation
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
Application text and route: `APPLICATIONS.md` §14. Corrected 14 Dec 2026: Concept2's docs say read-only apps can use the live API directly; approval is needed only for writing. No application: register a client in Concept2's API Key portal at build time.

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
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §14; route checked on the provider's site.
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 2 (build while waiting) #5.
