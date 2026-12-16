# Map My Tracks — Implementation Plan

- **Scope file:** `docs/integrations/map-my-tracks.md`
- **Build order:** Step 4 #19
- **Flag:** `MMT_ENABLED` (off by default, `'false'`), `MMT_TESTERS` (`be6b008f`)

## Summary
Push completed Apple Health workouts as FIT files (encoded on-device on the iPhone and validated by `mmtUpload` via `SyncedWorkoutLookup`) to Map My Tracks (API v3) when connected, reusing KROK's shared push queue behind `MMT_ENABLED=false`.

## Provider API (verified from `github.com/MapMyTracks/api-v3`)
- **Authorize:** `GET https://www.mapmytracks.com/api3/oauth/authorize` with `client_id`, `redirect_uri`, `response_type=code`, `state` (one-time random token stored SHA-256 hashed with TTL in `mmtAttempts`). Note: verify the live `redirect_uri` query parameter spelling (`redirect_uri` vs `redirect_url`) when testing live credentials (`LAUNCH_CHECKLIST.md`).
- **Token exchange & refresh:** `POST https://www.mapmytracks.com/api3/oauth/token` with HTTP Basic auth (`client_id:client_secret`) and `application/x-www-form-urlencoded` (`grant_type=authorization_code` + `code` + `redirect_uri`, or `grant_type=refresh_token` + `refresh_token`). Map My Tracks uses **strict single-use refresh tokens** (zero grace): concurrent workers serialize refresh under a 90 s lease (`REFRESH_LEASE_MS`) and fenced compare-and-set updates (`expectedTokens`); if a refresh response omits a new non-empty `refresh_token`, treat as `reconnect` rather than reusing a spent token.
- **Revoke:** `POST https://www.mapmytracks.com/api3/oauth/revoke` with HTTP Basic auth and `token` + `token_type_hint=refresh_token` (or `access_token`), queued via Cloud Tasks (`mmtRevokeTask`) with retries and deleted-user safety.
- **Upload:** `POST https://www.mapmytracks.com/api3/uploadActivity` with `Authorization: Bearer <access_token>` and `multipart/form-data` (`status=private`, `activity_type` mapped from Apple Health workout type to the API's 41-value distinct enum (44 listed in upstream Markdown with 3 duplicates) with fallback `miscellaneous`, `file=<workoutId>.fit`, optional `activity_name`).
  - `200`/`201`: parse JSON `{ function, activity_id, status?, error?, message? }`. If `error` is present -> auth error or `failed`; if `status` mentions `exist` or `duplicate` -> `duplicate`; if finite `activity_id` -> `processed`; else `delivery_unknown`.
  - `401`: refresh under lease and retry once, else mark `reconnect`.
  - `403`: API v3 returns HTTP 403 for parameter/upload errors (`{"function":"uploadActivity","error":"INVALID_PARAMENTER",...}`) as well as forbidden access; treat upload/validation errors (`function === 'uploadActivity'` or `INVALID_*`/`FILE_*`/`UNSUPPORTED_*`/`MISSING_*`) as rejected (`failed`), and auth errors/missing JSON as `reconnect`.
  - `400` / `415` / `422`: rejected (`failed`).
  - `429`: `rate_limited`.
  - `5xx` / network timeout / unreadable body: `delivery_unknown` (never automatically re-sent).
- **Duplicates:** Map My Tracks API v3 provides upload/start/update/stop activity endpoints and no general activity-listing endpoint, so dedupe relies on per-workout atomic delivery claims (`users/{uid}/mmtDeliveries/{workoutId}`), skipping workouts whose source bundle (`bid`) indicates Map My Tracks / Tinderhouse, handling server duplicate responses, and never auto-resending `delivery_unknown`.

## Security & Storage
- Firestore docs: `users/{uid}/integrations/mmt`, `users/{uid}/mmtDeliveries/{workoutId}`, and `mmtAttempts/{attemptId}` (`expireAt` TTL rule in `firestore.indexes.json`).
- Dedicated Cloud KMS key `mmt-token` (purpose `krok-mmt`, bound to `uid`): runtime SA holds `roles/cloudkms.cryptoKeyEncrypter`; isolated push SA (`krok-mmt-push`) holds `roles/cloudkms.cryptoKeyEncrypterDecrypter` so it can re-encrypt rotated single-use refresh tokens. OAuth client secret is stored in Secret Manager (`mmt-client-secret`).
- Synthetic monitor (`synthetic-*`) and reviewer accounts (`krok-reviewer-*`) are excluded in `mmtOfferedTo`.
- Transfers: Tinderhouse Ltd (Canterbury, United Kingdom), covered by the EU–UK adequacy decision under GDPR Art. 45.

## iPhone & Tests
- `MapMyTracksSheet.swift`, `Logo-map_my_tracks.imageset` (96×96), `ServiceCatalog.swift` (`.mapMyTracks`, `"map_my_tracks"`), `Backend.swift`, `FirebaseBackend.swift`, `StravaPush.swift`, `AppModel.swift` (including `startObservers()` check for `mmtStore`), `Fakes.swift`, `HealthSyncApp.swift`, `Copy.swift`, `ConnectionsView.swift`, `MapMyTracksStatusTests.swift`, `ConnectionsTests.swift`, `ScreenshotUITests.swift` (`testMapMyTracksSheet`).
- Server unit tests in `firebase/functions/test/unit/mmt.test.ts` and `app-actions.test.ts`.
