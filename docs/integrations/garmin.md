<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Garmin Connect

- **Direction:** In (+ out: workouts to the watch)
- **Status:** Built (export ZIP) behind `GARMIN_EXPORT_ENABLED=false` (PR #279, [plan](plans/garmin-export-zip.md)); live Garmin Health/Activity API still Applied (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #1: apply for Starter (form on the program overview); ask the Enterprise price; state the AI use; Step 3 (build once approved) #1
- **Official docs (start here):** https://developer.garmin.com/gc-developer-program/overview/
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.1

## Goal
Workouts with full detail (laps, power, FIT), sleep, HRV, stress, Body Battery, training load and VO2 max straight from Garmin, plus sending planned workouts to Garmin watches.

## What KROK reads
Activities (summary + FIT/detail), daily summaries, sleep, HRV, stress/Body Battery, body composition, SpO2/respiration, skin temperature. Not blood pressure and not Women's Health: KROK's privacy policy says KROK never reads ECG, reproductive health, glucose, insulin, blood pressure or medications; do not request or store them.

## What KROK sends
Planned workouts to the watch through Garmin's Training API ("Workout Import" permission). Garmin puts them on the device at its next sync.

## Sign-in and consent
OAuth 2 with PKCE at `connect.garmin.com/oauth2Confirm`, login on `sso.garmin.com`. The scope is empty: the user picks categories on Garmin's consent screen. Historical Data starts off, so KROK's own screen before Garmin's tells the user to switch it on (if KROK's tier includes history) and to leave Women's Health off.

## Provider API (verify on the official developer docs before building)
Tiers (official overview, checked Dec 2026): Personal (own data only, pull), **Starter** (push only, **no historical data**, limited users) and **Enterprise** (push or ping/pull, about a month or more of history, unlimited users, commercial terms by negotiation). On Starter, history can only come from the user's account export ZIP (read on the phone; send only health and activity files). App-wide rate limits; Training Readiness is not in the API. Re-delivery behaviour: not verified.

## Access and owner tasks
Applications are open (Starter has a request form; Enterprise is requested through the portal). Owner: apply for Starter now as 2ndOp Inc, ask what Enterprise costs, and state the AI use in the application (Garmin's terms ask for AI sub-processors to be disclosed; not verified).
Application text and route: `APPLICATIONS.md` §1. Garmin's Starter form (checked 14 Dec 2026) asks for every third party that processes Garmin data, including AI providers, and the expected user count.

## Risks and terms
Garmin's 2026 terms reportedly bar passing Garmin data to services Garmin hasn't approved in writing; an AI assistant could count. Garmin has cut off unapproved data access (Oct 2026) and owns TrainingPeaks. Do not build any password-based route.

## Duplicates and precedence
The same workout also arrives through Apple Health (Garmin Connect writes it there). Keep both rows, never add them together; extend `firebase/functions/src/query/dedupe.ts` rules so a Garmin-direct row wins over Garmin's Apple Health copy (more detail) while the Watch-wins rules for Apple Watch stay.

## AI tools
Existing workout and daily tools return Garmin rows with their source (`ext.garmin.*`). Provider-specific metrics are documented in `docs/DATA_CONTRACT.md` (matching Polar/Withings/Google Health/Wahoo; `shared/coverage.json` covers Apple Health types only). A send-to-watch tool would be KROK's first write tool (see `apple-watch-workouts.md`).

## iPhone screens (mockup first)
Connect sheet with the Historical Data explainer, connected state, optional "Import full history" (export ZIP picker) with progress, send-to-watch permission row.

## Definition of done
Every item of the shared checklist (README §3), plus: Garmin's written approval naming the AI use; connected in production for a real Garmin user; history path (Enterprise backfill or export ZIP) verified; duplicates with the Apple Health copy verified.

## Open decisions
- Starter (free, no history; export ZIP for the past) or Enterprise (paid, about a month of history)?
- Send planned workouts to Garmin watches too?

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §1; route checked on the provider's site.
- 14 Dec 2026: Starter application sent by the owner (`APPLICATIONS.md` §1). Waiting on Garmin.
- 14 Dec 2026: Garmin confirmed the Starter request was received and is being processed (a second automatic email says an account already exists for the sending address).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #1.
- 16 Dec 2026 (PR #279): Built the on-device Garmin Connect GDPR export-ZIP history importer behind `GARMIN_EXPORT_ENABLED=false` (pure-Swift ZIP64 + minimal FIT session/lap decoder, strict allowlist/denylist, server validation & `ext.garmin.*` storage, `GarminSheet`). Live Garmin Health/Activity API remains `Applied`.
