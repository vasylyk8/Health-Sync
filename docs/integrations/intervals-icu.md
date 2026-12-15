<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Intervals.icu

- **Direction:** In + out
- **Status:** Built behind the flag (PR #240, 15 Dec 2026): read and push, not launched; turning it on is the owner's. Launch needs: reviewer sample plan; owner's real-iPhone check, done once all integrations are built (open item). Done: secrets, Require PKCE, legal wording (approved 15 Dec 2026, published at launch). OAuth app approved by Intervals.icu (13 Dec 2026) ([plan](plans/intervals-icu.md))
- **Build order (README §2):** Step 1 (apply now) #5: chase the pending app approval; confirm `ACTIVITY:WRITE` and `WELLNESS:READ` can be added; Step 2 (build while waiting) #2: build push behind the flag; launch read and push together
- **Existing doc (source of truth for what is built):** `docs/INTERVALS.md`
- **Official docs (start here):** https://forum.intervals.icu/t/intervals-icu-oauth-support/2759 · terms https://www.intervals.icu/api-terms/
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.6, §4.3

## Goal
Planned workouts (live once approved), then wellness/activities, then pushing completed Apple Watch workouts to Intervals.icu.

## What KROK reads
Today: calendar events (`CALENDAR:READ`). Not now (plan, decision 1): wellness has no source label and much of it comes from Garmin, Oura or WHOOP, whose AI terms KROK can't check per value; activities are mostly from watches whose AI approval is pending. Revisit as its own item once those approvals land.

## What KROK sends
Completed workouts as FIT (`ACTIVITY:WRITE`). Activities that reach Intervals.icu through Strava show only a start time, so a direct push is real value for Apple Watch users.

## Sign-in and consent
OAuth already built (`docs/INTERVALS.md`); the server requires `CALENDAR:READ` and accepts extra scopes. Intervals.icu is not live yet, so add `ACTIVITY:WRITE` now (not `WELLNESS:READ`: wellness isn't read) and launch read and push together: nobody has to reconnect, and no scope is requested before the feature that uses it ships.

## Provider API (verify on the official developer docs before building)
See `docs/INTERVALS.md`. Push: `POST /api/v1/athlete/0/activities` (multipart FIT, `external_id`, `device_name`); 201 created, 200 = identical file already there (Intervals.icu de-duplicates by file hash only). Rate limit about 100 calls per user per day, pooled per app (min 5,000), 1/8 per 15 min; 429 with Retry-After. Webhooks exist (activity, calendar) but are not needed for push. Checked on the official API spec and cookbook, 15 Dec 2026.

## Access and owner tasks
KROK's OAuth app was approved on 13 Dec 2026 (and made public). Done: "Require PKCE" ticked on the Manage App page; GitHub secrets `INTERVALS_CLIENT_ID` and `INTERVALS_CLIENT_SECRET` set.
Application text and route: `APPLICATIONS.md` §5. Checked 14 Dec 2026: scopes are requested in each sign-in, not registered on the app, so adding `ACTIVITY:WRITE` needs no change to the registration. Approval questions: support@intervals.icu.

## Risks and terms
Intervals.icu's terms allow AI use with consent but require respecting the upstream source: activities that came from Strava (stubs) or other restricted sources must not be read into KROK's AI tools.

## Duplicates and precedence
Push: skip workouts Intervals.icu already has (from Garmin, Strava or another sync), matched by start time. Tag KROK uploads (external id `krok-<workoutId>`) and ignore them when reading back.

## AI tools
Plan tools already service-neutral. Activities/wellness would add source-labelled rows.

## iPhone screens (mockup first)
Existing sheet; add a push section with Strava-style per-type choice.

## Definition of done
Every item of the shared checklist (README §3), plus: Read live for everyone; push live with delivery states and duplicate checks.

## Open decisions
- Read wellness and activities too, or only plans plus push? Recommended in the plan: plans plus push now (owner to confirm).

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §5; route checked on the provider's site.
- 14 Dec 2026: Intervals.icu approved KROK's OAuth app (owner, 13 Dec 2026).
- 13 Dec 2026: Intervals.icu made the approved OAuth app "KROK" public at the owner's request.
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 2 (build while waiting) #2.
- 15 Dec 2026: push plan written (`plans/intervals-icu.md`), mockup on the canvas page "Intervals.icu: send workouts"; scopes `CALENDAR:READ,ACTIVITY:WRITE` (no `WELLNESS:READ`).
- 15 Dec 2026: owner OK'd plan and mockup; audit fixes applied (account deletion now revokes the token); server part of sending built behind the flag.
- 15 Dec 2026: sending built on the iPhone too; second audit's findings fixed (reconnect keeps the chosen types, uncertain sends can be retried, missing calendar access offers Connect again); owner OK'd the screenshots; merged (PR #240), still behind the flag.
- 15 Dec 2026: owner approved the legal wording (published at launch); secrets and Require PKCE were already set. Real-iPhone check left open: the owner tests once all integrations are built.
