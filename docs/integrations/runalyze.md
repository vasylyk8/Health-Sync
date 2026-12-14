<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Runalyze

- **Direction:** In + out
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #3
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.16, §4.6

## Goal
Runalyze activities and wellness in; optionally push Apple Watch workouts and daily metrics to Runalyze.

## What KROK reads
Activities, sleep, HRV, resting HR, weight, body fat, blood pressure.

## What KROK sends
Workouts (FIT) and daily metrics (another phone app sends resting HR daily). Check write support in the Personal API.

## Sign-in and consent
Personal API token (Settings → Personal API, enable read access, long expiry). **Requires Runalyze Supporter or Premium.**

## Provider API (verify on the official developer docs before building)
Polling.

## Access and owner tasks
Self-serve.

## Risks and terms
Token expiry; paid tier.

## Duplicates and precedence
Never add with Apple Health copies.

## AI tools
Rows with source.

## iPhone screens (mockup first)
Connect sheet with token field; push uses the per-type choice.

## Definition of done
Every item of the shared checklist (README §3), plus: Real-user verification.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
