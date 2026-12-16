# Plan: Nolio (push completed workouts)

- **Scope file:** [docs/integrations/nolio.md](../nolio.md)
- **Feature flag:** `NOLIO_ENABLED` (default `false`), allowlist `NOLIO_TESTERS`
- **Direction:** Out only — KROK sends completed Apple Health workouts as FIT files to Nolio and **never** imports Nolio data into KROK or shares it with AI assistants.

## 1. Official Nolio API v2 (verified on `https://www.nolio.io/api/v2/openapi.json` and `NolioApp/NolioAPI-Documentation`)
- **Why API v2:** API v1 is deprecated (shutdown 30 June 2027) and new developer accounts receive v2 apps only. Every v2 endpoint **must** end with `/` (missing trailing slash returns 404).
- **Authorize:** `GET https://www.nolio.io/api/authorize/` with `client_id`, `response_type=code`, `redirect_uri=https://krok-1d60a.web.app/connect/nolio/callback`, `scope=real:read real:write`, `state`, and PKCE S256 (`code_challenge`, `code_challenge_method=S256`).
- **Token exchange:** `POST https://www.nolio.io/api/token/` (HTTP Basic auth `client_id:client_secret`, `application/x-www-form-urlencoded`, `grant_type=authorization_code`, `code`, `redirect_uri`, `code_verifier`) → `{ access_token, refresh_token, expires_in (86400), scope }`. Callback verifies both `real:read` and `real:write` were granted (users can untick scopes on Nolio's consent screen).
- **Token refresh (strict rotation, zero grace period):** `POST https://www.nolio.io/api/token/` (`grant_type=refresh_token`). Each refresh immediately invalidates the prior refresh token. Refreshes are serialized per user via a Firestore transaction lease (`refreshLeaseUntil`) and persisted immediately before any API call; HTTP 400 on refresh marks `reconnect`.
- **Revoke:** `POST https://www.nolio.io/api/deauthorize/` with `Authorization: Bearer <access_token>`.
- **Pre-upload duplicate check (required in v2):** Nolio API v2 removed `id_partner` and does not deduplicate `real/trainings/import/`. Before uploading, KROK queries both:
  - `GET https://www.nolio.io/api/v2/real/trainings/?date_from=...&date_to=...&fields=id,date_start,hour_start,duration&limit=100`
  - `GET https://www.nolio.io/api/v2/real/competitions/?date_from=...&date_to=...&fields=id,date_start,hour_start,duration&limit=100`
  (paginated via `starting_after`, ±1 day window around the workout). Any overlapping training or competition (>50% of shorter duration, or within ±2 minutes when duration is null) sets delivery state `already_there` without uploading.
- **FIT upload:** `POST https://www.nolio.io/api/v2/real/trainings/import/` (`Content-Type: application/json`, strictly `{ format: "fit", data: "<base64>", title: target.actName }`).
  - `202 Accepted` → `processed` (async import queued).
  - `401` → serialized refresh once and retry once; if still failing, `reconnect`.
  - `403` (`missing_scope`, `permission_denied`, `athlete_api_access_denied`, `team_scope_forbidden`) → release claim and mark `reconnect`.
  - `400` (`validation_error`, `bad_request`) → `failed` (`rejected`).
  - `429` (`throttled`) → release claim and retry after `Retry-After`.
  - `5xx` / network / timeout → `delivery_unknown` (never auto-resent).

## 2. Server Architecture (`firebase/functions/src/nolio/`)
- `client.ts`: OAuth 2.0 + PKCE authorize URL, token exchange/refresh/deauthorize, paginated realized trainings & competitions readers, JSON base64 FIT import, typed `NolioError`.
- `store.ts`: Firestore `users/{uid}/integrations/nolio`, `users/{uid}/nolioDeliveries/{workoutId}`, `nolioAttempts/{attemptId}` (1-day TTL via `expireAt`), serialized refresh lease `claimRefresh`, atomic delivery claim. Encrypted tokens use KMS key `nolio-token` (purpose `krok-nolio`, bound to `uid`); only `krok-nolio-push` can decrypt (granted `CryptoKeyEncrypterDecrypter` so `nolioUpload` can re-encrypt rotated refresh tokens while runtime stays encrypt-only).
- `connect.ts`: `nolioConnectStart`, `nolioCallback` (`/connect/nolio/callback`), `nolioConnectResult`, `setNolioSettings`, `disconnectNolio`, `nolioStatus`, wired into `beforeDelete`.
- `upload.ts`: reuses `parseUploadRequest`, `classifySource`, `fitSport`, `checkFit`, `tzOffsetMs`, `RECENT_DAYS`; `decideNolio`; serialized refresh; pre-upload duplicate check; FIT import.
- **Monitoring:** `nolio problem` log metric `hs_nolio_problem` and alert policy `"Nolio push needs attention"`.

## 3. iOS Architecture (`ios/HealthSync/`)
- Reuses `StravaPush` with `PushDestination.nolio(backend)` and `FileStravaPushStore(folder: "nolio")`.
- `ServiceCatalog.swift`: wires `nolio` row to `.nolio` sheet (`BUILT_SERVICES`, `SCREENS`, and `ACTIONS` updated in `analytics/contract.ts`).
- `NolioSheet.swift`: connect/disconnect, "All workouts" vs "Only selected types" with per-sport toggles, reconnect banner, `"Compatible with Nolio."` notice (API Terms §13.3).
- `Logo-nolio.imageset`, `NolioStatusTests.swift`, `ScreenshotUITests.swift` (`testNolioSheet`).

## 4. Legal, Terms & Pre-launch
- Nolio is a French company (EU/EEA — no non-EU transfer). Draft Privacy Policy (`docs/legal/PRIVACY_POLICY.md`) and DPIA (`docs/legal/DPIA.md`) updated for push-only scope.
- Pre-launch owner tasks appended to `docs/integrations/LAUNCH_CHECKLIST.md`: create Nolio v2 Partner App, request Connector exception (`API Terms` §3.3), enable `real:read` + `real:write`, verify `"Compatible with Nolio"` & media-kit rules (`API Terms` §13.3–13.4), add `NOLIO_CLIENT_ID` & `NOLIO_CLIENT_SECRET`, review legal wording, verify real-account FIT upload on iPhone, then set `NOLIO_ENABLED=true`.
