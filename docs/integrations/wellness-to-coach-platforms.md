<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Daily wellness to coach platforms

- **Direction:** Out
- **Status:** Built for Intervals.icu behind `WELLNESS_EXPORT_ENABLED` (off by default); [plan](plans/wellness-to-coach-platforms.md)
- **Build order (README §2):** Step 3 (build once approved) #8: with the first coach-platform approval
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.8

## Goal
Send daily resting heart rate, HRV (SDNN) and SpO2 to the athlete's coach platform.

## What KROK reads
Existing Apple Health `daily` rows (`restingHr`, `hrv` SDNN, `spo2Avg`). Never sends `ext.*` provider rows.

## What KROK sends
Daily resting heart rate (`restingHR`), HRV SDNN (`hrvSDNN` — never RMSSD `hrv`) and SpO2 (`spO2`), once a day (3-day rolling lookback, deduplicated by payload hash), per-metric switches (**all off by default**, decided by owner 15 Dec 2026). First platform: **Intervals.icu** (`PUT /api/v1/athlete/0/wellness/{date}`). Final Surge, TrainingPeaks, TrainAsONE and Runalyze plug in once approved. No glucose, ECG, blood pressure, reproductive health or medications.

## Sign-in and consent
Uses each platform's OAuth connection (`WELLNESS:WRITE` on Intervals.icu, requested only when `WELLNESS_EXPORT_ENABLED` is offered; optional on the consent screen).

## Provider API (verify on the official developer docs before building)
Intervals.icu: `PUT /api/v1/athlete/0/wellness/{YYYY-MM-DD}?localDate={YYYY-MM-DD}` (JSON, omitting any disabled or missing field so nothing is nulled out).

## Access and owner tasks
Intervals.icu OAuth app approved (13 Dec 2026; scopes are requested at sign-in). Pre-launch verification is in `LAUNCH_CHECKLIST.md`.

## Risks and terms
Health data leaving KROK: explicit opt-in per metric (all off by default); draft Privacy Policy and DPIA wording added for owner review before launch.

## Duplicates and precedence
Apple Health `daily` rows only; `wellnessSent` hash per day avoids redundant PUTs.

## AI tools
None.

## iPhone screens (mockup first)
Per-metric switches inside `IntervalsSheet.swift` under **Daily wellness** (only shown when `WELLNESS_EXPORT_ENABLED` is offered).

## Definition of done
Every item of the shared checklist (README §3), plus: Shipped for Intervals.icu with draft consent text ready for owner approval (`LAUNCH_CHECKLIST.md`).

## Open decisions
- Resolved (owner, 15 Dec 2026): resting heart rate, HRV (SDNN), and SpO2, all off by default per platform.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 16 Dec 2026: built for Intervals.icu behind `WELLNESS_EXPORT_ENABLED=false` (PR #266); pre-launch steps added to `LAUNCH_CHECKLIST.md`.
