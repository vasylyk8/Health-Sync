<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Google Health (incl. Fitbit, Pixel Watch)

- **Direction:** In
- **Status:** Building: built behind `GOOGLE_HEALTH_ENABLED` (off by default, 16 Dec 2026); needs Google verification before real use; [plan](plans/google-health.md)
- **Build order (README §2):** Step 4 (later) #1: needs Google verification before real use
- **Official docs (start here):** https://developers.google.com/health · https://developers.google.com/terms/api-services-user-data-policy
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.7

## Goal
Fitbit and Pixel Watch data (sleep, HRV, Active Zone Minutes, exercise, SpO2, nutrition) straight from Google.

## What KROK reads
Activity and fitness (exercise, daily steps), sleep, health metrics and measurements (resting heart rate, HRV, SpO2, weight), all read-only. Nutrition is not requested (not needed for the first version).

## What KROK sends
None.

## Sign-in and consent
Google OAuth: `access_type=offline`, `prompt=consent`, PKCE S256; scopes `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`, `.sleep.readonly`, `.health_metrics_and_measurements.readonly`. Google lets users untick scopes: KROK reads only what was granted. The connect sheet's points are the in-app disclosure; Google's verification may ask for a fuller page.

## Provider API (verify on the official developer docs before building)
API v4 (`health.googleapis.com/v4`): `users/me/identity` (ACCOUNT_NOT_LINKED when no Google Health account), `users/me/dataTypes/{type}/dataPoints` with AIP-160 filters, `steps/dataPoints:dailyRollUp`. Notifications exist but are best-effort; KROK polls every 3 hours.

## Access and owner tasks
Google Health API: while unverified (testing, up to 100 users) refresh tokens expire after 7 days, so background sync needs verification plus a yearly CASA security assessment (about $500–4,500 a year).

## Risks and terms
Cost and yearly audit; Google's Limited Use rules on sending data to AI assistants must be cleared in verification. The Google Health iPhone app writes exercise, sleep and steps to Apple Health (which metrics exactly: not verified), so much of the value already reaches KROK.

## Duplicates and precedence
Same records arrive via Apple Health from the Google Health app. Never add them.

## AI tools
Source-labelled rows.

## iPhone screens (mockup first)
Disclosure page, Google consent, connected state.

## Definition of done
Every item of the shared checklist (README §3), plus: Verification and CASA passed; real-user verification.

## Open decisions
- Worth the yearly security audit cost (CASA, about $500–4,500 a year)? Needed before more than 100 users and before refresh tokens stop expiring weekly.
- Approve the drafted privacy policy, Limited Use statement and DPIA wording.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 16 Dec 2026: built behind `GOOGLE_HEALTH_ENABLED` (off by default) in the owner's overnight queue: OAuth + PKCE, polling sync of exercise, sleep, resting HR, HRV (as `hrvRmssd`), SpO2, weight and steps into `ext.googlehealth.*`; iPhone sheet; draft legal text; launch steps in `LAUNCH_CHECKLIST.md`. Not checked against a real Google Health account.
