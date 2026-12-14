<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# AI Endurance

- **Direction:** Out
- **Status:** Declined for now (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #11
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.7

## Goal
Push completed Apple Watch workouts to AI Endurance (AI endurance coaching).

## What KROK reads
None.

## What KROK sends
Completed workouts as FIT, through the same pipeline as Strava (delivery states, per-type choice, no automatic re-send of unknown results).

## Sign-in and consent
Observed sign-in host: `aiendurance.com`. Prefer the provider's OAuth; never collect passwords in KROK.

## Provider API (verify on the official developer docs before building)
Check AI Endurance's developer docs for an upload API and duplicate handling.

## Access and owner tasks
Unknown. Ask in step 1 (a Claude session drafts the email; the owner sends it).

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
- 14 Dec 2026 (applied): the owner sent the message in `APPLICATIONS.md` §18.3.
- 14 Dec 2026 (reply): AI Endurance declined for now: Apple Watch workouts already reach it through other apps and it is building its own Apple Health integration. It would look again if KROK sees real demand from shared users. Parked.
