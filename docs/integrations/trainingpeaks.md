<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# TrainingPeaks

- **Direction:** In + out
- **Status:** Applied (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #8: send the updated application in `docs/plans/PLAN_SERVICES_BUILD_PLAN.md` (read, upload, wellness, AI use, 7-day limits); Step 3 (build once approved) #7
- **Existing doc (source of truth for what is built):** `docs/plans/PLAN_SERVICES_BUILD_PLAN.md`
- **Official docs (start here):** https://api.trainingpeaks.com/request-access · https://github.com/TrainingPeaks/PartnersAPI/wiki
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.4

## Goal
Read the athlete's TrainingPeaks plan and push completed Apple Watch workouts (and optional daily wellness) to TrainingPeaks for their coach.

## What KROK reads
Planned workouts (official API only).

## What KROK sends
Completed workouts (FIT); daily wellness (HRV, resting HR, SpO2, glucose summary are accepted from other apps).

## Sign-in and consent
Official OAuth at `oauth.trainingpeaks.com` ("<App> is requesting permission to access your account").

## Provider API (verify on the official developer docs before building)
Partner API docs after approval. Reported limits: stored data 7 days; planned workouts readable from 7 days back to 7 days ahead. KROK's plan window is longer, so the application asks for written exceptions.

## Access and owner tasks
Partner approval. Owner: send the application in `docs/plans/PLAN_SERVICES_BUILD_PLAN.md` (updated to ask for plan reading, workout upload and daily wellness).
Application text and route: `APPLICATIONS.md` §8. Checked 14 Dec 2026: the request page says TrainingPeaks is not taking new API partners for now but still accepts the form.

## Risks and terms
Garmin owns TrainingPeaks (Jul 2026). No unofficial login (owner decision). 7-day storage limit shapes the plan design.

## Duplicates and precedence
Push: never resend; reuse Strava's rules.

## AI tools
Plan tools unchanged (service-neutral).

## iPhone screens (mockup first)
Connect sheet, push section.

## Definition of done
Every item of the shared checklist (README §3), plus: Approval with the AI use stated; read and push live.

## Open decisions
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §8; route checked on the provider's site.
- 14 Dec 2026 (applied): the owner sent the application (`APPLICATIONS.md` §8).
