<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Withings

- **Direction:** In
- **Status:** Built behind `WITHINGS_ENABLED` (off by default); awaiting Withings written AI OK & client credentials (15 Dec 2026); [plan](plans/withings.md)
- **Build order (README §2):** Step 4 (later) #2
- **Official docs (start here):** https://developer.withings.com
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.10

## Goal
Body composition detail, sleep, daily activity, temperature, SpO2 and workouts from Withings devices. (Not blood pressure or ECG: excluded by KROK's privacy policy.)

## What KROK reads
Weight and body composition, sleep, steps/activity, workouts, temperature, SpO2, VO2 max. Not blood pressure or ECG: KROK's privacy policy says KROK never reads ECG, reproductive health, glucose, insulin, blood pressure or medications; do not request or store them.

## What KROK sends
None.

## Sign-in and consent
OAuth 2: authorize `account.withings.com/oauth2_user/authorize2`, scopes `user.metrics,user.activity,user.sleepevents` (skip `user.info` unless needed).

## Provider API (verify on the official developer docs before building)
Scheduled polling (every 3 h) across `Measure - Getmeas` (allowlisted `meastypes`, `category=1`), `Measure v2 - Getactivity`, `Sleep v2 - Getsummary`, and `Measure v2 - Getworkouts`, plus HMAC-SHA256 signed `getnonce` + `revoke` on disconnect and account deletion. Shared scales: only measurements assigned to the connected person profile arrive; stated in the app.

## Access and owner tasks
- Register a Withings developer app (redirect URI `https://krok-1d60a.web.app/connect/withings/callback`) and add `WITHINGS_CLIENT_ID` and `WITHINGS_CLIENT_SECRET` to GitHub Actions secrets.
- **Required before enabling in production:** Under Withings' **October 12, 2026 API Terms of Use** (`https://oauth.withings.com/api-terms-of-use/`), Section 11.2 forbids prompting or providing Withings API data as input to any AI model/LLM *"unless explicitly agreed by Withings"* (even with user consent, Section 8.16). New apps are also capped at **10 Active Users** (Section 5.5–5.7) until approved via `https://www.withings.com/en-us/pages/withings-api-plans-form` (which asks specifically about AI use and may require a paid plan).

## Risks and terms
Low added value (Withings writes most data to Apple Health). October 12, 2026 API Terms §11.2 require Withings' written agreement before sending data to AI assistants; Withings also launched its own official MCP server (Withings AI Connector) in October 2026.

## Duplicates and precedence
Never add Withings and Apple Health copies. Stored in `ext.withings.daily` (`other_sources`) and `ext.withings.workout` (§2a dedupe: Apple Watch > Withings direct > Withings Apple Health copy).

## AI tools
Daily-context rows (`other_sources`, source `"Withings"`) and workouts (`source: "Withings"`, `source_kind: "service"`).

## iPhone screens (mockup first)
Connect sheet, connected state (`WithingsSheet.swift`, matches approved `Concept2Sheet` / Connections pattern).

## Definition of done
Every item of the shared checklist (README §3), plus: Written Withings AI agreement and real-user verification before turning `WITHINGS_ENABLED` on.

## Open decisions
- Owner to request written AI-use permission and >10-user approval from Withings (`https://www.withings.com/en-us/pages/withings-api-plans-form`) and approve the drafted Privacy Policy / DPIA wording before enabling `WITHINGS_ENABLED`.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 15 Dec 2026: read Withings' October 12, 2026 API Terms of Use (§11.2 AI prohibition without explicit agreement, §5.5 10-user cap); owner chose to build behind `WITHINGS_ENABLED` (off by default); full server + iOS connector built in PR #257.
