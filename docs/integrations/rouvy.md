<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# ROUVY

- **Direction:** In
- **Status:** Applied (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #17: ask for partner API access; Step 3 (build once approved) #13
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.14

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
Reported: commercial partner API. Owner: ask ROUVY.
Application text and route: `APPLICATIONS.md` §15. No developer page found (14 Dec 2026); ask through rouvy.com/contact-us.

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
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §15; route checked on the provider's site.
- 14 Dec 2026 (applied): the owner sent the application (`APPLICATIONS.md` §15).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #13.
