# Plan: Ride with GPS (push completed workouts)

- **Scope file:** [docs/integrations/ride-with-gps.md](../ride-with-gps.md)
- **Feature flag:** `RWGPS_ENABLED` (default `false`), allowlist `RWGPS_TESTERS`
- **Direction:** Out only — KROK sends completed Apple Health workouts as FIT files to Ride with GPS and **never** reads Ride with GPS data into KROK or any AI assistant.

## 1. Official Ride with GPS API (verified on `https://ridewithgps.com/api/v1/doc`)
- **Authorize:** `GET https://ridewithgps.com/oauth/authorize` (`client_id`, `redirect_uri=https://krok-1d60a.web.app/connect/rwgps/callback`, `response_type=code`, `state`)
- **Token exchange:** `POST https://ridewithgps.com/oauth/token.json` (JSON body `{ grant_type: "authorization_code", code, client_id, client_secret, redirect_uri }`) → `{ access_token, token_type: "Bearer", scope: "user", created_at, user_id }` (OAuth access token does not expire with a refresh token; HTTP 401 marks connection `reconnect`).
- **Revoke:** `POST https://ridewithgps.com/oauth/revoke.json` (JSON body `{ client_id, client_secret, token }`).
- **FIT upload:** `POST https://ridewithgps.com/api/v1/trips.json` (`Authorization: Bearer ...`, `multipart/form-data`: `file`, `name`). Returns HTTP 202 `{ task: { id, url, status, items, errors } }`.
- **Poll task:** `GET https://ridewithgps.com/api/v1/tasks/{id}.json` until `status === "completed"`.
  - `items.length > 0` → `processed` (store `tripId`).
  - `errors` contains `code: "duplicate"` → `duplicate` (already in Ride with GPS).
  - Other `errors` (e.g. `time_data_missing`, `parse_failed`) → `failed`.
  - Still `pending` after brief poll → `delivery_unknown` (never auto-resent).

## 2. Server Architecture (`firebase/functions/src/rwgps/`)
- `client.ts`: OAuth authorize URL, token exchange, token revoke, multipart FIT upload, task status poll, typed `RwgpsError` (`unauthorized`, `forbidden`, `rejected`, `rate_limited`, `server`, `network`, `changed`).
- `store.ts`: Firestore `users/{uid}/integrations/rwgps`, `rwgpsDeliveries/{workoutId}`, `rwgpsAttempts/{attemptId}` (1-day TTL via `expireAt`). Encrypted token with KMS key `rwgps-token` (purpose `krok-rwgps`, bound to `uid`).
- `connect.ts`: `rwgpsConnectStart`, `rwgpsCallback` (`/connect/rwgps/callback`), `rwgpsConnectResult`, `setRwgpsSettings`, `disconnectRwgps` (atomic `connVersion` bump, delete tokens & deliveries, enqueue `rwgpsRevokeTask`), `rwgpsStatus`. Wired into `beforeDelete`.
- `upload.ts`: Reuses `parseUploadRequest`, `classifySource`, `fitSport`, `checkFit`, `RECENT_DAYS`/`RECENT_MAX`. Atomic delivery claim, FIT upload, brief task poll, delivery state persistence (never auto-resends `delivery_unknown`).
- **IAM & Provisioning:** Dedicated KMS key `rwgps-token`, decrypt-only SA `krok-rwgps-push` (runs only `rwgpsUpload` and `rwgpsRevokeTask`), Secret Manager `rwgps-client-secret`, Firebase Hosting rewrite `/connect/rwgps/callback`, TTL policy on `rwgpsAttempts`, alert `hs_rwgps_problem`.

## 3. iOS Architecture (`ios/HealthSync/`)
- Reuses `StravaPush` with `PushDestination.rideWithGPS(backend)` and `FileStravaPushStore(folder: "rwgps")`.
- `ServiceCatalog.swift`: wires `ride_with_gps` row to `.rideWithGPS` sheet (`BUILT_SERVICES` updated in `analytics/contract.ts`).
- `RideWithGPSSheet.swift`: connect/disconnect, "All workouts" vs "Only selected types" with per-sport toggles, reconnect banner, and plain-language footer.
- `Logo-ride_with_gps.imageset`, `RideWithGPSStatusTests.swift`, `ScreenshotUITests.swift` (`testRideWithGPSSheet`).

## 4. Legal, Terms & Pre-launch
- Draft Privacy Policy (`docs/legal/PRIVACY_POLICY.md`) and DPIA (`docs/legal/DPIA.md`) updated for non-EU transfer (Ride with GPS, Inc., United States) and push-only scope.
- Pre-launch owner tasks added to `docs/integrations/LAUNCH_CHECKLIST.md`: register API client on Ride with GPS, add `RWGPS_CLIENT_ID` & `RWGPS_CLIENT_SECRET`, review legal wording, verify real-account FIT upload on iPhone, then enable `RWGPS_ENABLED=true`.
