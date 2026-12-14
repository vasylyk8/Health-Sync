<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Nightscout

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #7
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.18

## Goal
CGM glucose, insulin/carb treatments and pump status for people with diabetes.

## What KROK reads
Entries (glucose), treatments, device status.

## What KROK sends
None.

## Sign-in and consent
User enters their HTTPS Nightscout URL and a token with only the readable role.

## Provider API (verify on the official developer docs before building)
Polling (daily is enough for history; more often for recency).

## Access and owner tasks
Self-serve (user's own server).

## Risks and terms
KROK reads no glucose today: new sensitive category, privacy policy, DPIA and App Review changes. AI directory listings are strict about glucose wording.

## Duplicates and precedence
CGM apps also write glucose to Apple Health; never add.

## AI tools
New glucose metrics; contract update.

## iPhone screens (mockup first)
Connect sheet with two fields and a read-only-token explainer.

## Definition of done
Every item of the shared checklist (README §3), plus: Owner decision on handling glucose; legal text approved; real-user verification.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
