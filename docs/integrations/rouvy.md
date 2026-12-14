<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# ROUVY

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #5
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.14

## Goal
Indoor rides with power and FIT, and FTP.

## What KROK reads
Rides (power, HR, cadence, speed, NP/IF/TSS when present, FIT), FTP.

## What KROK sends
None.

## Sign-in and consent
OAuth consent on `account.rouvy.com`, scopes `profile:read activities:read`.

## Provider API (verify on the official developer docs before building)
Notifications. Only the last year of rides is served; reconcile deleted rides daily.

## Access and owner tasks
Unknown: ask ROUVY.

## Risks and terms
Small audience.

## Duplicates and precedence
Never add with Apple Health copies.

## AI tools
Workout rows.

## iPhone screens (mockup first)
Connect sheet.

## Definition of done
Every item of the shared checklist (README §3), plus: Real-user verification.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
