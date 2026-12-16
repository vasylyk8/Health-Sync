# KROK product analytics

KROK's analytics is a private, aggregate-only MCP connector for the operator. There is no analytics dashboard. Claude calls eight read-only tools over daily Firestore rollups in the existing Firebase project (six for product numbers, two for spending). (The app also still sends a few events to Google Analytics for Firebase; that is separate from these numbers.)

## Metric contract

The source of truth is `firebase/functions/src/analytics/contract.ts` (definitions) and `src/analytics/rollup.ts` (counting).

### Installs and people

- **Install**: one app install. Every install (a reinstall, a new phone) signs in anonymously and gets its own account until Sign in with Apple. The funnel is counted in installs, by the day of their first open.
- **Person**: an account linked to Sign in with Apple or that has used an AI assistant (`personSince` = the earliest of `appleLinkedAt`, `assistantConnectedAt`, `activatedAt`). Reinstalls and new phones restore the same Apple ID, so they stay one person.
- **Restored install**: an install whose Apple ID already owned a KROK account. The app sends `account_restored` from the throwaway account right before switching (`analytics.restoredAt`); it is reported as `restored_existing_account`, never as a person or a drop-off. After switching, the restored account sends `restore_completed` naming the throwaway install: if the restored account is internal, the install becomes internal too (the operator's own reinstalls are left out). A throwaway account that the onboarding restore deletes has its share held in `analyticsPendingRestores/{installId}` (7-day TTL) until that report arrives: dropped for an internal account, added otherwise, and added after a day if no report comes (older app versions). The two ids are never stored together.
- **Internal accounts are excluded from every number**: the shared review accounts (`krok-reviewer-*`), the synthetic monitor (`synthetic-*`), development builds (channel `debug`) and accounts marked `analytics.internal` (the operator's own; see below). Their calls are shown only as `internal_calls_excluded`.
- `appleLinkedAt` is also set by the server whenever the app calls it with a verified Sign in with Apple token, so a lost `apple_linked` event does not lose the person.

| Funnel step (installs) | Exact meaning |
|---|---|
| First opened | The install first reported an open (the phone queues it if offline). |
| Health connect started | The person tapped Connect to Apple Health. |
| Health connected | Health authorization and KROK device registration completed. HealthKit does not reveal which individual types were allowed. |
| Apple linked | Sign in with Apple completed (app event or verified token). |
| Apple page passed | Apple linked **plus** restored installs (computed when queried; not per app version). A restored install signed in with Apple on page 2 and switched to the account its Apple ID already owned, so its own account is never linked. Use this step, not Apple linked, for the drop-off at the Sign in with Apple page. App versions that do not send `account_restored` (version "1.0", channel unknown) still show their restores as drop-offs. |
| First sync ready | The first Health batch became queryable by the assistant. |
| Assistant connected | A Claude or ChatGPT connection was first authorized or used. |
| Activated | The first successful non-setup KROK data-tool call—the observable proxy for a first AI question answered. |

People metrics: new people, deleted people, distinct people active (successful data-tool call) in the last 1, 7 and 28 days, distinct people whose phone synced in the last 7 days. Questions are estimated: one person's calls less than 3 minutes apart are one question. Each successful call records whether the tool said its data was complete (`complete_answer_rate`).

W1 retention is a successful data-tool call 7–13 days after activation. W4 is days 28–34. Cohorts that have not lived through the complete window are excluded from the denominator.

### Data integrity

- **Record check**: for every upload file the server processes it stores, next to the batch state, the data type and three counts: records the phone sent, records stored, records skipped as invalid (`users/{uid}/batches/{batchId}.counts`, 30-day TTL). Skipped records and rejected files never reached the AI and raise an alert.
- **Uploads check**: each `sync_finished` carries how many upload files the phone sent during that sync and how many are still waiting on the phone. Compared per day with the files the server processed.
- **Stored data** (snapshot on the latest day): bytes stored, records received (cumulative: a reinstall re-sends history, so this is not unique records), types, accounts synced (core data checked in the last 24 hours) / behind (checked longer ago) / not syncing for 7 days (also counted separately), real accounts holding data that are not people, and accounts past the one-year deletion date (must be 0; alert otherwise). Per-type figures are shown only for types held by at least 5 accounts.

### Small numbers

With fewer than 50 people every answer says rates are anecdotal. Breakdowns of people into groups smaller than 5 are withheld (`null`).

## Collected fields

The app endpoint accepts only: event name, app version, build channel (`appstore`, `testflight` — also App Review —, `debug`), sync outcome, coarse sync wall time, upload-file counts, a random event id and how long the event waited on the phone (relative milliseconds, at most 7 days). Unknown fields are rejected. The backend owns first-sync, assistant-connection, activation, MCP outcome, completeness and duration milestones.

`device_reported` is the one exception to that list: it also accepts `region` (the phone locale's two-letter country code) and `osMajor` (iOS major version), and nothing else. The server keeps only a region bucket (`eu_eea`, `uk`, `north_america`, `other`), never the country, and stores the latest values on `users/{uid}.analytics.device` (overwritten; no event row, no history). No device model, Watch flag or identifier is accepted.

`top_user_card_dismissed` is written by the server only (the app may not send it) and carries the event name and time only.

Screen and prompt events each carry exactly one enum property and nothing else (lists in `analytics/contract.ts`): `screen_viewed` (`screen`), `insights_answered` (`answer`), `notifications_answered` (`answer`), `notification_opened` (`type`: sync, workout, news) and `exit_reason` (`reason`, a fixed list, asked after a disconnect or deletion has gone through; never free text). They are stored as event rows and expire after 90 days.

Buttons and switches: `action_tapped` carries one `action` from a fixed list (`ACTIONS` in `analytics/contract.ts`): Home (message us, settings, help, privacy, sign in, log out and delete-all menu items, the race medal, the Final Surge and Intervals.icu chips), connecting an assistant (the assistant's button, Allow / Don't allow, opening the assistant's listing, copying or sending the computer link, disconnecting; each with the assistant in the name, e.g. `setup_allow_claude`), Settings switches (insights, notifications, crash reports on/off, Open iPhone Settings) and connecting or disconnecting Final Surge and Intervals.icu. The setup sheet also reports its pages with `screen_viewed` (`setup_consent`, `setup_steps`, `setup_connected`). `app_backgrounded` carries `length`, how long the app was open (`under_10s`, `10s_1m`, `1m_5m`, `5m_plus`). `sync_finished` may carry `trigger`: what started the sync (`open`, `pull`, `background`, `category` = a Health type switched on, `other`). Only names from these lists are accepted: never anything typed and no Health value. A server test (`test/unit/app-actions.test.ts`) checks every name in the app's code against the lists, so a typo is caught without a Mac build. Menu items and confirmations are counted at the tap; an account that is then deleted takes its events with it.

MCP access logs also record a coarse question `topic` (`analytics/topics.ts`: workouts, sleep, heart, body, race and so on), worked out from the tool name and a few allowlisted argument values. The arguments themselves are never stored. A failed call also records `error`, a fixed reason code (`not_found`, `bad_request`, `no_data`, `too_large`, `unavailable`, `category_disabled`, `missing_scope`, `internal`), never the message.

The phone keeps unsent events in a small queue (at most 200, dropped after 6 days or 20 refused attempts) and sends them in order on the next open or sync; the event id makes a resend count once.

Never collected by product analytics: Health values, workout counts or metadata, GPS, Health dates, source names, tool arguments, free text, connector URLs/tokens, email or Apple identifiers. The one exception is the opt-in insights profile below, built only for people who said yes.

## Help us build a better KROK (opt-in insights)

When it is asked: right after Sign in with Apple during onboarding (before the notifications card), then after each "Not now" on the first app open from day 7, 14 and 30 after sign-up, at least a week apart (`INSIGHTS_ASK_DAYS`); also each time the app comes back to the foreground, not only on a fresh start. People who said yes to an older notice are shown the current one once. Switched on for everyone on 8 December 2026 (`INSIGHTS_ENABLED=true` in `scripts/tasks/deploy.sh`), after the lawyer's approval of `docs/legal/INSIGHTS_CHANGES.md` and the App Store release with the screen. To switch it off again, set it to false and deploy. While it is off the app is never asked to show the screen, a yes is refused and the profile job and owner tools do nothing; turning it off is always accepted.

- Consent: `setInsightsConsent` (`yes` with the notice version shown, `not_now`, `off`). Stored on `users/{uid}.insights` with a random 10-character `label`; every answer is logged in `users/{uid}/consents` (kept until account deletion). "Not now" is asked again once after 30 days; after a second "not now" or after turning it off, never again. `getStatus` returns `insights: { on, offered, askAgain }`.
- Profile: built for one person right after they say yes (`buildInsightsProfileTask`, queued by `setInsightsConsent`, and again an hour later while a new sign-up's history uploads), and rebuilt for everyone by the daily `buildInsightsProfiles` job (06:30 America/Toronto, follows daylight saving, ahead of the 07:00 Toronto report). Queueing never fails the answer; a failed build is retried twice, then left to the daily job. Both write `users/{uid}/insights/profile` for consenting, non-internal, non-deleting people: age, sex, height; latest weight and body fat and weekly weight for 52 weeks; sessions, km and hours per sport per week (12 weeks) and 52-week totals (the same session from two sources counted once, the Watch wins); running pace and heart rate per week; sleep, resting HR, HRV, VO2 max and steps; source apps and device types from workouts (Apple's own sources named by device type, never the device's name); usage (sign-up, last active, assistants, questions per week, topics, app opens, app version, region bucket, iOS version). Missing values are null, never zero. Never included: cycle data, routes or streams, nutrition. Consent is re-checked in a transaction before each write.
- Turning it off deletes the profile in the same transaction; deleting the account deletes the profile and consent log with the user.

## Messages and top users

- **Top user** (🔥 in the daily report): used KROK (a successful AI data call) on at least 3 different days in the last 14, in the person's own time zone (`TOP_USER_MIN_DAYS`, `TOP_USER_WINDOW_DAYS` in `src/feedback/feedback.ts`). Chosen on 10 Dec 2026 to cover about a quarter of people (6 of 27 then). Days, not question counts: one long chat cannot make someone a top user.
- **Message us** (speech-bubble button left of ••• on Home) and the **top-user card** ("What should we build next?", shown once to top users whose account is at least 7 days old; "Not now" waits 14 days, never after the second) call `sendFeedback`, which returns the message id. Both are glass cards. **Message us** is one step with two required fields (message and email; Send stays off until both are filled) and sends the email with the message (`replyEmail`). The top-user card stays two steps: after sending, it asks for an optional reply email, saved with `addFeedbackEmail` on that message only. Stored in `users/{uid}/feedback/{id}` (deleted with the account): text (max 2,000 characters), date, kind, app version, whether the sender was a top user, a random `ref`, and the reply email only if the person added it after sending. The text and email never go to logs, analytics or the daily report (counts only).
- The owner reads messages with the `feedback` analytics tool (no account IDs; each call is recorded in `analyticsAccess`).
- `getStatus` returns `topUserAsk`; screens `message_us` and `top_user` are counted with `screen_viewed`.
- **Is the card seen?** Three counts, distinct people, never linked to anyone: *shown* = `screen_viewed` with screen `top_user` (sent by the app each launch the card opens; a person who closes the app without answering sees it again next launch); *sent a message* = a `top_user` message stored in `users/{uid}/feedback`; *dismissed* = "Not now", recorded by the server as the `top_user_card_dismissed` event (name and time only, no app version: the app sends nothing with "Not now"; 90-day expiry like other events) and, for days before that event existed, the account's last "Not now" time (`topUserAsk.laterAt`). Sent and dismissed are recorded by the server, so they need no app update. `usage_patterns` reports them as `topUserCard` (1 to 4 people show as "fewer than 5"); the daily report adds `topCardShown`, `topCardMessages` (messages from the card) and `topCardDismissed` (people) to each DAY line. Internal accounts are excluded from all three. `history_limited` is the iOS 27 "Past 30 Days" explanation (opened by itself once, or from its line on Home).

## Why syncs fail

`sync_finished` with outcome `error` carries `errorKind` from a fixed list (`health_locked`, `health_denied`, `network`, `auth`, `server`, `upload`, `other`; never the error text). `reliability` reports `sync_failure_reasons` (`offline`, those kinds, or `not_reported` from app versions before this field). `health_locked` means iOS ran the sync while the phone was locked, when Apple Health cannot be read.

The install funnel counts the two Health steps as reached when an install's first batch synced: app versions before 1.1 did not report them, which made the drop before Apple Health look much larger than it was.

## Storage and deletion

- Every app open is stored as an `app_opened` event (time and app version only, expires after 90 days); the latest open is also kept as `users/{uid}.analytics.lastOpenedAt`, which the daily report reads. If the phone is offline, queued opens collapse into one.
- One-time milestones live on `users/{uid}.analytics` and are deleted with the account. App events and MCP access logs expire after 90 days.
- `analyticsDaySets/{date}` lists which account ids were active or syncing that day, only to count distinct people over 7 and 28 days. It expires after 90 days and an account's id is removed from it when the account is deleted. It is never exposed by the analytics tools.
- `analyticsRollups/{UTC-date}` contains counts and duration sums only—no UID or event rows.
- `analyticsAccess` records each `user_list` and `user_detail` call (tool, labels, time; no health data) and expires after one year.
- When an account deletion begins, its identifier-free share of the last 40 days of numbers is added to `analyticsAdjustments/{date}` (counts only) before its data is removed, so recent history does not shift. Older days are final and already include it. Deletions by the restore flow keep the install but are not counted as deleted people.

## Notifications

`setPushSettings` stores the phone's FCM token and three switches on `users/{uid}.push` (sync alerts, workout reminders, feature news; news needs its own unticked box and records `newsOptInAt`). The daily `syncStoppedAlerts` job (17:13 UTC) sends "KROK stopped syncing" to people with an assistant connected whose phone has not synced for 3 days, at most once a week. Feature news is sent with the `push-news` workflow (dry run by default) only to people with news switched on. Workout reminders are local notifications on the phone. Server sending is off until the APNs key is in Firebase and `PUSH_ENABLED` is on. Messages never contain Health values, sports or numbers.

## Schedule

The rollup job runs every hour at minute 7 (UTC). Hourly runs rewrite today (usage is at most an hour old; the 00:07 run also finishes yesterday); the 03:07 run rewrites the last 40 days (retention matures, older installs progress through the funnel) and reports yesterday's checks. Checks that mean lost data, a broken promise or impossible numbers (`records_not_stored`, `batches_rejected`, `uploads_missing`, `past_deletion_date`, `counts_inconsistent`), and a failed run, log `analytics problem`, which raises the "Analytics numbers need attention" alert. Days written before this version (no `version: 2`) counted installs as users and included test traffic; answers that include them say so.

## Weekly cross-check

`.github/workflows/usage-crosscheck.yml` (Mondays, also on demand; task `usage-crosscheck`) compares KROK's numbers with Firebase Authentication (Apple-linked accounts vs people), TestFlight tester states (counts only) and the App Store daily sales reports (first-time downloads 1/1F/1T plus re-downloads 3/3F/3T vs KROK App Store installs). It fails, and GitHub emails the owner, when the analytics job is stale, a data-integrity alert fired that week, or KROK's App Store installs disagree with Apple's downloads beyond timing. The App Store vendor number is set in the workflow (a repository secret `ASC_VENDOR_NUMBER` overrides it).

## Marking the operator's own accounts

Run the `analytics-internal` task (via `bootstrap`). It lists people by label (first 8 hex characters of sha256(uid)) with dates, providers and channel only, and marks the labels in `scripts/tasks/analytics-internal.conf` as internal (`UNMARK_LABELS` reverses it).

## Claude tools

- `usage_overview`: people (new, deleted, active 7/28 days, syncing), installs by channel, estimated questions, tool calls with success and complete-data rates, provider mix, internal calls excluded.
- `activation_funnel`: install-cohort conversion, restored installs, installs by channel, optionally by app version.
- `retention`: mature W1/W4 cohorts.
- `reliability`: sync and MCP outcomes and duration.
- `data_integrity`: record check by data type, uploads check, stored-data snapshot and the problems found per day.
- `usage_patterns`: for everyone, no individual rows: estimated questions (grouped like `usage_overview`: calls under 3 minutes apart are one question) by topic, how often people ask, screens viewed, prompt answers, notification taps, exit reasons the top-user card (people shown it, who sent a message from it, who tapped "Not now"), `actions` (each button or switch: times used and distinct people), `sessionLengths`, `syncTriggers`, `toolCalls` (AI tool calls by tool) and `failedCallsByReason` (up to 90 days, read live). People counts of 1 to 4 show as "fewer than 5". A question that touched several topics counts once under each.
- `android_demand`: the Android demand test (up to 400 days, read live). See "Android demand test" below.
- `strava_overview`: Strava push pilot, KROK's own events only (up to 90 days, read live): funnel from the Strava screen to the first workout handed over, handovers per person and week, push decisions, settings, new-type prompt answers, retries before handover, disconnects. Strava's upload outcomes are not counted (Strava API Policy §5.4). Groups under 5 people withheld. See docs/STRAVA.md.
- Only while `INSIGHTS_ENABLED` is on, and only for people who said yes: `audience_overview` (consent rate and aggregates), `user_list` (one row per person by label, with filters) and `user_detail` (one person's full profile by label). No account IDs are ever returned. Before switching insights on, rotate the link.
- Only while `INSIGHTS_ENABLED` is on: `workout_areas`, the rough areas where opted-in people work out over the last 12 months (first and last 500 m of every route removed): squares of about 1 km only where at least 3 different people worked out, and squares of about 5 km for everyone. Each person's own 5 km squares are in their profile (`workoutAreasKm5`, via `user_detail`). Built daily after the profiles (`src/insights/areas.ts`), only from people who said yes to notice 2026-12-09 or later.
- `metric_definition`: exact meaning and denominator (product and cost metrics).
- `cost_overview`: what KROK spent (Google Cloud plus the AI test APIs): month to date against the 100 USD budget with a month-end forecast, breakdowns by service, function and SKU, who caused it (real people, internal testing, overhead), cost per active person (all-in and variable), unit costs and a projection for 100 / 1,000 / 10,000 people. See docs/COSTS.md "How spending is tracked".
- `cost_trend`: daily spend, change from the previous period, biggest increases and decreases, and spikes.

All date ranges are UTC and limited to 90 days (400 days for the two cost tools). Answers include freshness and data notes.

## Private operator link

Deployment creates a 256-bit token in Secret Manager (`krok-analytics-mcp-token`) and stores only its SHA-256 hash in Firestore. Request paths containing the token are excluded from Cloud Logging. Customer KROK links cannot call analytics tools.

In a trusted terminal, retrieve the Claude connector URL with:

```bash
scripts/tasks/analytics-link.sh
```

Treat it like a password. Rotate and immediately revoke the previous link with `scripts/tasks/analytics-token-rotate.sh`. Both tasks use the existing GitHub/GCP deployment identity; no analytics-vendor account or API key exists.

## Useful questions

- “Show the activation funnel for the last 14 complete days and identify the largest drop.”
- “What are W1 and W4 retention for September activation cohorts? Exclude immature cohorts.”
- “Compare Claude and ChatGPT usage over the last four weeks.”
- “Did sync or MCP reliability worsen in the last seven days?”
- “Define activation and explain what KROK cannot observe about the AI's final answer.”
- “Did every record the phones sent last week reach the AI? What does the server hold?”

## Verification and rollback

`scripts/tasks/deploy.sh` provisions the token, bootstraps rollups, and calls the live connector during smoke testing. Unit tests cover the strict event boundary, cohort math and MCP separation. Emulator tests cover transactions, deletion and server-only rules.

To stop access immediately, run the rotation task and do not install the replacement link. Removing the Hosting rewrite/function disables the connector without affecting customer health connectors or synced data.

## Android demand test

Measures whether new visitors want Android before anyone builds it (`src/demand/demand.ts`, `web/waitlist.ts`).

- **Connect page.** Existing users see "Sign in with Apple" first. New visitors on a computer are asked "Which phone will you use with KROK?"; on an iPhone they go straight to the App Store button, on an Android phone straight to the sign-up. The iPhone path has a QR code (`hosting/qr-ios.svg`, which opens `/go/ios?src=connect_qr`) and an "I've set up the app – Sign in with Apple" button. Connection requests stay open 30 minutes (was 10) so new users can finish without going back to the assistant.
- **What is recorded.** One `demandAttempts` document per connection attempt, keyed by a hash of the OAuth request ID: assistant (from our own request record), device class (iphone / android / computer from the user agent; nothing else kept), chosen phone, optional workout source, whether an email was left and whether the connection finished. Deleted after 400 days. `demandDaily/{date}` holds daily totals of App Store redirects per button (`/go/ios?src=...`), sign-ups per page and workout sources from the Android page.
- **Android list.** `androidWaitlist/{hash of email}`: email, page, assistant, consent wording version, date; deleted 12 months after sign-up (Firestore TTL). Never linked to an account or attempt; the workout-source answer is not stored with it. Single opt-in (no confirmation email yet): before anything is sent, set up confirmation and email only confirmed addresses. To delete one person on request, delete their document.
- **No cookies, browser storage or IPs.** Rate limits are global (Firestore `rateLimits`), plus a hidden spam field and a minimum fill time.
- **Reading it.** `android_demand` reports attempts by assistant and device, outcomes (existing user connected, chose iPhone, chose iPhone then connected, chose Android, left an email, no action), the Android share of phone choices among new visitors, list size, workout sources, App Store redirects and the decision rule. The ChatGPT listing says "Apple Health", so the Android share is a floor. Anonymous pages cannot exclude internal visits.
- **Website visits (homepage, `/setup`, `/android`).** `web/site.ts` sends one anonymous beacon per page load to `/oauth/demand/page`; the server adds it to `demandDaily/{date}.pages.<page>_<device>` (device from the user agent, nothing else kept). `copies.claude_url` counted taps on the old Claude URL "Copy" button; it stopped in December 2026 when /setup moved Claude to its directory listing. `android_demand` reports these under `website`, with App Store taps per homepage visit (buttons `home`, `home_qr`, `home_bottom`). Page loads, not people.
- **App Store campaigns.** `/go/ios` redirects with `pt=127201509` (provider token from App Store Connect) and `ct=<button>` (`connect_qr`, `connect_link`, `connect_mobile`, `home`, `home_qr`, `home_bottom`, `header`, `setup`, `other`), so App Store Connect → Analytics → Campaigns shows installs per button.
