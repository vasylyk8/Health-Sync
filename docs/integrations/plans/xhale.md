# Train xHale — Implementation Plan

- **Scope file:** `docs/integrations/xhale.md`
- **Build order:** Step 4 #23
- **Flag:** `XHALE_ENABLED` (off by default, `'false'`), `XHALE_TESTERS` (`be6b008f`)

## Summary
Push completed Apple Watch workouts as FIT files from Cloud Storage (`workouts/{uid}/{id}/source.fit`) to Train xHale when connected, mirroring KROK's existing push pipeline behind `XHALE_ENABLED=false`.

## Provider API (verified from `trainxhale.com/api/docs/` and `/api/docs/oauth/`)
- **Authorize:** `GET https://trainxhale.com/api/oauth/authorize/` with `response_type=code`, `client_id`, `redirect_uri`, `scope=write upload`, `state` (one-time random token stored SHA-256 hashed with TTL in `xhaleAttempts`).
- **Token exchange & refresh:** `POST https://trainxhale.com/api/oauth/token/` with HTTP Basic auth (`client_id:client_secret`) and `application/x-www-form-urlencoded` (`grant_type=authorization_code` + `code` + `redirect_uri`, or `grant_type=refresh_token` + `refresh_token`). Refresh concurrency uses a 90 s lease (`REFRESH_LEASE_MS`) and fenced compare-and-set updates so concurrent workers never clobber rotated tokens or a disconnect/reconnect. If `scope` is present on the token response, require both `write` and `upload`.
- **Revoke:** `POST https://trainxhale.com/api/oauth/revoke-token/` with HTTP Basic auth and `token` + `token_type_hint=refresh_token` (or `access_token`), queued via Cloud Tasks (`xhale-revoke`) with retries and deleted-user safety.
- **Upload:** `POST https://trainxhale.com/api/uploads/` with `Authorization: Bearer <access_token>` and `multipart/form-data` field `file` (`workout.fit`).
  - `201 Created`: uploaded (`processed`, remote ID when present)
  - `200 OK`: identical file already uploaded (`duplicate`)
  - `401 Unauthorized`: refresh once under lease and retry once, else mark `reconnect`
  - `403 Forbidden`: missing scopes or revoked access (`reconnect`)
  - `400` / `415` / `422`: rejected / unrecognized file (`failed`)
  - `429 Too Many Requests`: `rate_limited`
  - `5xx` / network timeout / unreadable body: `delivery_unknown` (never automatically re-sent)

## Security & Storage
- Firestore docs: `users/{uid}/integrations/xhale`, `users/{uid}/xhaleDeliveries/{workoutId}`, and `xhaleAttempts/{stateHash}` (`expireAt` TTL rule in `firestore.indexes.json`).
- Dedicated KMS key `xhale-token`: runtime SA holds `roles/cloudkms.cryptoKeyEncrypter`; isolated push SA (`krok-xhale-push`) holds `roles/cloudkms.cryptoKeyEncrypterDecrypter`. Client secret is stored in Secret Manager (`xhale-client-secret`).
- Transfers: Train Xhale Limited (England & Wales #8891346, UK servers), covered by EU–UK adequacy decision under GDPR Art. 45.

## iPhone & Tests
- `XhaleSheet.swift`, `Logo-train_xhale.imageset` (96×96), `ServiceCatalog.swift` (`.trainXhale`, `"train_xhale"`), `Backend.swift`, `FirebaseBackend.swift`, `StravaPush.swift`, `AppModel.swift`, `Fakes.swift`, `HealthSyncApp.swift`, `Copy.swift`, `ConnectionsView.swift`, `TrainXhaleStatusTests.swift`, `ConnectionsTests.swift`, `ScreenshotUITests.swift` (`testTrainXhaleSheet`).
- Server unit tests in `firebase/functions/test/unit/xhale.test.ts` and `app-actions.test.ts`.
