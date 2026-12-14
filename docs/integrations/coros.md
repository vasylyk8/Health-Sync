<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# COROS

- **Direction:** Out
- **Status:** Applied (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #18: ask for Open Platform access (workout upload); Step 3 (build once approved) #14
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.7

## Goal
Push completed Apple Watch workouts to COROS (Watch maker's platform).

## What KROK reads
None.

## What KROK sends
Completed workouts as FIT, through the same pipeline as Strava (delivery states, per-type choice, no automatic re-send of unknown results).

## Sign-in and consent
Observed sign-in host: `open.coros.com` ("COROS Open Platform" consent, mentions access to previous workouts within 24 hours). Prefer the provider's OAuth; never collect passwords in KROK.

## Provider API (verify on the official developer docs before building)
Check COROS's developer docs for an upload API and duplicate handling.

## Access and owner tasks
Partner approval. Ask in step 1 (a Claude session drafts the email; the owner sends it).
Application text and route: `APPLICATIONS.md` §16. COROS's application: form plus email to api@coros.com; COROS says the Partner API is for platforms with an established user base.

## Risks and terms
Small audience. Non-EU services: the transfer must be covered in the privacy policy.

## Duplicates and precedence
Never send a workout the destination already has.

## AI tools
None.

## iPhone screens (mockup first)
Connect sheet and push section (shared design for all push destinations).

## Definition of done
Every item of the shared checklist (README §3), plus: Real-account upload verified.

## Open decisions
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §16; route checked on the provider's site.
- 14 Dec 2026 (applied): the owner sent the application (`APPLICATIONS.md` §16).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #14.
