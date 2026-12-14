<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Strava

- **Direction:** Out
- **Status:** Live (pilot, 10-athlete cap) (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #9: chase the review that lifts the 10-athlete cap and the AI question in `docs/STRAVA.md`; Step 2 (build while waiting) #7: small additions only, when needed
- **Existing doc (source of truth for what is built):** `docs/STRAVA.md`
- **Official docs (start here):** https://developers.strava.com/docs/reference/ · policy https://www.strava.com/legal/api_policy
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.1

## Goal
Automatic, selective push of Apple Health workouts to Strava.

## What KROK reads
None (KROK never reads Strava).

## What KROK sends
Built (see `docs/STRAVA.md`). Possible later: an "off" choice for automatic sending. Body weight upload needs a new `profile:write` permission (everyone reconnects): only after the athlete cap is lifted, and only if the owner wants it.

## Sign-in and consent
Built.

## Provider API (verify on the official developer docs before building)
Built.

## Access and owner tasks
Strava review to lift the 10-athlete cap. Owner: submit/chase the review.

## Risks and terms
Strava's API policy (effective 1 Jun 2026) bans Strava data in AI tools. KROK never reads Strava, but it does read workouts the Strava app writes into Apple Health; whether those count is the open question in `docs/STRAVA.md`. Keep KROK-sent workouts tagged so they are never read back as Strava data.

## Duplicates and precedence
Built (server overlap checks).

## AI tools
None (never read by AI tools).

## iPhone screens (mockup first)
Existing.

## Definition of done
Every item of the shared checklist (README §3), plus: Cap lifted; any additions shipped with screenshots.

## Open decisions
- Add body weight upload (everyone reconnects)?
- Add an "off" choice for automatic sending?

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applied): the owner had already sent the AI question (`APPLICATIONS.md` §9) a few days earlier, with 2 athletes connected.
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 2 (build while waiting) #7.
