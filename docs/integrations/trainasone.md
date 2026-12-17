<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# TrainAsONE

- **Direction:** Out
- **Status:** Interested: TrainAsONE sent its partner API pack; register KROK by email to get a client ID and secret (17 Dec 2026)
- **Build order (README §2):** Step 4 (later) #10
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.7

## Goal
Push completed Apple Watch workouts to TrainAsONE (AI running plans (UK); also takes resting heart rate daily).

## What KROK reads
None.

## What KROK sends
Completed workouts as FIT, through the same pipeline as Strava (delivery states, per-type choice, no automatic re-send of unknown results).

## Sign-in and consent
Observed sign-in host: `beta.trainasone.com`. Prefer the provider's OAuth; never collect passwords in KROK.

## Provider API (verify on the official developer docs before building)
Partner API pack received 17 Dec 2026 (shared privately with approved partners; kept out of this public repo, ask the owner). In short: standard OAuth 2 authorization-code flow with a long-lived token, FIT activity upload, a metrics upload (resting heart rate and similar), and token revocation. The pack gives only an integration (beta) base URL, and documents de-duplication for metrics but not for activity uploads, so KROK must keep its own record of what it sent. Ask TrainAsONE for the production URL and their duplicate behaviour (`APPLICATIONS.md` §18.2).

## Access and owner tasks
TrainAsONE registers partner apps by email to api@trainasone.com. Owner: send the registration in `APPLICATIONS.md` §18.2 (redirect URI `https://krok-1d60a.web.app/connect/trainasone/callback`). Keep the client secret they send in the password manager; never paste it into the repo or chat. The pack also offers a password grant: KROK never uses it (no passwords in KROK).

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
- 14 Dec 2026 (applied): the owner sent the message in `APPLICATIONS.md` §18.2.
- 17 Dec 2026 (reply): TrainAsONE welcomed the integration and sent its external API pack (OAuth 2, FIT upload, metrics upload). Registration email drafted in `APPLICATIONS.md` §18.2; the owner sends it. Build stays in its turn (Step 4 #10).
