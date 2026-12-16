<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Wahoo

- **Direction:** In
- **Status:** Built behind `WAHOO_ENABLED` (off by default); [plan](plans/wahoo.md)
- **Build order (README §2):** Step 1 (apply now) #13: apply to Wahoo; ask about AI use; Step 3 (build once approved) #11
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.12

## Goal
Rides with power, Normalized Power, TSS, cadence and power zones from Wahoo Cloud.

## What KROK reads
Completed Wahoo workout summaries (`ext.wahoo.workout`) and cycling power zones (`ext.wahoo.daily`). FIT files / GPS tracks are not downloaded (Wahoo API Agreement restricts storing geographic location). Third-party workouts (`fitness_app_id >= 1000`) are skipped. Training plans (`plans_read`) require Wahoo's separate Plans entitlement (`partnerships@wahoofitness.com`) and are deferred until requested.

## What KROK sends
Nothing (read-only).

## Sign-in and consent
OAuth 2.0 at `api.wahooligan.com/oauth/authorize` (confidential server client with single-use hashed `state`); scopes `user_read workouts_read power_zones_read offline_data`. Revokes via `DELETE /v1/permissions`.

## Provider API (verify on the official developer docs before building)
Verified against `https://cloud-api.wahooligan.com/` (Dec 2026): `workout_summary` webhooks (`/connect/wahoo/webhook`, verified via `webhook_token`) + 3-hour scheduled poll + weekly 2-year reconciliation. Access tokens expire in 2 h; 10 unrevoked tokens per user limit (refresh only immediately before an API call). Cloud records only (not KICKR or sensors directly).

## Access and owner tasks
Wahoo approval workflow (Production app approved 14 Dec 2026). Pre-launch setup (client ID/secret, webhook URL/token, real-account test, enabling `WAHOO_ENABLED`) is in `LAUNCH_CHECKLIST.md`.

## Risks and terms
Wahoo API Agreement read; FIT/GPS files are excluded to comply with location restrictions, and KROK's Production approval explicitly covered AI use (`APPLICATIONS.md` §11).

## Duplicates and precedence
Never add Wahoo and Apple Health copies. Stored in `ext.wahoo.workout` and `ext.wahoo.daily` via §2a foundation.

## AI tools
Workout rows (`get_workouts`, `get_workout`, `get_training_load`) and power zones (`get_daily_context` under `other_sources`), source-labelled `"Wahoo"`.

## iPhone screens (mockup first)
Connect sheet (`WahooSheet.swift`), matching the approved OAuth sheet pattern.

## Definition of done
Every item of the shared checklist (README §3), plus: Approval (done); real-user verification (in `LAUNCH_CHECKLIST.md`).

## Open decisions
- Optional follow-up: request the Wahoo Plans entitlement (`partnerships@wahoofitness.com`) if users ask for Wahoo training plans.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §11; route checked on the provider's site.
- 14 Dec 2026 (applied): the owner sent the application (`APPLICATIONS.md` §11).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #11.
- 14 Dec 2026 (reply): Wahoo approved KROK's Cloud API application as a Production app. The application stated the AI use (`APPLICATIONS.md` §11); still read Wahoo's API terms in full before building. Ready to build in its turn (step 3), after the §2a foundation.
- 16 Dec 2026: built behind `WAHOO_ENABLED=false` (PR #265); official docs verified (no FIT/GPS storage, 10-token rule, webhook + 3 h poll, `plans_read` deferred pending Wahoo Plans entitlement). Pre-launch steps added to `LAUNCH_CHECKLIST.md`.
