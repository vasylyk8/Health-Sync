# Wahoo integration plan

**Status:** Built behind `WAHOO_ENABLED=false` (off by default).
**Pattern copied:** KROK's official OAuth data-in pattern ([Withings](withings.md), PR #257, and [Concept2](concept2.md)), using the §2a provider store (`firebase/functions/src/sources/store.ts`). Because it copies an existing pattern without changing shared storage, deduplication, or AI tools, no separate plan audit was needed; the finished PR is audited in full.

## Technical approach
- **Official API:** Wahoo Cloud API v1 (`https://api.wahooligan.com`, documented at `https://cloud-api.wahooligan.com/`). Production app approved 14 Dec 2026 (`APPLICATIONS.md` §11).
- **OAuth 2.0 (confidential server client):**
  - Authorize: `https://api.wahooligan.com/oauth/authorize` with single-use `state` (stored hashed in `wahooAttempts/{sha256(state)}`, 10-minute expiry, Firestore TTL `deleteAt`).
  - Token exchange & refresh: `POST https://api.wahooligan.com/oauth/token` with `client_id` + `client_secret`. (Wahoo's PKCE flow requires setting `Confidential? = No` for public apps; KROK is a confidential server app with a secret in Secret Manager.)
  - Scopes requested: `user_read workouts_read power_zones_read offline_data`. Read-only; never `email` or `*_write`.
  - **Plans note:** Wahoo's official docs state `GET /v1/plans` and `GET /v1/workouts/:id/plans` only return plans uploaded by the same app unless the app has the separate *Wahoo Plans entitlement* (`partnerships@wahoofitness.com`, active Wahoo subscription required, 3-day-before to 1-day-after window). Per KROK's scope minimization rule, `plans_read` is not requested until that entitlement is granted; this is recorded in the launch checklist as an optional follow-up.
  - **10-token limit (effective Jan 1, 2026):** Access tokens expire in 2 hours and refresh tokens are single-use. Refreshing alone does not revoke the old access token — only a subsequent API call with the refreshed token revokes the prior token. KROK refreshes tokens only when expired (within 5 minutes) and immediately before making an API call, persisting the rotated tokens before calling Wahoo.
- **Sync & webhooks:**
  - Real-time webhook: `POST /connect/wahoo/webhook` verifies `webhook_token` with timing-safe comparison against `wahoo-webhook-token` in Secret Manager, matches `user.id` to the KROK user (`providerUserId` on the connection doc), and enqueues `wahooSyncTask`.
  - Scheduled poll: `wahooSchedule` every 3 hours catches power-zone updates, edited workouts, missed webhooks, and weekly full-history reconciliation (every 7 days, up to 2 years / 20 pages) to tombstone deleted workouts.
  - Rate limits (Production: 200 / 5 min, 1,000 / hr, 5,000 / day): respects `429` + `X-RateLimit-Reset` backoff and caps pages per sync.
- **Disconnect & account deletion:**
  - `disconnectWahoo` atomically increments `connVersion` (fencing in-flight syncs), purges `ext.wahoo.workout` and `ext.wahoo.daily`, and queues a revoke task on the decrypt-only service account (`krok-wahoo-sync`) to call `DELETE https://api.wahooligan.com/v1/permissions`, then clears tokens and sets `status: 'disconnected'`.
  - Account deletion queues token revocation via `wahooBeforeDelete` before purging user data.
- **Credentials & security:** Dedicated Cloud KMS key `krok/wahoo-token`, purpose `krok-wahoo`, bound to `uid`. Only `krok-wahoo-sync` can decrypt. `wahoo-client-secret` and `wahoo-webhook-token` live in Secret Manager.

## Data correctness
- **Storage:** `ext.wahoo.workout` and `ext.wahoo.daily` via `sources/store.ts` (`src = "Wahoo"`, `id = "wahoo:<workout.id>"`). Never touches Apple Health tables.
- **No GPS / FIT downloads:** Wahoo's API Agreement forbids storing or aggregating geographic location information. KROK never downloads `workout_summary.file.url` (FIT files) and stores no GPS coordinates.
- **Upstream rules:** Wahoo's docs state `fitness_app_id < 1000` is a Wahoo app/device and `>= 1000` is a third-party app (and since Apr 2025 Wahoo stops sharing third-party completed workouts). KROK also explicitly skips any workout summary with `fitness_app_id >= 1000`.
- **Field mapping:**
  - `ext.wahoo.workout`: `s` (`starts` UTC), `dur` (`duration_active_accum` s, fallback `duration_total_accum` s, then `minutes * 60`), `e` (`s + duration_total_accum * 1000`), `dist` (`distance_accum` m), `en` (`calories_accum` kcal), `hrAvg` (`heart_rate_avg` bpm), `tz` (`time_zone`), `actName` & `sport` from Wahoo's official `workout_type_id` table, `metrics`: `wahoo_ascent_m`, `wahoo_cadence_avg_rpm`, `wahoo_power_avg_w`, `wahoo_power_np_w`, `wahoo_power_tss`, `wahoo_speed_avg_mps`, `wahoo_work_kj` (`work_accum` J ÷ 1000), `wahoo_duration_paused_s`, `wahoo_manual`, `wahoo_edited`. All Wahoo decimal strings are parsed safely.
  - `ext.wahoo.daily`: latest cycling power zone (`GET /v1/power_zones`, `workout_type_family_id === 0` preferred) dated by `updated_at` (`YYYY-MM-DD`), storing `wahoo_ftp_w`, `wahoo_critical_power_w`, `wahoo_power_zone_count`, `wahoo_power_zone_1_w`..`wahoo_power_zone_7_w`.
- **Duplicates:** Handled automatically by KROK's §2a duplicate rule (Apple Watch wins on overlap; Wahoo numbers stay source-labelled `"Wahoo"` and are never summed with Apple Health).

## User experience & design
- Follows the approved Connections hub and OAuth sheet pattern (`WithingsSheet` / `Concept2Sheet`).
- Limitation line under Wahoo before connecting: "Cloud workouts and power zones only — no direct sensor link."
- Role line once connected: "Rides, power and zones".
- Tapping **Connect Wahoo** opens Wahoo's official sign-in page in `ASWebAuthenticationSession` and returns via `krok-connect://wahoo`.

## User value and growth impact
Gives cyclists and indoor riders using ELEMNT bike computers and KICKR trainers direct power, Normalized Power, TSS, cadence, work, and FTP/power-zone context in their AI assistant without manual exports.

## Ship readiness
- Feature flag: `WAHOO_ENABLED=false` in `scripts/tasks/deploy.sh` (testers allowlist via `WAHOO_TESTERS`).
- Draft privacy policy and DPIA text added in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md` (marked draft for owner review before launch).
- Pre-launch steps (Wahoo Developer Portal secrets, webhook URL/token, real-account check, enabling `WAHOO_ENABLED`) added to `docs/integrations/LAUNCH_CHECKLIST.md`.
- Unit tests in `firebase/functions/test/unit/wahoo.test.ts`, iOS unit tests in `WahooStatusTests.swift` and `ConnectionsTests.swift`, and UI screenshot in `ScreenshotUITests.swift`.
