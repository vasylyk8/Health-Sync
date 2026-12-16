<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Xert

- **Direction:** Out
- **Status:** Built behind `XERT_ENABLED=false` (PR #270, 16 Dec 2026); [plan](plans/xert.md)
- **Build order (README §2):** Step 4 (later) #12
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.7

## Goal
Push completed Apple Watch workouts to Xert (Cycling fitness analysis).

## What KROK reads
None.

## What KROK sends
Completed workouts as FIT, through the same pipeline as Strava (delivery states, per-type choice, no automatic re-send of unknown results).

## Sign-in and consent
Official Xert OAuth 2.0 Authorization Code flow (`https://www.xertonline.com/oauth/authorize`, `POST /oauth/token`, `POST /oauth/revoke`, scope `activities:write`). Never collects passwords.

## Provider API (verify on the official developer docs before building)
Verified on `https://www.xertonline.com/API.html` (v2.1): multipart FIT upload `POST /oauth/v2/upload` with `external_id` idempotency, polled via `GET /oauth/v2/upload/{path}` until `completed`, `duplicate`, or `failed`.

## Access and owner tasks
Register KROK under **Integrations > Partner Apps** on `xertonline.com`, add `XERT_CLIENT_ID` and `XERT_CLIENT_SECRET` to GitHub secrets, review legal wording, and verify a real-account upload (see `LAUNCH_CHECKLIST.md`).

## Risks and terms
Small audience. Non-EU service (Canada): covered in draft Privacy Policy & DPIA. Xert terms bar using Xert data for AI — KROK is strictly push-only and never reads Xert data.

## Duplicates and precedence
Idempotent `external_id = "krok-<workoutId>"` plus Xert's native `duplicate` status.

## AI tools
None.

## iPhone screens (mockup first)
Connect sheet and push section (`XertSheet.swift`, `Logo-xert.imageset`).

## Definition of done
Every item of the shared checklist (README §3), plus: Real-account upload verified.

## Open decisions
- None.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 16 Dec 2026: built behind `XERT_ENABLED=false` (PR #270) using Xert v2.1 official OAuth (`activities:write`) and `POST /oauth/v2/upload` with `external_id` idempotency; awaiting Partner App registration & real-account upload check.
