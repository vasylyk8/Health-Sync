# MapMyFitness — Implementation Plan

- **Scope file:** `docs/integrations/mapmyfitness.md`
- **Build order:** Step 4 #20
- **Flag:** `MMF_ENABLED` (off by default, `'false'`), `MMF_TESTERS` (`be6b008f`)

## Summary
Push completed Apple Health workouts to MapMyFitness v7.1 (`POST /v7.1/workout/`) behind `MMF_ENABLED=false`. FIT files are encoded on-device on the iPhone (`fitGzip`) and validated by `mmfUpload` via `SyncedWorkoutLookup`, then decoded server-side via `@garmin/fitsdk` into MapMyFitness v7.1 workout JSON (aggregates + time series).

## Provider API (verified against `developer.mapmyfitness.com/docs/`)
- **Authorize:** `GET https://www.mapmyfitness.com/v7.1/oauth2/authorize/?client_id=...&response_type=code&redirect_uri=...&state=...` (`www.mapmyfitness.com` is used ONLY for authorize; all other calls go to `https://api.mapmyfitness.com`).
- **Required headers & trailing `/`:** Every `https://api.mapmyfitness.com` call includes `Api-Key: <client_id>` and keeps the trailing `/`.
- **Token exchange & refresh:** `POST https://api.mapmyfitness.com/v7.1/oauth2/access_token/` (`application/x-www-form-urlencoded`: `grant_type`, `client_id`, `client_secret`, `code` / `refresh_token`). Persist `userId = String(json.user_id)` inside encrypted tokens (MMF token JSON).
- **Revoke:** `DELETE https://api.mapmyfitness.com/v7.1/oauth2/connection/?user_id=<userId>&client_id=<clientId>` with `Api-Key` + `Authorization: Bearer <accessToken>`, queued via `mmfRevokeTask` with refresh fallback if access token is expired and deleted-user safety.
- **Fail-closed pre-upload dedupe:** `GET https://api.mapmyfitness.com/v7.1/workout/?user=<userId>&started_after=<ISO>&started_before=<ISO>&limit=20` (`max(12 h, dur + 5 min)` before workout start through `max(start + 5 min, workout end)`, bounded pagination via `_links.next[0].href` enforcing `https://api.mapmyfitness.com` origin, max 5 pages — failing closed on missing `_embedded.workouts`, redirect loops, or exceeded page cap). Matches `reference_key === "krok-" + workoutId` (`duplicate`), or start diff <= 2 min or >50% overlap of shorter duration (`already_there`). On dedupe error, release claim (restoring any prior settled state) & retry (`401` refreshes once) — never blindly `POST`.
- **Create workout:** `POST https://api.mapmyfitness.com/v7.1/workout/` JSON (`name`, `start_datetime`, `start_locale_timezone`, `privacy: "/v7.1/privacy_option/0/"`, `reference_key: "krok-" + workoutId`, `activity_type: "/v7.1/activity_type/<id>/"`, `aggregates` incl. `metabolic_energy_total` in integer joules `Math.round(kcal * 4184)`, optional `time_series` with `position` in degrees `semicircles * 180 / 2147483648`, monotonic `distance`, `heartrate`, `speed`, `cadence`, `power`, `timer_stop`; read-only `source*` and `estimated_steps_total` omitted). Never auto-resend `delivery_unknown`.

## Security, Privacy & Transfers
- Firestore docs: `users/{uid}/integrations/mmf`, `users/{uid}/mmfDeliveries/{workoutId}`, and `mmfAttempts/{attemptId}` (`expireAt` TTL rule in `firestore.indexes.json`).
- Dedicated Cloud KMS key `mmf-token` (purpose `krok-mmf`, bound to `uid`); isolated push SA `krok-mmf-push` (`MMF_SA`) holds `roles/cloudkms.cryptoKeyEncrypterDecrypter` while runtime holds `roles/cloudkms.cryptoKeyEncrypter`; OAuth secret in Secret Manager (`mmf-client-secret`).
- Synthetic (`synthetic-*`) and reviewer (`krok-reviewer-*`) accounts excluded in `mmfOfferedTo`.
- **Transfers:** **Outside Interactive, Inc.** (MapMyFitness / MapMyRun / MapMyRide / MapMyWalk, Boulder, Colorado, United States) — US transfer disclosed with explicit consent under GDPR Art. 9(2)(a) and Art. 49(1)(a).
