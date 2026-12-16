<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Airthings

- **Direction:** In
- **Status:** Built behind `AIRTHINGS_ENABLED` (off), 16 Dec 2026, PR #272. Airthings' written OK is a blocking launch step; not yet checked with a real Airthings account; [plan](plans/airthings.md)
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
Self-serve for personal use only. A third-party service like KROK needs Airthings' written OK (see Risks and terms and the plan).

## Risks and terms
- **Blocking before launch (16 Dec 2026; built anyway on the owner's word, flag off):** the Consumer API documentation (consumer-api-doc.airthings.com) says consumers get "the limited read-only consumer version of the api, for personal use only", with one API client per consumer. Airthings' standard Terms of Use (airthings.com/terms-of-use, updated 7 Jul 2026) say the Products and Services are "intended only to be used by Customers and Partners (if authorized by the Customer)" and "You agree not to allow any unauthorized third-party access to the Products or Services". KROK holding a user's client ID and secret and reading on its server would be third-party access. The business integration API (developer-business.airthings.com) is only for paid Airthings for Business accounts and "solely for your internal business purposes".
- Not health data; would need a new data category and consent wording.

## Duplicates and precedence
None.

## AI tools
New environment metrics; contract update.

## iPhone screens (mockup first)
Connect sheet with two fields.

## Definition of done
Every item of the shared checklist (README §3), plus: Real-user verification.

## Open decisions
- Owner: send Airthings the question in the plan (`plans/airthings.md`) and keep the flag off until they say yes.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 16 Dec 2026: read Airthings' consumer API docs and terms in the owner's overnight queue: the consumer API is for personal use only and the terms forbid unauthorized third-party access, so not built; drafted the question to Airthings in `plans/airthings.md`.
- 16 Dec 2026 (later): the owner asked to build it anyway. Built behind `AIRTHINGS_ENABLED` (off): API-client sheet, KMS-encrypted credentials, hourly history into local days per room, `air` group for the AI. Written OK from Airthings still blocks launch (`LAUNCH_CHECKLIST.md`).
