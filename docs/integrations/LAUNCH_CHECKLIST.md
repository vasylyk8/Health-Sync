# Integrations pre-launch checklist (owner testing pass)

Built integrations stay behind their feature flags (off by default) until the owner tests them all together once the builds are done. Each integration records its exact pre-launch taps here so nothing is forgotten.

## Pre-Wave 1 launch fixes (owner, 18 Dec 2026: done together with the owner before Wave 1 goes to users; not part of the per-integration checks)
Wave 1 = Planned workouts to the Apple Watch, File export and iOS Calendar, Daily wellness to Intervals.icu, Garmin export-ZIP importer. These change iPhone screens, so each needs a mockup or screenshots the owner OKs before merge (AGENTS.md "Screen changes"), one batched iPhone push and a quick build. Copy and placement only: no sync-engine version bump.
- [ ] **Garmin Connect: say on the first card that this is temporary.** The intro on the Garmin sheet (`Copy.Garmin.intro`, `GarminSheet.swift`) should explain that KROK is working on automatic syncing and waiting for Garmin's approval, and that importing an export ZIP is a temporary stop-gap until then. Keep the existing on-device and excluded-data points. Update the screenshot in `ScreenshotUITests.swift` and the Connections row line if it implies the import is the final feature.
- [ ] **Move "Export workouts" and Add to Calendar under Connections → Data out.** Today it is a button in Settings (`Copy.Settings.exportButton`, `ExportSheet.swift`). Make it a Data out row (`ServiceCatalog`, section `.dataOut`) that opens the same sheet. Keep the `EXPORT_ENABLED` / `EXPORT_TESTERS` gating, keep or remove the Settings entry (propose one, recommend removing it so there is one place), and update `ConnectionsTests`, the screenshot tests and the checklist taps below ("Settings → Export workouts" becomes "Connections → Data out → Export workouts").
- [ ] **Apps that do both (Intervals.icu today; later Garmin, Strava-style two-way apps): one row, not two.** Intervals.icu is listed twice on Connections (`intervals` under Data in, "reads planned workouts"; `intervals_out` under Data out, "sends workouts"), and both open the same sheet. Proposal: one row per app, shown once, with a subtitle that names both directions (for example "Plan in · workouts out"), plus a small "Both ways" heading above two-way apps; one-direction apps stay under Data in or Data out. Needs a mockup the owner OKs.
- [ ] **Intervals.icu sheet: one "Connect again" button, not two, and a calmer look.** When the person did not allow some parts on Intervals.icu's page (sending, planned workouts, daily wellness), the sheet shows a full-width black "Connect again" under each missing part. They all start the same single sign-in, so show one button after a short list of what is missing. Review the button's look at the same time (full-width black pill, no side margin, repeated per section; `connectButton` in `IntervalsSheet.swift`). Needs a mockup the owner OKs.
- [ ] **Export: workouts without a route.** A strength workout exports as a valid GPX with an empty track (no points), which some apps may reject. On the Export screen, for a workout with no route say "No route for this workout" and offer only FIT and CSV. Needs the owner's OK on the screen. (Found 18 Dec 2026 from the owner's exported files. Route trimming itself checked on a real run: FIT starts ~614 m in and ends ~589 m before the finish; Calendar event had title, time, duration and distance only, no location.)
- [ ] **Apple Watch: when to show Apple\'s "allow KROK to add workouts" prompt.** Today it appears the first time an AI send reaches the phone, and only while KROK is open (Apple shows it only in the foreground), so the first send always needs the person to open KROK. Recommendation: also offer it on the new Apple Watch screen (Connections → Data out) with one sentence of why ("so your AI can put workouts on your Watch"), keep the on-demand prompt as the fallback. Needs the owner's OK together with the Apple Watch row mockup.
- [ ] **Apple Watch: push without opening KROK.** Today the phone schedules a queued workout when KROK is opened (or at an unpredictable background refresh). The way to do it in the background is the silent push the server already sends (`sendSilentWake`), but it is switched off (`PUSH_ENABLED=false`, APNs key not uploaded). Before Wave 1: owner decides whether to turn push on (needs the APNs key and the notification wording in the privacy policy); after that, a workout still waits if the person force-quit KROK or iOS throttles silent pushes, so the assistant keeps saying "waiting for your iPhone" honestly. Test on the owner's iPhone with KROK backgrounded, not force-quit.
- [ ] **Apple Watch: more sports.** Running, cycling, walking and hiking are supported today (Apple is asked per goal and alert before anything is scheduled). Candidates, by value: swimming (pool), rowing, strength and HIIT as timed work and rest intervals (no sets, reps or weights), elliptical, stair climbing, yoga, pilates and mobility as timed steps. Which of these the Watch accepts, and with which alerts, is only known by asking Apple on a real iPhone: add a small TestFlight check that tries each sport, goal and alert with `CustomWorkout.supportsActivity` / `supportsGoal` / `supportsAlert` and reports the answers, then add the sports that pass.
- [ ] **Home flashes the old layout for about a second before the new one (owner, 19 Dec 2026).** Cause: Home picks between the classic layout (AI cards on top, two connections at the bottom) and the new Connections layout from the server's answer (`model.connectionsOffered`, read from `status.connections`), and until the first answer arrives it shows the classic one. This affects everyone, not only testers. Fix: remember the last answer on the phone and use it from the first frame, and on a first launch show a neutral loading state instead of the classic layout (`ConnectView.swift`, `AppModel.swift`). Screen change: screenshot to the owner; no mockup needed if the final layout is unchanged.
- [ ] **Launch gate, not a build task:** Garmin export-ZIP import stays off for everyone until one real Garmin export has confirmed the calorie, skin-temperature and heart-rate-zone units. (18 Dec 2026: synthetic-ZIP flow check passed on the owner's iPhone: import counts, assistant labels it Garmin Connect, Remove Garmin data purges it.)

## Concept2 Logbook (PR #243, flag `CONCEPT2_ENABLED=false`)
- [ ] Sign in to Concept2's API Key portal at https://log.concept2.com/developers/keys and register a read-only OAuth app with redirect URL `https://krok-1d60a.web.app/connect/concept2/callback`.
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `CONCEPT2_CLIENT_ID` and `CONCEPT2_CLIENT_SECRET`.
- [ ] Re-run the **deploy** workflow once so the server picks up the new secrets.
- [ ] On a real iPhone (TestFlight): open **Connections → Concept2 → Connect Concept2**, sign in with a real Concept2 Logbook account, confirm workouts import, and ask your AI about a session (splits, pace, stroke rate).
- [ ] Confirm disconnect removes all Concept2 workouts from KROK.
- [ ] Switch `CONCEPT2_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## Intervals.icu (PR #240, flag `INTERVALS_ENABLED=false`)
- See [`intervals-icu.md`](intervals-icu.md) (secrets, Require PKCE, and legal wording already done; reviewer sample plan and real-iPhone check pending for the end-of-build testing pass).

## Lyfta (PR #253, flag `LYFTA_ENABLED=false`)
- [ ] Register KROK's Lyfta OAuth client once via `POST https://api.lyftadev.com/v2/oauth/register` with redirect URL `https://krok-1d60a.web.app/connect/lyfta/callback`, scope `training:read`, and `token_endpoint_auth_method: "none"` (or `"client_secret_post"`).
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `LYFTA_CLIENT_ID` (and `LYFTA_CLIENT_SECRET` if issued).
- [ ] Re-run the **deploy** workflow once so the server picks up the new secrets.
- [ ] On a real iPhone (TestFlight): open **Connections → Lyfta → Connect Lyfta**, sign in with a real Lyfta account, confirm strength workouts import, and ask your AI about a session (sets, reps, weights, RIR, and Apple Watch overlap).
- [ ] Confirm disconnect removes all Lyfta workouts from KROK.
- [ ] Switch `LYFTA_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## Polar (PR #244, flag `POLAR_ENABLED=false`)
- [ ] Sign in to Polar AccessLink Admin at https://admin.polaraccesslink.com and create KROK's client with redirect URL `https://krok-1d60a.web.app/connect/polar/callback` and (for Live sync webhooks) webhook URL `https://krok-1d60a.web.app/connect/polar/webhook`.
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `POLAR_CLIENT_ID` and `POLAR_CLIENT_SECRET` (plus optional `POLAR_V3_CLIENT_ID`, `POLAR_V3_CLIENT_SECRET`, and `POLAR_WEBHOOK_SECRET` if Polar issues separate v3/webhook credentials).
- [ ] Re-run the **deploy** workflow once so the server picks up the new secrets.
- [ ] On a real iPhone (TestFlight): open **Connections → Polar → Connect Polar**, complete both sign-ins (**Full history** + **Live sync**), confirm workouts, sleep, Nightly Recharge, and Cardio Load import, and ask your AI about a session.
- [ ] Confirm disconnect removes all Polar workouts and daily rows from KROK.
- [ ] Switch `POLAR_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## Withings (PR #257, flag `WITHINGS_ENABLED=false`)
- [ ] **Required before enabling:** Obtain Withings' written agreement for AI/LLM use under Withings' October 2026 API Terms of Use (§11.2) and submit the Withings API Plans form (https://www.withings.com/en-us/pages/withings-api-plans-form) to lift the 10 Active Users cap (§5.5).
- [ ] Register KROK's Withings OAuth app in the Withings Developer Dashboard (https://developer.withings.com/) with callback URL `https://krok-1d60a.web.app/connect/withings/callback` and read-only scopes `user.metrics`, `user.activity`, `user.sleepevents` (no `user.info`, no blood pressure/ECG).
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `WITHINGS_CLIENT_ID` and `WITHINGS_CLIENT_SECRET`.
- [ ] Re-run the **deploy** workflow once so the server picks up the new secrets.
- [ ] On a real iPhone (TestFlight): open **Connections → Withings → Connect Withings**, sign in with a real Withings account, confirm body composition, sleep, daily activity and workouts import (and blood pressure/ECG do not), and ask your AI about weight/body fat/sleep trends.
- [ ] Confirm disconnect revokes access at Withings and removes all Withings data from KROK.
- [ ] Switch `WITHINGS_ENABLED=true` in `scripts/tasks/deploy.sh` only after Withings' written AI-use agreement is in hand.

## Planned workouts to the Apple Watch (PR #264, flag `WATCH_WORKOUTS_ENABLED=false`)
- [x] (18 Dec 2026: owner approved; terms and privacy text published; the assistant consent-page line is still to be added in code) **Required before enabling:** approve (or change) the draft terms, privacy-policy, consent-page and listing wording in [`plans/apple-watch-workouts.md`](plans/apple-watch-workouts.md); a session then puts it live. Decide whether assistants need a separate "write" permission for these tools: today they need only the plan-reading permission, so the assistant's consent page still reads as read-only (recommended: add the consent line; no separate permission, since the user asks for each send).
- [x] (18 Dec 2026: tester label set in deploy.sh) Test on your own account first: set `WATCH_WORKOUTS_TESTERS` to your account label in `scripts/tasks/deploy.sh` and re-run the **deploy** workflow.
- [ ] On your iPhone (TestFlight) with your Apple Watch: ask your AI "Put tomorrow's workout on my Apple Watch". Open KROK, tap **Allow** on Apple's prompt, then check the Watch's **Workout** app shows it under scheduled workouts with the right steps and targets.
- [ ] Also send one for later today after its planned time (and one plan without a time): check it still shows on the Watch.
- [ ] Run it, then ask "did I hit my intervals?" and check the comparison lines up step by step.
- [ ] Ask "take it off my Watch" and check it is gone from the Workout app.
- [ ] Optional: with notifications on and `PUSH_ENABLED=true`, check it reaches the Watch without opening KROK.
- [ ] Switch `WATCH_WORKOUTS_ENABLED=true` in `scripts/tasks/deploy.sh` when ready. Directory resubmission (new non-read-only tools) only when you name it.

## Google Health (flag `GOOGLE_HEALTH_ENABLED=false`)
- [ ] **Decide (cost):** Google's restricted health scopes need a yearly CASA security assessment (about $500–4,500 a year) as part of verification. Without verification KROK stays in testing mode: at most 100 test users, and their access expires every 7 days (they would have to reconnect weekly).
- [ ] **Approve the drafted wording** in `docs/legal/PRIVACY_POLICY.md` (Google Health paragraph, Google LLC recipient line, Limited Use statement) and `docs/legal/DPIA.md`, then publish the policy.
- [ ] Google Cloud console (project `krok-1d60a`) → **APIs & Services → Library**: enable the **Google Health API**.
- [ ] **APIs & Services → OAuth consent screen**: add the three scopes `googlehealth.activity_and_fitness.readonly`, `googlehealth.health_metrics_and_measurements.readonly`, `googlehealth.sleep.readonly`; add yourself as a test user.
- [ ] **APIs & Services → Credentials → Create credentials → OAuth client ID → Web application**, redirect URI `https://krok-1d60a.web.app/connect/googlehealth/callback`.
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `GOOGLE_HEALTH_CLIENT_ID` and `GOOGLE_HEALTH_CLIENT_SECRET`; re-run the **deploy** workflow once.
- [ ] Ask a session to add your tester label to `GOOGLE_HEALTH_TESTERS`, then on your iPhone (TestFlight): **Connections → Google Health → Connect Google Health**, approve at Google, and check that workouts, sleep, resting heart rate, HRV, SpO2, weight and steps arrive (a session checks the server side, including the filter syntax and page sizes on live data). Untick one box once to check the "only some of your data" line. Disconnect and check everything is gone.
- [ ] **Blocking: submit KROK for Google's OAuth verification** (only when you name it): the review must accept that KROK passes the user's Google Health data to the AI assistant the user connects (Limited Use, "user-facing features"). Keep `GOOGLE_HEALTH_ENABLED` off until it passes.
- [ ] Optional: add the Google Health logo to the Connections row after checking Google's brand rules (the row shows a "G" until then; when the logo is added, take `google_health` out of `logoAwaitingBrandCheck` in `ios/HealthSyncTests/ConnectionsTests.swift`).
- [ ] Switch `GOOGLE_HEALTH_ENABLED=true` in `scripts/tasks/deploy.sh` only after verification has passed.

## Wahoo (PR #265, flag `WAHOO_ENABLED=false`)
- [ ] In Wahoo Developer Portal (https://developers.wahooligan.com/applications), open KROK's approved Production app and confirm Redirect URI `https://krok-1d60a.web.app/connect/wahoo/callback`, scopes `user_read`, `workouts_read`, `power_zones_read`, `offline_data`, and enable Webhooks with URL `https://krok-1d60a.web.app/connect/wahoo/webhook` and a random secret Webhook Token.
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `WAHOO_CLIENT_ID`, `WAHOO_CLIENT_SECRET`, and `WAHOO_WEBHOOK_TOKEN`.
- [ ] Re-run the **deploy** workflow once so the server picks up the new secrets and provisions the KMS key (`wahoo-token`) and sync service account (`krok-wahoo-sync`).
- [ ] Review and approve the draft Wahoo wording in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md`.
- [ ] On a real iPhone (TestFlight): open **Connections → Wahoo → Connect Wahoo**, sign in with a real Wahoo account, confirm rides and power zones import (and no GPS/FIT data is stored), and ask your AI about a ride's power, NP, TSS and FTP.
- [ ] Confirm disconnect revokes access at Wahoo and removes all Wahoo data from KROK.
- [ ] Switch `WAHOO_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone. (Optional later: email `partnerships@wahoofitness.com` for the Wahoo Plans entitlement if training plans are wanted.)

## Daily wellness to coach platforms — Intervals.icu (PR #266, flag `WELLNESS_EXPORT_ENABLED=false`)
- [x] (18 Dec 2026: owner approved, published) Review and approve the draft Daily wellness wording in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md` (and confirm `NSHealthShareUsageDescription` in `ios/project.yml` covers sending daily wellness when enabled).
- [x] (18 Dec 2026: owner checked Intervals.icu wellness on iPhone: works) On a real iPhone (TestFlight, with your test account in `WELLNESS_EXPORT_TESTERS`): open **Connections → Intervals.icu**, reconnect so `WELLNESS:WRITE` is granted, confirm **Resting heart rate**, **HRV (SDNN)**, and **Blood oxygen (SpO2)** all start **off**.
- [ ] Turn on one or more metrics, tap **Save**, and confirm the values appear on your Intervals.icu calendar under the matching date (`restingHR`, `hrvSDNN`, `spO2`) without overwriting other fields.
- [ ] Switch `WELLNESS_EXPORT_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## File export and iOS Calendar (PR #267, flag `EXPORT_ENABLED=false`)
- [x] (18 Dec 2026: owner approved, published) Review and approve the draft Privacy Policy (`docs/legal/PRIVACY_POLICY.md`) and DPIA (`docs/legal/DPIA.md`) wording for on-device file export and write-only iOS Calendar.
- [ ] On a real iPhone (TestFlight, with your test account in `EXPORT_TESTERS`): open **Settings → Export workouts**, pick a recent outdoor workout, export as FIT, GPX, and CSV with 500 m trimming via the iOS share sheet, and confirm the trimmed route hides the start/end area and nothing is written to iCloud Drive.
- [ ] Tap **Add to Calendar**, confirm iOS asks for **Add Events Only** (write-only), and confirm the workout event appears in Apple Calendar with duration/distance and no GPS coordinates.
- [ ] Switch `EXPORT_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## Xert (PR #270, flag `XERT_ENABLED=false`)
- [ ] Sign in to Xert (`https://www.xertonline.com`) → **Integrations → Partner Apps → Register an app** with redirect URI `https://krok-1d60a.web.app/connect/xert/callback`, scope `activities:write`, and wait for Xert Partner App approval.
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `XERT_CLIENT_ID` and `XERT_CLIENT_SECRET`.
- [ ] Re-run the **deploy** workflow once so the server provisions `xert-token` KMS key, `krok-xert-push` SA, and `xert-client-secret`.
- [ ] Review and approve the draft Xert wording in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md`.
- [ ] On a real iPhone (TestFlight, with your test account in `XERT_TESTERS`): open **Connections → Xert → Connect Xert**, sign in with a real Xert account (with active subscription/trial), complete a workout, confirm the FIT file appears on Xert without duplicates, and confirm disconnect revokes access.
- [ ] Switch `XERT_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## Ride with GPS (PR #271, flag `RWGPS_ENABLED=false`)
- [ ] Register a Ride with GPS OAuth 2.0 app (`https://ridewithgps.com/api`) with redirect URI `https://krok-1d60a.web.app/connect/rwgps/callback` and note the Client ID and Client Secret.
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `RWGPS_CLIENT_ID` and `RWGPS_CLIENT_SECRET`.
- [ ] Re-run the **deploy** workflow once so the server provisions `rwgps-token` KMS key, `krok-rwgps-push` SA, and `rwgps-client-secret`.
- [ ] Review and approve the draft Ride with GPS wording in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md` (including the US transfer notice).
- [ ] On a real iPhone (TestFlight, with your test account in `RWGPS_TESTERS`): open **Connections → Ride with GPS → Connect Ride with GPS**, sign in with a real Ride with GPS account, complete a ride, confirm the FIT file appears on Ride with GPS without duplicates, and confirm disconnect revokes access.
- [ ] Switch `RWGPS_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## Airthings (PR #272, flag `AIRTHINGS_ENABLED=false`)
- [ ] **Blocking: get Airthings' written OK** that KROK may read a consumer's readings with the API client the consumer creates, and show them to the AI the consumer connects (draft question in `docs/integrations/plans/airthings.md`). Their Consumer API is "for personal use only" and their terms forbid unauthorized third-party access. Keep `AIRTHINGS_ENABLED` off until it is in.
- [ ] **Approve the drafted wording** in `docs/legal/PRIVACY_POLICY.md` (Airthings paragraph and recipient line) and `docs/legal/DPIA.md`, then publish the policy.
- [ ] Re-run the **deploy** workflow once so the server provisions the `airthings-credentials` KMS key and the `krok-airthings-sync` service account.
- [ ] Ask a session to add your tester label to `AIRTHINGS_TESTERS`. On your iPhone (TestFlight): **Connections → Airthings**, create the API client in your Airthings dashboard, paste Client ID and Secret, and check that your rooms show with radon, CO2, temperature and humidity (a session checks the server side against the live API: field names, units, paging). Enter a wrong secret once to see the error. Disconnect and check the readings are gone.
- [ ] Optional: add the Airthings logo after checking their brand rules (the row shows a letter until then; then take `airthings` out of `logoAwaitingBrandCheck` in `ios/HealthSyncTests/ConnectionsTests.swift`).
- [ ] Switch `AIRTHINGS_ENABLED=true` in `scripts/tasks/deploy.sh` only after Airthings' OK.

## Nolio (PR #275, flag `NOLIO_ENABLED=false`)
- [ ] **Partner App & Connector exception (API Terms §3.3):** Create a Nolio account, register a v2 Partner App at `https://www.nolio.io/customize/?show=27` with redirect URI `https://krok-1d60a.web.app/connect/nolio/callback`, enable scopes `real:read` and `real:write`, and request Nolio's Connector exception (§3.3). Keep `NOLIO_ENABLED=false` until approved.
- [ ] **Branding / media kit (§13.3–13.4):** Verify KROK's Nolio logo asset (`Logo-nolio.imageset`) and the `"Compatible with Nolio."` wording against Nolio's media-kit rules before enabling publicly.
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `NOLIO_CLIENT_ID` and `NOLIO_CLIENT_SECRET`.
- [ ] Re-run the **deploy** workflow once so the server provisions `nolio-token` KMS key, `krok-nolio-push` SA, and `nolio-client-secret`.
- [ ] Review and approve the draft Nolio wording in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md`, then publish the policy.
- [ ] On a real iPhone (TestFlight, with your test account in `NOLIO_TESTERS`): open **Connections → Nolio → Connect Nolio**, verify both `real:read` and `real:write` scopes, complete a workout, confirm the FIT workout imports into Nolio without duplicates, and confirm disconnect revokes access.
- [ ] Switch `NOLIO_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## MCP registries (PR #278, not submitted)
- [ ] **Only when you decide to publish:** review [`docs/submission/MCP_REGISTRIES_DRAFT.md`](../submission/MCP_REGISTRIES_DRAFT.md) and root [`server.json`](../../server.json) (`io.github.vasylyk8/krok`).
- [ ] **Official MCP Registry:** install `mcp-publisher` (`brew install mcp-publisher`), run `mcp-publisher validate`, `mcp-publisher login github`, and `mcp-publisher publish` from the repo root, then verify via `curl -s "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.vasylyk8/krok&version=latest"`.
- [ ] **Glama:** wait ~1 hour after Official MCP Registry publication for Glama's automatic import of `https://krok-1d60a.firebaseapp.com/mcp`, then sign in to Glama with GitHub and claim ownership (root [`glama.json`](../../glama.json) is already in place). Decide separately whether to allowlist Glama's OAuth callback URL in `firebase/functions/src/auth/oauth.ts` if you want Glama's hourly health check to authenticate as a test user.
- [ ] **PulseMCP:** confirm automatic indexing at `https://www.pulsemcp.com/servers?q=krok` once Official MCP Registry is live (manual submissions at `pulsemcp.com/submit` have been paused since Sep 2026).
- [ ] **Smithery:** skipped (MCP Proxy, API, CLI, and accounts shut down 31 Oct 2026 per `smithery.ai/future`; no self-serve submission).

## Train xHale (PR #276, flag `XHALE_ENABLED=false`)
- [x] (16 Dec 2026: issued; secret by one-time link) Request OAuth client credentials from Train xHale (`APPLICATIONS.md` §18.15) with redirect URI `https://krok-1d60a.web.app/connect/xhale/callback` (`write` + `upload` scopes). Keep `XHALE_ENABLED=false` until approved.
- [ ] Verify KROK's Train xHale icon asset (`Logo-train_xhale.imageset`) and the `"Compatible with Train xHale."` wording against any branding terms provided with the credentials before enabling publicly.
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `XHALE_CLIENT_ID` and `XHALE_CLIENT_SECRET`.
- [ ] Re-run the **deploy** workflow once so the server provisions `xhale-token` KMS key, `krok-xhale-push` SA, and `xhale-client-secret`.
- [ ] Review and approve the draft Train xHale wording in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md`, then publish the policy.
- [ ] Update `NSHealthShareUsageDescription` in `ios/project.yml` to name Train xHale (shared checklist §3) when preparing the release build before enabling `XHALE_ENABLED=true`.
- [ ] On a real iPhone (TestFlight, with your test account in `XHALE_TESTERS`): open **Connections → Train xHale → Connect Train xHale**, verify OAuth consent and callback, complete a workout, confirm the FIT workout arrives once in Train xHale without duplicates, and confirm disconnect revokes access.
- [ ] Switch `XHALE_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## Garmin Connect export-ZIP importer (PR #279, flag `GARMIN_EXPORT_ENABLED=false`)
- [ ] **Verify on a real Garmin Connect GDPR export ZIP:** confirm `summarizedActivities.json` `calories` unit (kcal vs kJ) before deciding whether to keep `en` FIT-only or fall back to JSON; confirm `healthStatusData.json` `SKIN_TEMP_C` meaning (absolute °C vs baseline delta), `bmrKilocalories`, and `hrTimeInZone_1..5` units/1-based indexing.
- [x] (18 Dec 2026: owner approved, published) **Review and approve the draft Privacy Policy & DPIA wording** in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md`, then publish.
- [ ] **Optional brand asset check:** add `Logo-garmin.imageset` after checking Garmin's trademark guidelines and remove `"garmin"` from `logoAwaitingBrandCheck` in `ios/HealthSyncTests/ConnectionsTests.swift`.
- [x] (18 Dec 2026: passed on a synthetic ZIP only: counts, assistant labels it Garmin Connect, Remove purges; real-export unit check still open) **On a real iPhone (TestFlight, with your test account in `GARMIN_EXPORT_TESTERS`):** request/download an export from `garmin.com/account/datamanagement`, open **Connections → Garmin Connect → Import Garmin export ZIP**, verify workout/day counts + excluded-file skipping + re-import replacement + **Remove Garmin data** immediate purge.
- [ ] **Switch `GARMIN_EXPORT_ENABLED=true`** in `scripts/tasks/deploy.sh` when ready to offer export-ZIP import to all users (live Garmin Health/Activity API still waits on partner approval in `docs/integrations/garmin.md`).

## Suunto read/data-in (PR #283, flag `SUUNTO_ENABLED=false`)
- [ ] **Wait for 2ndOp Inc partner approval** and sign Suunto's Cloud API Agreement (`apizone.suunto.com`, confirming AI assistant use fits terms; subscribe to Developer API first and Production API before launch).
- [ ] **Register OAuth & webhook URLs in Suunto API Zone:** redirect URI `https://krok-1d60a.web.app/connect/suunto/callback` and notification URL `https://krok-1d60a.web.app/connect/suunto/webhook`.
- [ ] **Add GitHub → Settings → Secrets and variables → Actions:** `SUUNTO_CLIENT_ID`, `SUUNTO_CLIENT_SECRET`, `SUUNTO_SUBSCRIPTION_KEY`, and `SUUNTO_WEBHOOK_SECRET`, then run `deploy` once so `provision.sh` creates KMS key `suunto-token`, `krok-suunto-sync`, Secret Manager entries, and `suuntoAttempts` TTL.
- [ ] **Verify on first live approved Suunto account (with your test account in `SUUNTO_TESTERS`):** inspect real `/v3/workouts/` (`energyConsumption` kcal vs joules and `activityId` values) and `/247samples/sleep`, `/247samples/recovery`, `/247/daily-activity-statistics` field names/units (`hrvRmssd`, sleep durations, daily energy joules) before enabling for all users.
- [ ] **Review Privacy Policy, DPIA & brand guidelines:** approve draft wording in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md`, approve `SuuntoSheet` screenshots, and optionally add `Logo-suunto.imageset` (removing `"suunto"` from `logoAwaitingBrandCheck` in `ConnectionsTests.swift`).
- [ ] **Switch `SUUNTO_ENABLED=true`** in `scripts/tasks/deploy.sh` once approved and verified live (send queue `suunto_out` stays a separate later PR).

## Map My Tracks (PR #282, flag `MMT_ENABLED=false`)
- [ ] Request API v3 OAuth 2.0 client credentials from Tinderhouse Ltd (`support@mapmytracks.com` or `mapmytracks.com/contact`, draft message in `docs/integrations/APPLICATIONS.md` §18.11) with redirect URI `https://krok-1d60a.web.app/connect/mapmytracks/callback`. Keep `MMT_ENABLED=false` until approved.
- [ ] Confirm on Map My Tracks' live OAuth endpoint whether `/api3/oauth/authorize` expects `redirect_uri` or `redirect_url` once credentials arrive.
- [ ] Verify KROK's Map My Tracks icon asset (`Logo-map_my_tracks.imageset`) and the `"Compatible with Map My Tracks."` wording against Map My Tracks' brand rules before enabling publicly.
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `MMT_CLIENT_ID` and `MMT_CLIENT_SECRET`.
- [ ] Re-run the **deploy** workflow once so the server provisions `mmt-token` KMS key, `krok-mmt-push` SA, and `mmt-client-secret`.
- [ ] Review and approve the draft Map My Tracks wording in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md`, then publish the policy.
- [ ] Update `NSHealthShareUsageDescription` in `ios/project.yml` to name Map My Tracks (shared checklist §3) when preparing the release build before enabling `MMT_ENABLED=true`.
- [ ] On a real iPhone (TestFlight, with your test account in `MMT_TESTERS`): open **Connections → Map My Tracks → Connect Map My Tracks**, sign in, complete a workout, confirm the private FIT workout appears on Map My Tracks without duplicates across token refresh, and confirm disconnect revokes access.
- [ ] Switch `MMT_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## Google Antigravity (PR #284, flag `ANTIGRAVITY_ENABLED=false`, not submitted)
- [ ] **Review and approve the draft legal wording** in `docs/legal/PRIVACY_POLICY.md`, `docs/legal/TERMS_OF_SERVICE.md`, and `docs/legal/DPIA.md`, then ask a session to publish the wording to `firebase/hosting/privacy.html` and `terms.html` and add an Antigravity card to `firebase/hosting/setup.html`.
- [ ] **Validate the plugin bundle locally** on a computer with `agy` installed (the cloud VM does not have `agy`): run `agy plugin validate --strict ./plugins/antigravity/krok` and confirm zero errors or warnings.
- [ ] **End-to-end check on your own account** (`be6b008f` is already in `ANTIGRAVITY_TESTERS`): run `agy plugin install https://github.com/vasylyk8/Health-Sync/tree/main/plugins/antigravity/krok` (or install from a local checkout), complete Sign in with Apple on KROK's consent page, ask a workout question in Antigravity, then open **Connections → Antigravity → Disconnect Antigravity** on your iPhone (TestFlight) and confirm access stops immediately.
- [ ] **Optional brand asset check:** check Google Antigravity brand guidelines if you want to replace the `"A"` letter tile in iOS with an Antigravity logo asset (`Logo-antigravity.imageset`).
- [ ] **Switch `ANTIGRAVITY_ENABLED=true`** in `scripts/tasks/deploy.sh` once legal wording is live and you are ready to open Antigravity sign-in to all users.
- [ ] **Submit to the Antigravity Marketplace** (only when you decide to submit): fill out the official partner interest form linked from `https://antigravity.google/docs/marketplace/` using [`docs/submission/ANTIGRAVITY_MARKETPLACE_DRAFT.md`](../submission/ANTIGRAVITY_MARKETPLACE_DRAFT.md) (share `krok-reviewer-directory` test credentials privately only if Google's reviewers ask).

## MapMyFitness (PR #286, flag `MMF_ENABLED=false`)
- [ ] Submit partner API access request (`docs/integrations/APPLICATIONS.md` §18.12) with OAuth redirect URI `https://krok-1d60a.web.app/connect/mapmyfitness/callback` (note MapMyFitness's public portal states partner review is required for new upload partners). Keep `MMF_ENABLED=false` until approved.
- [ ] Once credentials arrive, verify against live v7.1 responses that `/v7.1/privacy_option/0/` resolves to Private and verify all mapped `/v7.1/activity_type/<id>/` IDs.
- [ ] Review MapMyFitness Brand Guidelines (Figma brand kit & official Connect button assets) and confirm `Logo-mapmyfitness.imageset` and `"Compatible with MapMyFitness."` attribution match brand rules before public launch.
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `MMF_CLIENT_ID` and `MMF_CLIENT_SECRET`.
- [ ] Re-run the **deploy** workflow once so the server provisions `mmf-token` KMS key, `krok-mmf-push` SA, and `mmf-client-secret`.
- [ ] Review and approve the draft MapMyFitness US transfer wording (**Outside Interactive, Inc.**) in `docs/legal/PRIVACY_POLICY.md` and `docs/legal/DPIA.md`, then publish the policy.
- [ ] Update `NSHealthShareUsageDescription` in `ios/project.yml` to name MapMyFitness (shared checklist §3) when preparing the release build before enabling `MMF_ENABLED=true`.
- [ ] On a real iPhone (TestFlight, with your test account in `MMF_TESTERS`): open **Connections → MapMyFitness → Connect MapMyFitness**, sign in, complete a workout, confirm the private workout appears on MapMyFitness without duplicates across retries/token refresh, and confirm disconnect revokes access.
- [ ] Switch `MMF_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## Muse (PR #287, flag `MUSE_ENABLED=false`)
- [ ] **Re-run Muse credential test after deploy:** once the `deploy` workflow on `main` finishes, open **platform.muse.ai** → KROK submission / credential test and tap **Sign in again** using the reviewer test credentials (`krok-reviewer-directory` — never delete or reset this account).
- [ ] **Review and approve the draft legal wording** for Meta / Muse (`https://muse.ai/privacy`, default-on AI training under `Settings → Data controls → Help improve our AI models`, `MEMORY.md` / chat retention after disconnect, and Muse's 2-hour access credential lifetime) in `docs/legal/PRIVACY_POLICY.md`, `TERMS_OF_SERVICE.md`, and `DPIA.md`, then publish to `firebase/hosting/privacy.html` and `terms.html`.
- [ ] **End-to-end check on your own Muse account** (`be6b008f` is already in `MUSE_TESTERS`): connect KROK in Muse, confirm `"Connect KROK to Muse"` / `"Allow Muse to read your data?"`, ask a training question, then open **Connections → Muse → Disconnect Muse** on your iPhone (TestFlight) and confirm access stops immediately.
- [ ] **Optional brand asset check:** check Meta's Muse brand guidelines if you want to replace the `"M"` letter tile in iOS with a Muse logo asset (`Logo-muse.imageset`).
- [ ] **Switch `MUSE_ENABLED=true`** in `scripts/tasks/deploy.sh` once legal wording is live and real-account verification passes.

## Perplexity (PR #288, flag `PERPLEXITY_ENABLED=false`)
- [ ] **Review and approve the draft legal wording** for Perplexity AI, Inc. (`https://www.perplexity.ai/hub/legal/privacy-notice`, Consumer Health Data disclosure, opt-out/Incognito training note, US transfer + VeraSafe Art. 27 rep) in `docs/legal/PRIVACY_POLICY.md`, `TERMS_OF_SERVICE.md`, and `DPIA.md`, then publish to `firebase/hosting/privacy.html` and `terms.html`.
- [ ] **End-to-end check on a real Perplexity Pro/Max/Enterprise account** (`be6b008f` is already in `PERPLEXITY_TESTERS`): add KROK (`https://krok-1d60a.firebaseapp.com/mcp`) via Perplexity **Add custom → Connector → Remote**, verify consent shows `"Connect KROK to Perplexity"`, ask a workout question, then open **Connections → Perplexity → Disconnect Perplexity** on your iPhone (TestFlight) and confirm access stops immediately.
- [ ] **Optional brand asset check:** check Perplexity brand rules if replacing the `"P"` letter tile with `Logo-perplexity.imageset`.
- [ ] **Switch `PERPLEXITY_ENABLED=true`** in `scripts/tasks/deploy.sh` once legal wording is live and real-account verification passes.

## Grok (incl. Grok Bot) (flag `GROK_ENABLED=false`)
- [ ] **Review SpaceX Super Intelligence sensitive-data & Privacy Mode rules:** inspect SpaceX Super Intelligence's [Privacy Policy](https://spacexsi.com/legal/privacy-policy) (§2 notes SpaceXSI does not aim to collect sensitive personal information, including health, and asks users not to provide it), [Europe Privacy Policy Addendum](https://spacexsi.com/legal/europe-privacy-policy-addendum), and [Terms of Service](https://spacexsi.com/legal/terms-of-service), decide whether extra in-app notice/opt-out guidance on **Privacy Mode** / model training is needed, and approve + publish the draft wording in `docs/legal/PRIVACY_POLICY.md`, `TERMS_OF_SERVICE.md`, and `DPIA.md` to `firebase/hosting/privacy.html` and `terms.html`.
- [ ] **End-to-end check on a real Grok account** (`be6b008f` is already in `GROK_TESTERS`): add KROK (`https://krok-1d60a.firebaseapp.com/mcp`) under `https://grok.com/connectors` (custom), verify consent shows `"Connect KROK to Grok"`, ask a workout question, then open **Connections → Grok → Disconnect Grok** on your iPhone (TestFlight) and confirm access stops immediately.
- [ ] **Optional brand asset check:** check Grok / SpaceXSI brand guidelines if replacing the `"G"` letter tile with `Logo-grok.imageset`.
- [ ] **Switch `GROK_ENABLED=true`** in `scripts/tasks/deploy.sh` once legal wording is approved/live and real-account verification passes.

## Manus (flag `MANUS_ENABLED=false`)
- [ ] **Review and approve the draft legal wording** for Manus AI (`https://manus.im/privacy`, `https://manus.im/terms`, connector data persistence in conversations/task files/object storage/memory, and international transfer) in `docs/legal/PRIVACY_POLICY.md`, `TERMS_OF_SERVICE.md`, and `DPIA.md`, then publish to `firebase/hosting/privacy.html` and `terms.html`.
- [ ] **End-to-end check on a real Manus account** (`be6b008f` is already in `MANUS_TESTERS`): add KROK (`https://krok-1d60a.firebaseapp.com/mcp`) as a custom MCP connector in Manus, verify consent shows `"Connect KROK to Manus"`, ask a training question, then open **Connections → Manus → Disconnect Manus** on your iPhone (TestFlight) and confirm access stops immediately.
- [ ] **Optional brand asset check:** check Manus brand rules if replacing the `"M"` letter tile with `Logo-manus.imageset`.
- [ ] **Switch `MANUS_ENABLED=true`** in `scripts/tasks/deploy.sh` once legal wording is live and real-account verification passes.

## Notion Custom Agents (flag `NOTION_ENABLED=false`)
- [ ] **Review and approve the draft legal wording** for Notion Labs (`https://www.notion.com/trust/privacy-policy`, `https://www.notion.com/help/notion-ai-security-practices`), including the explicit caution to keep KROK-connected Custom Agents private (shared teammates inherit the creator's KROK OAuth access) in `docs/legal/PRIVACY_POLICY.md`, `TERMS_OF_SERVICE.md`, and `DPIA.md`, then publish to `firebase/hosting/privacy.html` and `terms.html`.
- [ ] **End-to-end check on a live Notion Business/Enterprise workspace** (`be6b008f` is already in `NOTION_TESTERS`, with admin custom MCP enabled): connect KROK (`https://krok-1d60a.firebaseapp.com/mcp`) to a private Custom Agent, verify consent shows `"Connect KROK to Notion"`, ask a training question, leave the agent idle past 15 minutes and run simultaneous triggers/prompts to verify Notion handles single-use refresh rotation cleanly (if Notion fires parallel refresh requests concurrently, evaluate before launch without weakening replay revocation unnecessarily), then tap **Connections → Notion → Disconnect Notion** on your iPhone (TestFlight) and confirm access stops immediately.
- [ ] **Optional brand asset check:** check Notion brand guidelines if replacing the `"N"` letter tile with `Logo-notion.imageset`.
- [ ] **Switch `NOTION_ENABLED=true`** in `scripts/tasks/deploy.sh` once legal wording is live and workspace verification passes.

## Developer agents (Codex, Claude Code, Cursor, Gemini CLI, OpenClaw, Hermes Agent) (PR #292, flag `DEV_AGENTS_ENABLED=false`)
- [ ] **Review and approve the draft legal wording** for developer agents (`PRIVACY_POLICY.md`, `TERMS_OF_SERVICE.md`, `DPIA.md`: OpenAI Codex, Anthropic Claude Code, Anysphere Cursor Privacy Mode & Cloud Agents US transfer, Google Gemini CLI, OpenClaw, Nous Research Hermes Agent, local token storage, and BYOK model forwarding), then publish to `firebase/hosting/privacy.html` and `terms.html`.
- [ ] **Live end-to-end verification with each client** (`be6b008f` is already in `DEV_AGENTS_TESTERS`): test loopback OAuth + PKCE with Codex CLI (`/callback/<segment>`), Claude Code, Cursor (IDE loopback + Cloud Agents `https://www.cursor.com/agents/mcp/oauth/callback`), Gemini CLI, OpenClaw, and Hermes Agent, plus RFC 8628 device-code authorization (`/connect?device=1` manual entry & `verification_uri_complete`, including `slow_down` polling and TestFlight **Connections → Disconnect**).
- [ ] **Switch `DEV_AGENTS_ENABLED=true`** in `scripts/tasks/deploy.sh` once legal wording is live and client verification passes.
