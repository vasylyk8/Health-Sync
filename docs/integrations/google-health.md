<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Google Health (incl. Fitbit, Pixel Watch)

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #1: needs Google verification before real use
- **Official docs (start here):** https://developers.google.com/health · https://developers.google.com/terms/api-services-user-data-policy
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.7

## Goal
Fitbit and Pixel Watch data (sleep, HRV, Active Zone Minutes, exercise, SpO2, nutrition) straight from Google.

## What KROK reads
Activity and fitness, sleep, health metrics and measurements, nutrition (all read-only).

## What KROK sends
None.

## Sign-in and consent
Google OAuth: `access_type=offline`, `prompt=consent`, PKCE S256; scopes `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`, `.sleep.readonly`, `.health_metrics_and_measurements.readonly`, `.nutrition.readonly`. Show a KROK disclosure page before Google's consent, as Google's Limited Use rules expect.

## Provider API (verify on the official developer docs before building)
Notifications for new data. Long histories take hours to import.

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
- Worth the yearly security audit cost?

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
