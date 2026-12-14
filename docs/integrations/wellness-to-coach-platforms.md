<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Daily wellness to coach platforms

- **Direction:** Out
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 3 (build once approved) #8: with the first coach-platform approval
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.8

## Goal
Send daily resting heart rate, HRV and SpO2 to the athlete's coach platform.

## What KROK reads
Existing daily rows.

## What KROK sends
Daily resting heart rate, HRV and SpO2 (daily values from KROK's existing daily rows), once a day, per-metric switches (off by default). Final Surge, TrainingPeaks, TrainAsONE and Runalyze accept some of these from other apps. No glucose: KROK's privacy policy says KROK never reads ECG, reproductive health, glucose, insulin, blood pressure or medications; do not request or store them.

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
- Which metrics, and on by default per platform or off?

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
