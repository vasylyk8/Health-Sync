<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Daily wellness to coach platforms

- **Direction:** Out
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 3 (build once approved) #7: build with the first coach-platform approval
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §4.8

## Goal
Send daily resting heart rate, HRV, SpO2 (and optionally a glucose summary) to the athlete's coach platform.

## What KROK reads
Existing daily rows.

## What KROK sends
Final Surge and TrainingPeaks accept glucose summary, RHR, SpO2 and HRV from other apps; TrainAsONE and Runalyze take RHR; Strava takes body weight. Daily averages only, once a day, per-metric switches (off by default).

## Sign-in and consent
Uses each platform's connection.

## Provider API (verify on the official developer docs before building)
Per platform.

## Access and owner tasks
Part of the Final Surge and TrainingPeaks partner requests.

## Risks and terms
Health data leaving KROK: explicit consent per metric; glucose only if KROK reads glucose.

## Duplicates and precedence
None.

## AI tools
None.

## iPhone screens (mockup first)
Per-metric switches inside each platform's sheet.

## Definition of done
Every item of the shared checklist (README §3), plus: Shipped for at least one platform with consent text approved.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
