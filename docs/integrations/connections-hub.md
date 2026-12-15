<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Connections screen and new home

- **Direction:** App (no provider)
- **Status:** Live (15 Dec 2026, owner): `CONNECTIONS_ENABLED` on for everyone; plan `plans/connections-hub.md`. Real logos for services not built yet come with each service
- **Build order (README §2):** Step 2 (build while waiting) #1: before any new connection screen
- **Existing doc (source of truth for what is built):** `docs/STRAVA.md`, `docs/FINAL_SURGE.md`, `docs/INTERVALS.md` (today's per-service sheets)
- **Official docs (start here):** Apple Human Interface Guidelines (lists, sheets, materials)
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.1 (how other apps present per-service limits)

## Goal
One place for every service KROK connects to (50+ over time), and a home screen that leads with the user's AI. Every later integration only adds a row here and its own connect sheet.

## What KROK reads
None (screens only). The rows show each connection's existing state from the server.

## What KROK sends
None. "Request" taps are counted per service in analytics (service name and a count only, no health data), so the owner sees which service to build next.

## Sign-in and consent
Unchanged per service. The hub opens each service's own sheet. The approved patterns (mockups below): a KROK explainer before the provider's page where the user must switch something on (Garmin's Historical Data); pasted key with numbered steps (Lyfta); partner sign-in (Final Surge); push destination with automatic on/off and workout types (Strava's sheet is the model).

## Provider API (verify on the official developer docs before building)
None.

## Access and owner tasks
None. Logos: use each provider's official brand assets and follow its brand guidelines; the canvas uses website icons as placeholders only.

## Risks and terms
- Each limitation line must be true for KROK before it ships: write it from the provider's docs when that service is built, not before. Services not yet built show no limitation line.
- Don't copy another app's wording or layout (this repo is public).

## Duplicates and precedence
None.

## AI tools
None.

## iPhone screens (mockup first)
Approved mockups on the KROK mockups canvas, "connections" page (owner OK 14 Dec 2026):
- **Home (built, canvas "Home B"):** a status line under the KROK logo that rotates the sync state and a few facts (warnings stay, in orange); a prompt picked from the person's data as the hero, with "Copy prompt" under it ("Open Claude ↗", or one link per AI, after copying; canvas "Home C"); one button: black "Connect your AI" until the first AI is set up, then a white Connections button with small logos and "N on". Details: `plans/connections-hub.md`.
- **Connections:** groups AI assistants, Data in, Data out; in each, what is on first (green dot, "On"; Apple Health at the top of Data in), then what can be connected now, then "Request". Each row: logo, name, an optional one-line limitation in grey under the name, and one control. No search for now.
- **Every state:** not connected, connecting, connected, syncing (with progress), needs reconnect, coming soon (Notify me), not available (with the reason as the subtitle).
- **Try asking:** grouped questions with Copy.
- Liquid-glass style per the canvas, within KROK's look and iOS conventions.

## Definition of done
Every item of the shared checklist (README §3) that applies (screens, screenshots, flag), plus: today's Strava, Final Surge and Intervals.icu sheets open from the hub unchanged; the home screen's existing AI setup flows still work; a service with a feature flag off isn't shown as connectable.

## Open decisions
- Decided 14 Dec 2026 (owner): "Request" instead of "Notify me" (counted, no promise); real logos only for built services; no grey line under services not built yet.

## Log
- 14 Dec 2026: design session on the KROK mockups canvas; owner approved the mockups and the build order (step 2 #1).
- 14 Dec 2026: build plan written (`docs/integrations/plans/connections-hub.md`), draft PR opened; waiting for the outside audit and the owner's OK.
- 14 Dec 2026: owner approved the plan; built behind `CONNECTIONS_ENABLED` (off) in the same PR.
- 14 Dec 2026: owner asked for a calmer Home; approved option A (question hero, rotating status line, one button per AI in a fixed order) and the question picker (`shared/try-asking.json`). Codex audit: 5 findings, all fixed. Owner OK on the screenshots; shipped with the flag off.
- 15 Dec 2026: owner turned the new Home and Connections on for everyone (`CONNECTIONS_ENABLED` default true in `scripts/tasks/deploy.sh`). App versions without the new Home ignore the flag.
