<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Komoot

- **Direction:** Out
- **Status:** Declined by Komoot (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #19: ask for partner access (workout upload; reportedly rare for software-only apps); Step 4 (later) #30: dropped (owner, 14 Dec 2026) after Komoot declined
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.7

## Goal
Push completed Apple Watch workouts to Komoot (Route planning for hiking and cycling).

## What KROK reads
None.

## What KROK sends
Completed workouts as FIT, through the same pipeline as Strava (delivery states, per-type choice, no automatic re-send of unknown results).

## Sign-in and consent
Observed sign-in host: `komoot.com` (email, Google, Apple, Facebook). Prefer the provider's OAuth; never collect passwords in KROK.

## Provider API (verify on the official developer docs before building)
Check Komoot's developer docs for an upload API and duplicate handling.

## Access and owner tasks
Partner access. Ask in step 1 (a Claude session drafts the email; the owner sends it).
Application text and route: `APPLICATIONS.md` §17. Partner-only API; contact through komoot.business.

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
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §17; route checked on the provider's site.
- 14 Dec 2026 (applied): the owner sent the application (`APPLICATIONS.md` §17).
- 14 Dec 2026: Komoot declined the partner request ("we're not able to move forward at this time"; it supports "a limited number of selected collaborations"). Parked.
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 4 (later) #30.
