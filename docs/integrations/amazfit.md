<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Amazfit (Zepp)

- **Direction:** In
- **Status:** Owner to apply (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #11: apply to Zepp/Amazfit; Step 3 (build once approved) #10
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.9

## Goal
Amazfit sleep, HRV, workouts with FIT and body composition.

## What KROK reads
Sleep, HRV and heart rate, steps, workouts with FIT, body composition.

## What KROK sends
None.

## Sign-in and consent
OAuth through the Zepp account (`user.zepp.com`).

## Provider API (verify on the official developer docs before building)
Push after device sync. Coverage depends on device and category.

## Access and owner tasks
Zepp/Amazfit must review and approve the app.

## Risks and terms
Approval out of KROK's hands.

## Duplicates and precedence
Zepp writes to Apple Health; never add.

## AI tools
Source-labelled rows.

## iPhone screens (mockup first)
Connect sheet, connected state.

## Definition of done
Every item of the shared checklist (README §3), plus: Approval; real-user verification.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
