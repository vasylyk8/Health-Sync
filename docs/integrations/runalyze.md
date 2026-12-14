<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Runalyze

- **Direction:** In + out
- **Status:** Applied (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #15: ask for partner (multi-user) access, read and write; Step 3 (build once approved) #12
- **Official docs (start here):** https://runalyze.com/help/article/personal-api
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.16, §4.6

## Goal
Runalyze activities and wellness in; optionally push Apple Watch workouts and daily metrics to Runalyze.

## What KROK reads
Activities, sleep, HRV, resting HR, weight, body fat. Not blood pressure: KROK's privacy policy says KROK never reads ECG, reproductive health, glucose, insulin, blood pressure or medications; do not request or store them.

## What KROK sends
Workouts (FIT) and daily metrics (another phone app sends resting HR daily). Check write support in the Personal API.

## Sign-in and consent
Personal API tokens are for one user's own scripts. A multi-user app needs Runalyze partner access (reported: apply to Runalyze; the partner OAuth may be write-only). Confirm on Runalyze's help pages.

## Provider API (verify on the official developer docs before building)
Polling.

## Access and owner tasks
Owner: ask Runalyze for partner access, read and write.
Application text and route: `APPLICATIONS.md` §13. Partner credentials: email api@runalyze.com with the callback URL and logo.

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
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §13; route checked on the provider's site.
- 14 Dec 2026 (applied): the owner sent the application (`APPLICATIONS.md` §13).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #12.
