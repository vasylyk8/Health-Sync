<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Oura

- **Direction:** In
- **Status:** Applied: written agreement requested; member support can't arrange it and points to the Contact Us option on the Oura Developer Portal (blocked until Oura agrees) (15 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #3: ask in writing whether KROK may relay API data to the user's assistant (terms allow AI only through Oura's MCP server); Step 3 (build once approved) #6: only with Oura's written OK
- **Official docs (start here):** https://cloud.ouraring.com/v2/docs · terms https://cloud.ouraring.com/legal/api-agreement
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.2

## Goal
Oura's own sleep, readiness and activity scores, temperature deviation, stress/resilience and HRV for AI answers.

## What KROK reads
Sleep, readiness and activity scores, heart rate, HRV, SpO2, stress, resilience, workouts/sessions, temperature deviation, tags. Never `email` or `personal` scopes.

## What KROK sends
None.

## Sign-in and consent
OAuth 2 (official authorize URL per the v2 docs, reported as `cloud.ouraring.com/oauth/authorize`; scopes `daily`, `heartrate`, `workout`, `session`, `spo2`, `stress`, `heart_health`, `tag`). Verify on the docs page.

## Provider API (verify on the official developer docs before building)
Webhooks tell the server new data is ready. History: what Oura serves. Scores can appear after Oura finishes processing. New categories may need the user to re-authorize, so ask for all needed scopes up front.

## Access and owner tasks
Owner: ask Oura in writing whether KROK may relay API data to the user's own assistant. Build nothing until they say yes.
Application text and route: `APPLICATIONS.md` §3. Contact: api-support@ouraring.com (member support only); agreement questions go through Contact Us on the Oura Developer Portal (developer.ouraring.com, after signing in). The agreement treats an app that passes data to a third party as an "Aggregator" needing a separate written agreement (§2(d)).

## Risks and terms
Oura's API and MCP Agreement (effective 8 Jun 2026) allows AI use only through Oura's own MCP server: it says you shall not use the Oura API to provide data to any AI model or platform, and bans training. KROK's route (API → KROK → the user's assistant) is barred unless Oura agrees in writing. Users can already connect Oura's own MCP server to their assistant.

## Duplicates and precedence
Oura also writes sleep, heart rate and HRV to Apple Health. Keep Oura's scores as Oura metrics; never add Oura's sleep to Apple Health sleep totals.

## AI tools
Daily-context tools gain Oura metrics with their source; `get_recovery` must state which source a value came from.

## iPhone screens (mockup first)
Connect sheet, connected state, scope explainer.

## Definition of done
Every item of the shared checklist (README §3), plus: Oura's written OK for KROK's route; approval past 10 users; real-user verification.

## Open decisions
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §3; route checked on the provider's site.
- 14 Dec 2026: Request for a written agreement sent to api-support@ouraring.com. Waiting on Oura.
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #6.
- 14 Dec 2026 (reply): Oura member support answered without confirming a written agreement: it could only point to the public API docs and developer portal. It added that Gen3 and later users without an active Oura Membership can't access their data through the API, and partner apps can't either. Still blocked; the owner asks for the request to go to Oura's partnerships or legal team (`APPLICATIONS.md` §3).
- 15 Dec 2026 (reply): member support said it can't set up or route a written API/MCP agreement, and pointed to the Contact Us option on the Oura Developer Portal for agreement and developer questions. It repeated that Gen3 and later users without an active Oura Membership get no API access. Still blocked; the owner sends the agreement request through the portal (`APPLICATIONS.md` §3).
