# Plan: Xert (push completed workouts)

- **Scope file:** [docs/integrations/xert.md](../xert.md)
- **Feature flag:** `XERT_ENABLED` (default `false`), allowlist `XERT_TESTERS`
- **Direction:** Out only — KROK sends completed Apple Health workouts as FIT files to Xert and **never** reads Xert data into KROK or any AI assistant.

## 1. Official Xert API (verified on `https://www.xertonline.com/API.html`, v2.1)
- **Authorize:** `GET https://www.xertonline.com/oauth/authorize` (`client_id`, `redirect_uri`, `response_type=code`, `scope=activities:write`, `state`)
- **Token exchange & refresh:** `POST https://www.xertonline.com/oauth/token` (HTTP Basic `client_id:client_secret`; `grant_type=authorization_code` and `grant_type=refresh_token` — each refresh rotates `refresh_token`, which is persisted immediately)
- **Revoke:** `POST https://www.xertonline.com/oauth/revoke` (`token`, `token_type_hint=refresh_token`, HTTP Basic `client_id:client_secret`)
- **FIT upload:** `POST https://www.xertonline.com/oauth/v2/upload` (`multipart/form-data`: `file`, `name`, `external_id=krok-<workoutId>`). Re-uploading with the same `external_id` is idempotent (HTTP 409 if the first upload is still being received → retry).
- **Poll status:** `GET https://www.xertonline.com/oauth/v2/upload/{path}` → `{ activity: { path, url, status, reason?, message? } }` where `status` is `completed`, `duplicate`, or `failed`.
- **Subscription & scopes:** Xert Partner Apps using scopes require an active Xert subscription/trial; HTTP 403 (`subscription_required` / `insufficient_scope`) or 401 after refresh marks the connection `reconnect`.

## 2. Server Architecture (`firebase/functions/src/xert/`)
- `client.ts`: OAuth authorize URL, token exchange, token refresh, token revoke, multipart FIT upload, upload status poll, typed `XertError` (`unauthorized`, `forbidden`, `subscription_required`, `conflict`, `rate_limited`, `invalid_file`, `server`, `network`).
- `store.ts`: Firestore `users/{uid}/integrations/xert`, `xertDeliveries/{workoutId}`, and `xertAttempts/{attemptId}` (TTL 1 day). Encrypted tokens with KMS key `xert-token` (purpose `krok-xert`, bound to `uid`).
- `connect.ts`: `xertConnectStart`, `xertConnectCallback` (`/connect/xert/callback`), `xertConnectResult`, `disconnectXert` (atomic `connVersion` bump, delete tokens & deliveries, enqueue `xertRevokeTask`), `setXertSettings` (`all` or `types`), `xertStatus`.
- `upload.ts`: Reuses KROK's `parseUploadRequest`, `classifySource`, `fitSport`, `checkFit`, and `RECENT_DAYS`/`RECENT_MAX`. Claims delivery atomically, refreshes token if needed, uploads FIT with `external_id`, polls briefly for terminal status, and persists delivery state (`processed`, `duplicate`, `failed`, `delivery_unknown`).
- **IAM & Provisioning:** Dedicated KMS key `xert-token`, decrypt-only SA `krok-xert-push` (runs only `xertUpload` and `xertRevokeTask`), Secret Manager `xert-client-secret`, Firebase Hosting rewrite `/connect/xert/callback`, TTL policy on `xertAttempts`.

## 3. iOS Architecture (`ios/HealthSync/`)
- Reuses `StravaPush` with `PushDestination.xert(backend)` and `FileStravaPushStore(name: "xert-push.json")` for automatic background push, route-waiting, retries, and manual "Recent workouts" sync.
- `ServiceCatalog.swift`: wires `xert` row to `.xert` sheet (`BUILT_SERVICES` updated in `analytics/contract.ts`).
- `XertSheet.swift`: connect/disconnect, "All workouts" vs "Some workouts" type picker, reconnect banner, recent workouts list, and plain-language footer.
- `Logo-xert.imageset`, `XertStatusTests.swift`, `ScreenshotUITests.swift` (`testXertSheet`).

## 4. Legal, Terms & Pre-launch
- Draft Privacy Policy (`docs/legal/PRIVACY_POLICY.md`) and DPIA (`docs/legal/DPIA.md`) updated for non-EU transfer (Baron Biosystems / Xert, Canada) and push-only scope.
- Pre-launch owner tasks added to `docs/integrations/LAUNCH_CHECKLIST.md`: register KROK on Xert's **Integrations > Partner Apps**, add `XERT_CLIENT_ID` & `XERT_CLIENT_SECRET`, review legal wording, verify real-account FIT upload on iPhone, then enable `XERT_ENABLED=true`.
