<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Airthings

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #3
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.17

## Goal
Indoor air quality (radon, CO2, VOC, PM, temperature, humidity) next to sleep.

## What KROK reads
Per-device readings, each device/room identifiable.

## What KROK sends
None.

## Sign-in and consent
User creates an API client (Client Credentials flow) in the Airthings dashboard and pastes Client ID and Secret.

## Provider API (verify on the official developer docs before building)
Polling. Per-device history may be available (reported Dec 2026); otherwise a CSV export import with device and time zone.

## Access and owner tasks
Self-serve.

## Risks and terms
Not health data; needs a new data category and consent wording.

## Duplicates and precedence
None.

## AI tools
New environment metrics; contract update.

## iPhone screens (mockup first)
Connect sheet with two fields.

## Definition of done
Every item of the shared checklist (README §3), plus: Real-user verification.

## Open decisions
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
