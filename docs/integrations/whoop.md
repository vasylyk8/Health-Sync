<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# WHOOP

- **Direction:** In
- **Status:** Applied: WHOOP support could not approve the AI use and pointed to the App Approval process and Developer Dashboard (needs a WHOOP device and membership) (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #2: apply; ask in writing whether sending a user's data to their own AI assistant is allowed (terms §4.2); Step 3 (build once approved) #5: only with WHOOP's written OK on AI use
- **Official docs (start here):** https://developer.whoop.com/docs/developing/oauth/ · terms https://developer.whoop.com/api-terms-of-use
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.3

## Goal
WHOOP recovery, strain, sleep performance and workouts with heart-rate zones.

## What KROK reads
Recovery (score, HRV, resting heart rate, SpO2, skin temperature), sleep (stages, performance, consistency, respiratory rate), cycles/strain, workouts with zones, body measurements.

## What KROK sends
None.

## Sign-in and consent
OAuth 2: authorize `https://api.prod.whoop.com/oauth/oauth2/auth`, token `.../oauth2/token`. Request `offline` for a refresh token (each refresh invalidates the old tokens). Scope list: see the API docs (reported `read:recovery`, `read:cycles`, `read:workout`, `read:sleep`, `read:body_measurement`; skip `read:profile`).

## Provider API (verify on the official developer docs before building)
Webhooks (v2; v1 removed). Sleep and recovery can arrive separately. Reported limits 100 requests/minute, 10,000/day.

## Access and owner tasks
WHOOP developer platform: 10-member sandbox, then approval in tiers. Owner: apply and ask WHOOP in writing whether a user sending their own data to their own AI assistant is allowed. Build nothing until they say yes.
Application text and route: `APPLICATIONS.md` §2. Checked 14 Dec 2026: every WHOOP developer must own a WHOOP device with a membership, and WHOOP accepts contact only through the Developer Dashboard and its Support page. Ask the AI question there before buying.

## Risks and terms
**WHOOP's API terms (effective 6 Oct 2026) §4.2.3 bar using WHOOP data to develop any AI or machine-learning "model, application, or system"**, and §4.2.1 bars exposing data to third parties without the user's explicit opt-in. KROK's purpose may fall under this. Also: no medical advice (§3.1), connection caps (§1.5).

## Duplicates and precedence
WHOOP writes some workouts and sleep to Apple Health; workouts can duplicate. Never add WHOOP and Apple Health copies.

## AI tools
Daily and workout tools with source labels; recovery tool states the source.

## iPhone screens (mockup first)
Connect sheet, connected state.

## Definition of done
Every item of the shared checklist (README §3), plus: WHOOP's written OK for the AI use; approval past the sandbox; real-user verification including duplicates.

## Open decisions
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §2; route checked on the provider's site.
- 14 Dec 2026: AI question sent by the owner through WHOOP member support (no developer account: the owner has no WHOOP device). Waiting on WHOOP.
- 14 Dec 2026: WHOOP member support replied that it can't confirm approval of this use and pointed to WHOOP's App Approval process and the Developer Dashboard sign-up. Next step needs a WHOOP device and membership.
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #5.
