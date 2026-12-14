<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Google Health (incl. Fitbit, Pixel Watch)

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #1: self-serve up to 100 users; yearly audit after that
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.7

## Goal
Fitbit and Pixel Watch data (sleep, HRV, Active Zone Minutes, exercise, SpO2, nutrition) straight from Google.

## What KROK reads
Activity and fitness, sleep, health metrics and measurements, nutrition (all read-only).

## What KROK sends
None.

## Sign-in and consent
Google OAuth: `access_type=offline`, `prompt=consent`, PKCE S256; scopes `googlehealth.activity_and_fitness.readonly`, `.sleep.readonly`, `.health_metrics_and_measurements.readonly`, `.nutrition.readonly`. Show a KROK disclosure page before Google's consent (what is shared, that the chosen AI assistant receives the data it asks for under its own policy), as Google's Limited Use rules expect.

## Provider API (verify on the official developer docs before building)
Notifications for new data. Long histories take hours to import.

## Access and owner tasks
Google Health API: 100 users before verification; then app verification plus a yearly CASA security assessment (about $500–4,500 a year).

## Risks and terms
Cost and yearly audit. Since Aug 2026 the Google Health app writes exercise, sleep, vitals and steps to Apple Health, so most of the value already reaches KROK.

## Duplicates and precedence
Same records arrive via Apple Health from the Google Health app. Never add them.

## AI tools
Source-labelled rows.

## iPhone screens (mockup first)
Disclosure page, Google consent, connected state.

## Definition of done
Every item of the shared checklist (README §3), plus: Verification and CASA passed; real-user verification.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
