<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Oura

- **Direction:** In
- **Status:** Blocked: read the API terms first (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #3: read the API terms on AI use first; apply only if they allow it; Step 3 (build once approved) #4
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.2

## Goal
Oura's own sleep, readiness and activity scores, temperature deviation, stress/resilience and HRV for AI answers.

## What KROK reads
Sleep periods and stages, daily sleep/readiness/activity, heart rate, HRV, SpO2, stress, resilience, workouts/sessions, temperature deviation, tags. Request only the scopes KROK uses.

## What KROK sends
None.

## Sign-in and consent
OAuth 2 at `moi.ouraring.com/oauth/v2/ext/oauth-authorize`, `prompt=consent`, PKCE S256. Scopes are `extapi:*` (email, personal, daily, heartrate, tag, workout, session, spo2, ring_configuration, stress, heart_health).

## Provider API (verify on the official developer docs before building)
Webhooks tell the server new data is ready. History: what Oura serves. Scores can appear after Oura finishes processing. New categories may need the user to re-authorize, so ask for all needed scopes up front.

## Access and owner tasks
Oura API application: up to 10 users before Oura approves the app.

## Risks and terms
**Oura's API terms (effective 8 Jun 2026) reportedly forbid feeding API data to AI models.** That is KROK's whole purpose. Owner: read the current terms (or ask Oura in writing) before any build. Oura membership status can limit what the API returns.

## Duplicates and precedence
Oura also writes sleep, heart rate and HRV to Apple Health. Keep Oura's scores as Oura metrics; never add Oura's sleep to Apple Health sleep totals.

## AI tools
Daily-context tools gain Oura metrics with their source; `get_recovery` must state which source a value came from.

## iPhone screens (mockup first)
Connect sheet, connected state, scope explainer.

## Definition of done
Every item of the shared checklist (README §3), plus: Oura's written OK for AI use (or terms that clearly allow it); approval past 10 users; real-user verification.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
