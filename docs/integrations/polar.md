<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Polar

- **Direction:** In
- **Status:** Building (15 Dec 2026 — built behind `POLAR_ENABLED=false`; [plan](plans/polar.md))
- **Build order (README §2):** Step 2 (build while waiting) #4: after the step 2 foundation (own storage, duplicate rules)
- **Official docs (start here):** https://www.polar.com/polar-api-v4 and https://www.polar.com/accesslink-api/
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.4

## Goal
Polar training sessions with full detail, Nightly Recharge, cardio load, sleep and continuous heart rate.

## What KROK reads
Training sessions (laps, strength sets, training load), sleep stages and Sleep Score, Nightly Recharge (RMSSD as `hrvRmssd`, RRI, breathing, ANS), cardio load, SleepWise (alertness and circadian bedtime), daily steps (single-device selection), sleep/skin temperature, physical info (weight, VO2 max, max/resting HR, thresholds, FTP). Not ECG (`tests:read`) or `profile:read`: KROK's privacy policy says KROK never reads ECG, reproductive health, glucose, insulin, blood pressure or medications; do not request or store them.

## What KROK sends
None (read-only).

## Sign-in and consent
Two separate authorizations on one `PolarSheet`: Full history via AccessLink Dynamic API v4 (`auth.polar.com/oauth/authorize`, 7 `:read` scopes excluding `profile:read` and `tests:read`, refreshable 12 h tokens, up to 1 year progressive backfill) and Live sync via AccessLink v3 (`flow.polar.com/oauth2/authorization`, `accesslink.read_all`, user registration call, webhooks at `/connect/polar/webhook`, Cardio Load and SleepWise). Verified on Polar's official v4 docs (15 Dec 2026) that v4 does not yet cover webhooks, Cardio Load or SleepWise.

## Provider API (verify on the official developer docs before building)
Verified 15 Dec 2026: v4 (`https://www.polaraccesslink.com/v4/data`, 3,000 req/15 min, 100,000 req/24 h) serves full history by date range; v3 (`https://www.polaraccesslink.com/v3/`) serves webhooks (HMAC-SHA256 `Polar-Webhook-Signature`), Cardio Load and SleepWise.

## Access and owner tasks
Polar AccessLink: self-serve and free at `https://admin.polaraccesslink.com` (redirect URI: `https://krok-1d60a.web.app/connect/polar/callback`; webhook URL: `https://krok-1d60a.web.app/connect/polar/webhook`). Add `POLAR_CLIENT_ID`, `POLAR_CLIENT_SECRET` (plus optional `POLAR_V3_CLIENT_ID`, `POLAR_V3_CLIENT_SECRET`, `POLAR_WEBHOOK_SECRET`) as GitHub secrets before turning `POLAR_ENABLED=true`.

## Risks and terms
Polar API Limited License Agreement (updated 22 Aug 2025) read in full: no AI/ML restriction, Polar Electro Oy is in Finland (EU), must credit Polar as source (§3.1.5), non-compete (§2.2), termination at will (§8.3), Finnish law (§13.7). Owner approved terms and real Polar logo (15 Dec 2026). Two authorizations can leave partial states; `PolarSheet` shows each independently.

## Duplicates and precedence
Polar Flow can write to Apple Health; never add the two. Handled by `query/dedupe.ts` (Apple Watch > Polar direct > Polar Flow's Apple Health copy) and single-device Polar step selection (`selectPolarDaySteps`).

## AI tools
Workout (`get_workouts`, `get_workout`, `get_training_load`) and daily (`get_daily_context` `other_sources`) tools with Polar source.

## iPhone screens (mockup first)
`PolarSheet` (two-step connect, connected, partial and reconnect states) + Polar row with logo in `ConnectionsView`. Screenshots added to `ScreenshotUITests.swift`.

## Definition of done
Every item of the shared checklist (README §3), plus: Both authorizations work for a real Polar user; history import verified.

## Open decisions
- None open (owner approved two sign-ins, Polar logo, and Polar terms/privacy on 15 Dec 2026).

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 2 (build while waiting) #4.
- 15 Dec 2026: official Polar v4/v3 docs and Polar API Limited License Agreement read in full; plan audited by Codex (2 P2 findings fixed); owner chose two sign-ins (v4 + v3), actual Polar logo, and approved terms/privacy; built behind `POLAR_ENABLED=false`.
