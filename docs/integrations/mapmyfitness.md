<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# MapMyFitness

- **Direction:** Out
- **Status:** Built behind `MMF_ENABLED=false` (PR #286, 16 Dec 2026); [plan](plans/mapmyfitness.md)
- **Build order (README §2):** Step 4 (later) #20
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.7

## Goal
Turn **MapMyFitness** on once in **Connections** (behind `MMF_ENABLED=false` while partner credentials and branding review are finalized). Completed Apple Health workouts convert from on-device FIT files to MapMyFitness v7.1 workout JSON and upload automatically to the user's private workout log.

## What KROK reads
Only a narrow time-windowed workout list (`GET /v7.1/workout/`) right before uploading to detect duplicates (`reference_key` or overlapping timestamps). Never stored in KROK or exposed to AI assistants.

## What KROK sends
Completed workouts as on-device FIT files validated against KROK's synced workout (`checkFit`) and converted server-side via `@garmin/fitsdk` to MapMyFitness v7.1 JSON (`POST /v7.1/workout/`, `privacy: "/v7.1/privacy_option/0/"`, integer joules energy `kcal * 4184`, degrees lat/lng, monotonic distance, HR/speed/cadence/power time series), omitting read-only fields (`source*`, `estimated_steps_total`). Skips workouts originating from MapMyFitness/Under Armour/Outside (`com.mapmy*`, `com.ua.*`, `com.outside*`) and never auto-resends `delivery_unknown`.

## Sign-in and consent
- **OAuth 2.0 Authorization Code:** `GET https://www.mapmyfitness.com/v7.1/oauth2/authorize/` (`www.mapmyfitness.com` for authorize only) → `POST https://api.mapmyfitness.com/v7.1/oauth2/access_token/` (`Api-Key` header + trailing `/` on all `api.mapmyfitness.com` requests).
- **Revoke:** `DELETE https://api.mapmyfitness.com/v7.1/oauth2/connection/?user_id=<userId>&client_id=<clientId>`, queued via Cloud Tasks (`mmfRevokeTask`) with token refresh fallback and `beforeDelete` cleanup.
- **Data transfer:** Explicit consent disclosed for **Outside Interactive, Inc.** (Boulder, Colorado, United States) under GDPR Art. 9(2)(a) and Art. 49(1)(a).

## Provider API (verified against `developer.mapmyfitness.com/docs/`)
Official v7.1 REST API (`workout` create/list, `oauth2/authorize/`, `oauth2/access_token/`, `oauth2/connection/`). Verify live `privacy_option/0/` and `activity_type` IDs plus Brand Guidelines Figma/button assets before enabling `MMF_ENABLED=true`.

## Access and owner tasks
Requires partner API access (`APPLICATIONS.md` §18.12) with redirect URI `https://krok-1d60a.web.app/connect/mapmyfitness/callback`. See `docs/integrations/LAUNCH_CHECKLIST.md`.

## Risks and terms
Non-EU transfer (Outside Interactive, Inc., United States) disclosed under GDPR Art. 9(2)(a) & Art. 49(1)(a). Tokens encrypted with dedicated Cloud KMS key (`mmf-token`, purpose `krok-mmf`) decryptable only by `krok-mmf-push`.

## Duplicates and precedence
Never send a workout MapMyFitness already has: skips MapMyFitness/UA/Outside bundle origins and overlapping copies, performs fail-closed `GET /v7.1/workout/` check (releases claim and retries on list failure), checks `krok-<workoutId>` and >50% overlap / ±2 min start window, and never auto-resends `delivery_unknown`.

## AI tools
None.

## iPhone screens (mockup first)
`MapMyFitnessSheet.swift` (follows shared push sheet design; setup & connected screenshots verified in UI tests).

## Definition of done
Every item of the shared checklist (README §3), plus: Live API v7.1 `privacy_option/0/`, `activity_type` IDs, Brand Guidelines button assets, and real-account upload verified (`LAUNCH_CHECKLIST.md`).

## Open decisions
- Approve draft Privacy Policy / DPIA US transfer wording and verify MapMyFitness partner credentials + Brand Guidelines assets before turning `MMF_ENABLED=true`.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 16 Dec 2026: built behind `MMF_ENABLED=false` (PR #286); awaiting partner access (`§18.12`), live v7.1 endpoint/brand check, and legal text sign-off.
