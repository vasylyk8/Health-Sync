<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Airthings

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #6
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.17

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
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
