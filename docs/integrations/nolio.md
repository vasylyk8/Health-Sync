<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Nolio

- **Direction:** Out
- **Status:** Built behind `NOLIO_ENABLED=false` (PR #275, 16 Dec 2026); [plan](plans/nolio.md)
- **Build order (README §2):** Step 4 (later) #17
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.7

## Goal
Push completed Apple Watch workouts to Nolio (French coaching platform).

## What KROK reads
Pre-upload duplicate check only: KROK lists realized workouts (`GET /api/v2/real/trainings/`) and competitions (`GET /api/v2/real/competitions/`) around the workout date to skip duplicates. Nothing from Nolio is stored in KROK or shown to AI assistants.

## What KROK sends
Completed workouts as FIT, through the same pipeline as Strava (delivery states, per-type choice, no automatic re-send of unknown results).

## Sign-in and consent
Official Nolio OAuth 2.0 Authorization Code + PKCE (`GET https://www.nolio.io/api/authorize/`, `POST https://www.nolio.io/api/token/`, `POST https://www.nolio.io/api/deauthorize/`) with scopes `real:read real:write`. Redirect URI: `https://krok-1d60a.web.app/connect/nolio/callback`. Never collects passwords.

## Provider API (verify on the official developer docs before building)
Verified on `https://www.nolio.io/api/v2/openapi.json` and `NolioApp/NolioAPI-Documentation`:
- Import endpoint: `POST https://www.nolio.io/api/v2/real/trainings/import/` (`Content-Type: application/json`, `{ format: "fit", data: "<base64>", title }`, returns `202 Accepted`).
- Pre-upload dedupe: v2 removed `id_partner`, so KROK queries `GET /api/v2/real/trainings/` and `GET /api/v2/real/competitions/` before importing.
- Token lifecycle: 24h access tokens and single-use rotated refresh tokens (zero grace period, serialized per user via Firestore transaction lease).
- Branding/display requirement: `"Compatible with Nolio."` shown on the Nolio screen (API Terms §13.3).

## Access and owner tasks
Requires creating a Nolio v2 Partner App (`https://www.nolio.io/customize/?show=27`), requesting a Connector exception under API Terms §3.3, adding `NOLIO_CLIENT_ID` and `NOLIO_CLIENT_SECRET`, and completing `LAUNCH_CHECKLIST.md` before turning `NOLIO_ENABLED=true`.

## Risks and terms
France (EU/EEA) — no non-EU transfer. Covered in draft Privacy Policy and DPIA (`docs/legal/`). Refresh-token zero-grace rotation mitigated by serialized transaction refresh locking.

## Duplicates and precedence
Never send a workout Nolio already has (checked via `real/trainings/` and `real/competitions/` overlap before uploading). `delivery_unknown` is never automatically re-sent.

## AI tools
None.

## iPhone screens (mockup first)
Connect sheet and push section (`NolioSheet.swift`, shared push sheet layout + `"Compatible with Nolio."` notice). Simulator screenshot checked in CI; owner mockup/legal sign-off deferred per autonomous build instructions and listed in `LAUNCH_CHECKLIST.md`.

## Definition of done
Every item of the shared checklist (README §3), plus: Real-account upload verified on iPhone after Partner App approval.

## Open decisions
- Owner approval of draft Privacy Policy & DPIA wording and media-kit/Connector approval before turning `NOLIO_ENABLED=true`.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applied): the owner sent the message in `APPLICATIONS.md` §18.9.
- 14 Dec 2026 (reply): Nolio asked KROK to create a Nolio account and apply through its app partner program (https://www.nolio.io/customize/?show=27). Owner task.
- 16 Dec 2026: Built server (API v2 OAuth+PKCE, serialized refresh rotation, pre-upload overlap check, JSON base64 FIT import), iOS (`NolioSheet`), alert & legal drafts behind `NOLIO_ENABLED=false` (PR #275). Pending Partner App keys, legal sign-off, and real iPhone check (`LAUNCH_CHECKLIST.md`).
