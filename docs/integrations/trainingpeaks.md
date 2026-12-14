<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# TrainingPeaks

- **Direction:** In + out
- **Status:** Partner application not sent (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #7: send the partner application (text in `docs/plans/PLAN_SERVICES_BUILD_PLAN.md`), including workout upload and wellness; Step 3 (build once approved) #6
- **Existing doc (source of truth for what is built):** `docs/plans/PLAN_SERVICES_BUILD_PLAN.md`
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §4.4

## Goal
Read the athlete's TrainingPeaks plan and push completed Apple Watch workouts (and optional daily wellness) to TrainingPeaks for their coach.

## What KROK reads
Planned workouts (official API only).

## What KROK sends
Completed workouts (FIT); daily wellness (HRV, resting HR, SpO2, glucose summary are accepted from other apps).

## Sign-in and consent
Official OAuth at `oauth.trainingpeaks.com` ("<App> is requesting permission to access your account").

## Provider API (verify on the official developer docs before building)
Partner API docs after approval. Terms limit storing TrainingPeaks data to 7 days.

## Access and owner tasks
Partner approval. Owner: send the application in `docs/plans/PLAN_SERVICES_BUILD_PLAN.md`, adding workout upload and wellness as features.

## Risks and terms
Garmin owns TrainingPeaks (Jul 2026). No unofficial login (owner decision). 7-day storage limit shapes the plan design.

## Duplicates and precedence
Push: never resend; reuse Strava's rules.

## AI tools
Plan tools unchanged (service-neutral).

## iPhone screens (mockup first)
Connect sheet, push section.

## Definition of done
Every item of the shared checklist (README §3), plus: Approval; read and push live.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
