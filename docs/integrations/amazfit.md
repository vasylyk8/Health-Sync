<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Amazfit (Zepp)

- **Direction:** In
- **Status:** Applied (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #12: apply to Zepp/Amazfit; ask about AI use; Step 3 (build once approved) #10
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.9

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
Application text and route: `APPLICATIONS.md` §10. No public partner programme found (14 Dec 2026); the request goes to developer@zepp.com.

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
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §10; route checked on the provider's site.
- 14 Dec 2026 (applied): the owner sent the application (`APPLICATIONS.md` §10).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #10.
