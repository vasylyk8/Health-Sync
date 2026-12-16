<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Ride with GPS

- **Direction:** Out
- **Status:** Built behind `RWGPS_ENABLED=false` (PR #271, 16 Dec 2026); [plan](plans/ride-with-gps.md)
- **Build order (README §2):** Step 4 (later) #13
- **Official docs (start here):** https://ridewithgps.com/api/v1/doc/getting_started/authentication
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.7

## Goal
Push completed Apple Watch workouts to Ride with GPS (Cycling route platform).

## What KROK reads
None.

## What KROK sends
Completed workouts as FIT, through the same pipeline as Strava (delivery states, per-type choice, no automatic re-send of unknown results).

## Sign-in and consent
Ride with GPS has an official OAuth 2.0 flow (`https://ridewithgps.com/oauth/authorize`, `POST /oauth/token.json`, `POST /oauth/revoke.json`). Never collect passwords in KROK.

## Provider API (verify on the official developer docs before building)
Verified on official API v1 docs (16 Dec 2026): `POST https://ridewithgps.com/api/v1/trips.json` (multipart FIT upload, HTTP 202 returning a `task.id`), polled via `GET https://ridewithgps.com/api/v1/tasks/{id}.json` until `status === "completed"` (`items[].item_id` or `errors[].code === "duplicate"`).

## Access and owner tasks
Register an OAuth client with Ride with GPS (`https://ridewithgps.com/api`), set redirect URI `https://krok-1d60a.web.app/connect/rwgps/callback`, and add `RWGPS_CLIENT_ID` and `RWGPS_CLIENT_SECRET` in GitHub Actions secrets. See `docs/integrations/LAUNCH_CHECKLIST.md`.

## Risks and terms
Small audience. US-based service: non-EU transfer covered in draft Privacy Policy & DPIA wording (awaiting owner sign-off before turning flag on).

## Duplicates and precedence
Never send a workout the destination already has. Atomic Firestore delivery claim per workout + Ride with GPS server-side duplicate error detection; `delivery_unknown` is never auto-resent.

## AI tools
None.

## iPhone screens (mockup first)
Connect sheet and push section (`RideWithGPSSheet.swift`, shared design for all push destinations).

## Definition of done
Every item of the shared checklist (README §3), plus: Real-account upload verified (in `LAUNCH_CHECKLIST.md` once OAuth credentials are added).

## Open decisions
- None remaining for build. Pre-launch items (OAuth app registration, legal wording sign-off, real-iPhone verification) are in `docs/integrations/LAUNCH_CHECKLIST.md`.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 16 Dec 2026: built behind `RWGPS_ENABLED=false` in PR #271 (official OAuth 2.0 + API v1 FIT upload with async task polling, dedicated KMS key & push SA, iOS `RideWithGPSSheet`, unit & UI tests).
