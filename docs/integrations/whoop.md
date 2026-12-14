<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# WHOOP

- **Direction:** In
- **Status:** Owner to apply (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #2: apply to the WHOOP developer platform; ask about the connection cap; Step 3 (build once approved) #3
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.3

## Goal
WHOOP recovery, strain, sleep performance and workouts with heart-rate zones.

## What KROK reads
Recovery (score, HRV, resting heart rate, SpO2, skin temperature), sleep (stages, performance, consistency, respiratory rate), cycles/strain, workouts with zones, body measurements.

## What KROK sends
None.

## Sign-in and consent
OAuth 2 via `id.whoop.com` (scopes not visible before login; check the developer docs). The user never needs a developer account or a key.

## Provider API (verify on the official developer docs before building)
Webhooks. Sleep and recovery can arrive separately. History: what WHOOP serves.

## Access and owner tasks
WHOOP developer platform: a 10-member sandbox, then app approval (reported weeks to months). A connection cap has been hit by other apps; ask WHOOP what KROK's limit would be.

## Risks and terms
Approval delay and connection caps.

## Duplicates and precedence
WHOOP writes some workouts and sleep to Apple Health; workouts can duplicate. Never add WHOOP and Apple Health copies.

## AI tools
Daily and workout tools with source labels; recovery tool states the source.

## iPhone screens (mockup first)
Connect sheet, connected state.

## Definition of done
Every item of the shared checklist (README §3), plus: Approval past the sandbox; real-user verification including duplicate handling.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
