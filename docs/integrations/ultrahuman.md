<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Ultrahuman

- **Direction:** In
- **Status:** Owner to apply (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #13: apply to the Ultrahuman partner programme; Step 3 (build once approved) #12
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.13

## Goal
Ring sleep, recovery, HRV, temperature, and M1 glucose.

## What KROK reads
Sleep stages, HRV, resting HR, recovery, skin temperature, movement; glucose/HbA1c only if KROK decides to handle glucose.

## What KROK sends
None.

## Sign-in and consent
Ultrahuman login (`auth.ultrahuman.com`: passcode, Google, Apple; Apple Private Relay not supported). Users may need a six-character Access Code from the Ultrahuman app (Profile → Access Code).

## Provider API (verify on the official developer docs before building)
Polling. Day records can change after processing.

## Access and owner tasks
Partner application.

## Risks and terms
Glucose is a sensitive category (App Review, ChatGPT listing wording).

## Duplicates and precedence
Never add with Apple Health copies.

## AI tools
Daily rows with source.

## iPhone screens (mockup first)
Connect sheet with the access-code hint.

## Definition of done
Every item of the shared checklist (README §3), plus: Approval; real-user verification.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
