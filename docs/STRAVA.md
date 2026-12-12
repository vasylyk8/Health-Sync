# Strava: automatic workout push (pilot)

Sends a KROK user's new workouts from Apple Health to their own Strava account, automatically. "Recent workouts" lists every workout of the past year (newest first, at most 200); ones not sent automatically (before connecting, or of a type not chosen) can be synced by hand there. The audience is people whose workouts are recorded by apps Strava does not import (Strava's Apple Health import takes only Apple Workout app and Fitness+ workouts).

**Push only.** KROK never reads Strava data. Strava's API Policy (in force 1 June 2026) bans Strava data in any AI context (§5.3) and third-party MCP servers over it (§5.16). The AI tools never read anything Strava-related; a test (`test/unit/strava.test.ts`, "firewall") fails if MCP code imports `src/strava/` or reads the Strava collections.

## Status (Dec 2026)
- **Server:** built, tested with a fake Strava, deployed and **offered to everyone** (`STRAVA_ENABLED=true`, owner decision, 11 Dec 2026); Strava's athlete cap (`STRAVA_ATHLETE_CAP`, 10 until Strava's review) still limits connections, and people over it see "full right now". Never to the synthetic monitor.
- **iPhone:** written, not yet compiled or tested (no Swift in the build cloud; `ios-ci` runs only on a pull request or `main`). `ios/HealthSync/Strava/` holds the source rules, the FIT encoder (byte-for-byte port of the server's, checked against `shared/strava-fit-fixtures.json`), the Apple Health reader and the push queue; `Views/StravaSheet.swift` is the screen. Hidden unless the server offers Strava to the account.
- **Phone push, in short:** after each sync, workout wake-up, route wake-up, phone unlock and background refresh, the phone looks at workouts that ended after connecting (last 8 days at most), applies the same rules as the server, waits up to 15 minutes for an outdoor route, builds the file and hands it to `stravaUpload`. A new type in "Choose" mode is held and asked about once (notification plus the Strava screen); no answer in 7 days means not sent. Its queue is a file excluded from backups, holding ids, type names and times only.
- **Not verified:** anything against real Strava (strava.com is blocked from the build cloud), Apple bundle ids of each recorder, Strava's duplicate behaviour, calories meaning. Settled by the owner's real-phone checklist below.
- **Release gate:** stays owner-only until the real-phone checklist passes, the legal wording below is approved, and Strava's answer to Q1 is not a no.

## How it works (server, `firebase/functions/src/strava/`)
- **Connect:** `stravaConnectStart` (callable) checks the athlete cap (`STRAVA_ATHLETE_CAP`, default 10, counts every connected KROK account including the owner) and returns Strava's authorize URL with scope `activity:write` only and a single-use state (10 minutes, stored hashed). `stravaCallback` (`/strava/callback` on the OAuth host) consumes the state, exchanges the code, checks `activity:write` was granted (otherwise revokes), stores the tokens encrypted with Cloud KMS (`krok/strava-token`, bound to the uid), keeps only a sha256 of the athlete id (`athleteKey`, for the removal notice), drops the rest of the athlete profile, and redirects to `krok-strava://done?status=ok|cancelled|expired|missing_write_scope|error`. No tokens in the URL.
- **Tokens:** refreshed 5 minutes before expiry under a 20-second lease; Strava rotates refresh tokens, so the newest pair is always written before use. A refused refresh sets status `reconnect`.
- **Upload:** the phone builds the FIT file and calls `stravaUpload` (runs as `krok-strava-push`, the only identity that can decrypt tokens). The server checks the workout against the copy already synced to KROK (never trusts the phone): ended after connecting, type allowed, source allowed, no overlap with a Strava-written workout. Apple Workout app and Fitness+ workouts are sent like any other (the "skip Apple workouts" switch was removed: a person who sees duplicates turns off one of the two imports). Rules for sources are in `shared/strava-sources.json`, shared with the phone.
- **Recent workouts:** the phone lists every workout of the past year (at most 200; owner decision, Dec 2026, was 30 days / 50). Both numbers come from the server (`RECENT_DAYS`, `RECENT_MAX` in `store.ts`, sent as `recentDays`/`recentMax` with the status), so changing them needs only a server deploy for app 1.2.5+; older apps keep their built-in 30 days / 50. The phone keeps its record of finished items for the same year, so old rows still read Synced. Each row shows Sync (a button), Syncing…, Synced (processed, handed or duplicate, or skipped as already on Strava), Failed, Check Strava (delivery_unknown), or Can't sync with a short reason (Strava's own copy, entered by hand, unknown app, unsupported type, waiting for a type answer). A Sync tap sends one with `manual: true`. The server then skips the "after connecting" and type rules but keeps every other one, and refuses anything older than `RECENT_DAYS`. Under the workout name each row shows the date, the distance (or the time when there is none) and the recording app when it is not Apple's (e.g. "Dec 10 · 1 h 5 min · Hevy"). KROK cannot see Strava, so a workout deleted there still reads Synced: tapping (or swiping) a Synced row offers **Sync again**, which sends it with `again: true`. The server then replaces a processed, duplicate or handed delivery with a new claim (never one in flight or delivery_unknown) and uploads again; if Strava still has it, Strava answers duplicate and the row says "Already on Strava" for a few seconds.
- **Settings screen:** "All workouts" / "Some workouts", with the person's own types indented inside the same box under "Some workouts". Changes wait for Save (Done becomes Save, Cancel appears and asks before discarding; swiping the sheet away is blocked meanwhile).
- **Title and KROK line** (`describe.ts`): fixed rules, km and English, from the FIT file and the person's own synced workouts of the past year (Strava copies and typed entries left out, two recordings of one session counted once). Title: sport and distance (or duration), "Long" only against the person's own last 6 weeks, "Hilly" only from real climbing. Description: "🐊 Synced with KROK: " (`KROK_PREFIX`) and up to two insights (longest/fastest since a date at least 30 days back, 7-day volume, negative split, even pacing, fastest km, how often). Never effort words or heart rate (people hide heart rate on Strava; text would show it). Always on in the app (no switch); the server still honours a stored `krokLine: false`. Never logged. If it cannot be worked out, the workout goes with Strava's own title.
- **Never sent:** workouts Strava itself wrote into Apple Health, and manual Health app entries. Unknown sources are held during the pilot.
- **Delivery states:** `claimed → posted → processed | duplicate | failed | delivery_unknown`, then `handed` once Strava's answer is forgotten (7 days after hand-over, §6.2). A send whose answer was lost becomes `delivery_unknown` and is **never re-sent automatically** (Strava may have created it); the app says "Check Strava". Status is checked at +2 s and +5 s, then by Cloud Task (`stravaPollTask`, 15 s → 30 min backoff).
- **Kept:** KROK's own delivery record (workout id, connection, time handed over). The Strava upload id is cleared once settled and within 24 h at the latest; Strava's answer (processed, duplicate, failed and its reason) becomes `handed` after 7 days (`stravaCleanup`, daily, by each record's `tidyAt`); Strava's 7-day cache limit (§6.2). No Strava activity id is ever stored.
- **Endpoints allowed** (enforced in `client.ts` and tests): `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` (fallback `/oauth/deauthorize`, retired by Strava 1 June 2027), `POST /uploads`, `GET /uploads/{id}`. Base URL is `STRAVA_API_BASE_URL` (Strava moves to `api-v3.strava.com` on 4 Jan 2027).
- **Disconnect / account deletion:** the revoke is queued first (`stravaRevokeTask`, 12 attempts), then the connection is removed. Account deletion revokes before deleting (`beforeDelete` in `purgeUserData`).
- **Rate limits:** no global queue. A 429 answers the phone "retry later" and the phone's queue retries.

## Settings (deploy environment, `scripts/tasks/deploy.sh`)
| Name | Meaning |
|---|---|
| `STRAVA_ENABLED` | `true` offers it to everyone (except the monitor). Server default `false`; `deploy.sh` sets `true`. |
| `STRAVA_TESTERS` | Comma list of hashed account labels offered it while off. Default: the owner. |
| `STRAVA_CLIENT_ID` | From the Strava API app (repository secret). |
| `STRAVA_CLIENT_SECRET` | Repository secret; stored in Secret Manager `strava-client-secret` by `provision`. |
| `STRAVA_ATHLETE_CAP` | Connected accounts allowed (Strava's limit for the app). Default 10. |
| `STRAVA_API_BASE_URL` | Default `https://www.strava.com/api/v3`. |

## Operating it
- Alert **"Strava push needs attention"** fires on repeated `strava problem` log lines: `delivery_unknown` (a send whose answer was lost), `rate_usage` (70% of Strava's 15-minute or daily limit used), `callback_failed`, `poll_enqueue_failed`, `revoke_after_refresh_failed`.
- **Incident notice:** Strava's API Agreement requires telling Strava of a security incident affecting Strava data within 24 hours. KROK holds only tokens and short-lived upload ids; if the token key or the `krok-strava-push` identity may be compromised, switch off (`STRAVA_ENABLED=false`, remove testers), rotate the client secret in Strava's settings, and email Strava developer support the same day.
- **Removed on Strava:** Strava's webhook (one subscription per API app, created idempotently by `scripts/tasks/strava-webhook.mjs` at every deploy; callback `/strava/webhook`, verify token derived from the client secret) tells KROK when an athlete removes KROK in Strava's settings. The notice is not signed, so `stravaDeauthTask` removes the connection only after Strava refuses that connection's own refresh token; that frees the athlete's place under the cap. Connections store only `athleteKey`, a sha256 of the athlete id; connections made before it existed are each checked when a notice for an unknown athlete arrives. Not verified yet: whether Strava sends this notice to apps holding only `activity:write` (Q5). Without it, a removal shows as "connect again" at the next upload and the place stays taken until the person disconnects in KROK.
- **Connect button:** the consent screen uses Strava's official "Connect with Strava" artwork (orange, 193×48, unmodified; `StravaConnect` in the asset catalog), as Strava's brand guidelines require.
- **Turn off for everyone:** set `STRAVA_ENABLED=false` and empty `STRAVA_TESTERS`, redeploy. Existing connections stay connected but the phone stops getting "offered"; users can still disconnect.
- **Usage:** KROK Analytics tool `strava_overview` (funnel, handovers, decisions, settings, prompts, disconnects). It counts KROK's own events only; Strava's processed/duplicate/error outcomes are not aggregated until Strava agrees in writing (§5.4, Q3). Groups under 5 people are withheld.

## Owner steps before the pilot
1. On strava.com (logged in to the paid Strava account): Settings → My API Application → create the app. Name "KROK", website `https://2ndopinions.ai`, Authorization Callback Domain: `krok-1d60a.firebaseapp.com`. Upload the KROK icon.
2. Raise the athlete limit to 10 at https://www.strava.com/settings/api (done, Dec 2026).
   Beyond 10 needs Strava's Developer Program review (form linked from the same page): screenshots of everywhere Strava appears in KROK and of the official Connect button, plus the app's description. Strava gives no timeline and reviews have taken months. Send it only once the official button and the removal notice are live.
3. Send me nothing secret in chat. In GitHub: repository → Settings → Secrets and variables → Actions → add `STRAVA_CLIENT_ID` and `STRAVA_CLIENT_SECRET` from the Strava app page. I run provisioning and deploy after that.
4. Send the question below to Strava developer support from the developer account.
5. Later, on your iPhone: the real-phone checklist.

## Question to Strava (owner sends from the developer account; reply to support@2ndopinions.ai)
Subject: Write-only upload integration for KROK: policy questions

> Hello Strava developer team,
>
> We build KROK, an iPhone app (EU-hosted) that mirrors a person's own Apple Health workouts so they can ask an AI assistant of their choice about their training. We would like to add a write-only Strava feature: the athlete connects Strava with scope `activity:write` only, and KROK uploads FIT files built on the phone from workouts other apps wrote to Apple Health (Strava's Apple Health import skips them). We never call read endpoints, and nothing Strava returns reaches any AI. Our questions:
>
> 1. Is this write-only use allowed under API Policy §§5.2, 5.3 and 5.16, given that the rest of our app gives AI assistants access to the athlete's Apple Health data (not Strava data)?
> 2. May we keep our own delivery record (our workout id and the time we handed it to Strava) beyond 7 days? Upload ids and statuses Strava returns are deleted within 7 days.
> 3. May we report aggregate counts of upload outcomes (processed, duplicate, error) in our internal product analytics?
> 4. When the Strava app writes activities into Apple Health and the athlete shares Apple Health with KROK, is that data "Strava Data" under §5.3? We never upload it back to Strava.
> 5. Does the athlete deauthorization webhook fire for applications that hold only `activity:write`?
> 6. What is the review path to go beyond 10 athletes for an upload-only integration?
> 7. We set each uploaded activity's title (e.g. "Long Run · 22.0 km") and add one line to its description such as "🐊 Synced with KROK: Longest run since 12 Aug.", computed from the athlete's own Apple Health data (no Strava data, no links). Is this acceptable under §5.12 and your brand guidelines?
>
> Thank you,
> KROK (support@2ndopinions.ai)

## Developer Program application (beyond 10 athletes)
Form: https://share.hsforms.com/1VXSwPUYqSH6IxK0y51FjHwcnkd8 (HubSpot; linked from Strava's developer pages, reported by other developers, not confirmed on Strava's own page from here). Owner submits from the Strava developer account. Strava reportedly reviews only apps close to their 10-athlete capacity, so submit once about 8 athletes are connected (daily report shows Strava connections). The exact form fields are not known in advance; these answers cover the usual ones.

**Screenshots** (simulator, synthetic data; regenerate from `review-strava-*` / `review-home-chips*` in ios-ci): 1 Home with the Strava entry, 2 consent screen with the official Connect with Strava button, 3 connected settings, 4 recent workouts. Optionally 5: one KROK-uploaded activity on the owner's own Strava (set to Only Me), showing the title and the KROK line.

**Application name:** KROK
**Website:** https://krok-1d60a.web.app · **Privacy policy:** https://krok-1d60a.web.app/privacy · **Support:** support@2ndopinions.ai
**Platform:** iPhone app (App Store), server in the EU (Google Cloud, europe-west1)
**Scopes:** `activity:write` only
**Requested capacity:** 500 athletes

**Description (what the app does and how it uses Strava):**
> KROK is an iPhone app that mirrors a person's own Apple Health data to a private EU server so they can ask an AI assistant of their choice about their training. Our Strava integration is upload-only: with the athlete's explicit consent, KROK sends workouts recorded by other apps in Apple Health (for example Runna, Hevy, Zwift or Bevel), which Strava's own Apple Health import skips, to the athlete's Strava account as FIT files built on the phone. Each upload gets a title and a one-line note computed from the athlete's own Apple Health history.
>
> We request `activity:write` only and call only the token, revoke and upload endpoints (POST /uploads, GET /uploads/{id}). We never call read endpoints, never display Strava data, and nothing Strava returns reaches any AI. Tokens are encrypted with a dedicated Cloud KMS key; we keep no activity ids, no athlete profile, and upload ids for at most 7 days. Athletes can disconnect in the app at any time (we call /oauth/revoke), and we subscribe to the athlete deauthorization webhook so access removed on Strava is reflected in KROK. We honour the rate-limit headers and upload each workout once, with no polling of athlete data or backfills.
>
> The consent screen states what is sent (type, times, GPS route, heart rate, power, cadence, distance, elevation, calories), that Strava, Inc. in the US receives it under its own terms, that visibility follows the athlete's Strava privacy settings, and how to stop. The connect button is Strava's official "Connect with Strava" artwork, and we describe the feature as "Compatible with Strava".

**Expected usage:** a few uploads per athlete per week (one per recorded workout), each followed by up to a few upload-status checks.

## Real-phone checklist (owner, Strava profile visibility set to "Only Me" while testing)
1. Record one of each: Watch Workout app run, iPhone Workout app walk, a Fitness+ workout, a workout from another Watch app, one from another iPhone app, let Strava write one activity into Apple Health, add one manual workout in the Health app. I read their sources (no values) to fix the source rules.
2. A workout from another app reaches Strava within about 15 minutes; distance, time, elevation, heart rate and calories match KROK.
3. A Watch run is sent.
4. With Strava's own Apple Health import also on: note what Strava does (duplicate or not), in both orders.
5. Lock the phone right after a workout; airplane mode; reopen later. It is sent once.
6. Disconnect, then check KROK is gone from Strava → Settings → My Apps.

## Legal wording (DRAFT, not in the published documents until the owner approves and the feature is released)
**Privacy policy, "Who receives it":**
> **Strava**, if you connect it: KROK automatically sends the new workouts you choose (type, start and end time, GPS route, heart rate, power, cadence, distance, elevation and calories) to your own Strava account. Strava, Inc. (USA) receives them as an independent controller under its own terms and privacy policy; who can see them on Strava follows your Strava privacy settings. KROK keeps only a record of which workouts it sent and when, and never reads your Strava data. Disconnect in the KROK app at any time; workouts already on Strava stay there and can be deleted in Strava.

**HealthKit sharing assessment:** sending to Strava is a health and fitness purpose chosen by the user (5.1.3), with explicit consent naming Strava, Inc., the data sent and the US transfer, and a disconnect control. Nothing is written to HealthKit.

**Consent screen (app):** what is sent; that Strava, Inc. in the US receives it as an independent controller; that sending is automatic for new workouts; that visibility follows the user's Strava default (with where to check it); how to stop; that workouts already on Strava stay there. Lawful basis: explicit consent, GDPR Art. 9(2)(a); transfer to the US on the user's instruction (Art. 49(1)(a) if Strava is not under the EU–US Data Privacy Framework for this data; to confirm).

**App Store privacy answers:** "Health & Fitness" and "Precise Location" are shared with a third party (Strava) when the user turns it on; not used for tracking.

**Privacy policy, "How long we keep it" (approved by the owner and published 12 Dec 2026):**
> While you're connected, KROK also keeps a scrambled, one-way form of your Strava account number, so it can tell when you remove KROK in Strava's own settings. It is deleted when you disconnect or delete your account.
