# KROK product analytics

KROK's analytics is a private, aggregate-only MCP connector for the operator. There is no analytics dashboard. Claude calls eight read-only tools over daily Firestore rollups in the existing Firebase project (six for product numbers, two for spending). (The app also still sends a few events to Google Analytics for Firebase; that is separate from these numbers.)

## Metric contract

The source of truth is `firebase/functions/src/analytics/contract.ts` (definitions) and `src/analytics/rollup.ts` (counting).

### Installs and people

- **Install**: one app install. Every install (a reinstall, a new phone) signs in anonymously and gets its own account until Sign in with Apple. The funnel is counted in installs, by the day of their first open.
- **Person**: an account linked to Sign in with Apple or that has used an AI assistant (`personSince` = the earliest of `appleLinkedAt`, `assistantConnectedAt`, `activatedAt`). Reinstalls and new phones restore the same Apple ID, so they stay one person.
- **Restored install**: an install whose Apple ID already owned a KROK account. The app sends `account_restored` from the throwaway account right before switching (`analytics.restoredAt`); it is reported as `restored_existing_account`, never as a person or a drop-off.
- **Internal accounts are excluded from every number**: the shared review accounts (`krok-reviewer-*`), the synthetic monitor (`synthetic-*`), development builds (channel `debug`) and accounts marked `analytics.internal` (the operator's own; see below). Their calls are shown only as `internal_calls_excluded`.
- `appleLinkedAt` is also set by the server whenever the app calls it with a verified Sign in with Apple token, so a lost `apple_linked` event does not lose the person.

| Funnel step (installs) | Exact meaning |
|---|---|
| First opened | The install first reported an open (the phone queues it if offline). |
| Health connect started | The person tapped Connect to Apple Health. |
| Health connected | Health authorization and KROK device registration completed. HealthKit does not reveal which individual types were allowed. |
| Apple linked | Sign in with Apple completed (app event or verified token). |
| First sync ready | The first Health batch became queryable by the assistant. |
| Assistant connected | A Claude or ChatGPT connection was first authorized or used. |
| Activated | The first successful non-setup KROK data-tool call—the observable proxy for a first AI question answered. |

People metrics: new people, deleted people, distinct people active (successful data-tool call) in the last 1, 7 and 28 days, distinct people whose phone synced in the last 7 days. Questions are estimated: one person's calls less than 3 minutes apart are one question. Each successful call records whether the tool said its data was complete (`complete_answer_rate`).

W1 retention is a successful data-tool call 7–13 days after activation. W4 is days 28–34. Cohorts that have not lived through the complete window are excluded from the denominator.

### Data integrity

- **Record check**: for every upload file the server processes it stores, next to the batch state, the data type and three counts: records the phone sent, records stored, records skipped as invalid (`users/{uid}/batches/{batchId}.counts`, 30-day TTL). Skipped records and rejected files never reached the AI and raise an alert.
- **Uploads check**: each `sync_finished` carries how many upload files the phone sent during that sync and how many are still waiting on the phone. Compared per day with the files the server processed.
- **Stored data** (snapshot on the latest day): bytes stored, records received (cumulative: a reinstall re-sends history, so this is not unique records), types, accounts fully synced / still catching up / not syncing for 7 days, real accounts holding data that are not people, and accounts past the one-year deletion date (must be 0; alert otherwise). Per-type figures are shown only for types held by at least 5 accounts.

### Small numbers

With fewer than 50 people every answer says rates are anecdotal. Breakdowns of people into groups smaller than 5 are withheld (`null`).

## Collected fields

The app endpoint accepts only: event name, app version, build channel (`appstore`, `testflight` — also App Review —, `debug`), sync outcome, coarse sync wall time, upload-file counts, a random event id and how long the event waited on the phone (relative milliseconds, at most 7 days). Unknown fields are rejected. The backend owns first-sync, assistant-connection, activation, MCP outcome, completeness and duration milestones.

`device_reported` is the one exception to that list: it also accepts `region` (the phone locale's two-letter country code) and `osMajor` (iOS major version), and nothing else. The server keeps only a region bucket (`eu_eea`, `uk`, `north_america`, `other`), never the country, and stores the latest values on `users/{uid}.analytics.device` (overwritten; no event row, no history). No device model, Watch flag or identifier is accepted.

Optional "About you" answers (`setProfile`): sport and goal, each from a fixed list (`PROFILE_SPORTS`, `PROFILE_GOALS` in `analytics/contract.ts`), plus the version of the notice the app showed and the consent time. Saving is the consent; `null` removes them. Stored on `users/{uid}.profile`, deleted with the account, never shown to assistants.

The phone keeps unsent events in a small queue (at most 200, dropped after 6 days or 20 refused attempts) and sends them in order on the next open or sync; the event id makes a resend count once.

Never collected by product analytics: Health values, workout counts or metadata, GPS, Health dates, source names, tool arguments, free text, connector URLs/tokens, email, Apple identifiers, or individual analytics profiles.

## Storage and deletion

- One-time milestones live on `users/{uid}.analytics` and are deleted with the account. App events and MCP access logs expire after 90 days.
- `analyticsDaySets/{date}` lists which account ids were active or syncing that day, only to count distinct people over 7 and 28 days. It expires after 90 days and an account's id is removed from it when the account is deleted. It is never exposed by the analytics tools.
- `analyticsRollups/{UTC-date}` contains counts and duration sums only—no UID or event rows.
- `analyticsReports/{YYYY-MM}` holds one fixed monthly report (see "Monthly report"). No UID; written once and never changed.
- When an account deletion begins, its identifier-free share of the last 40 days of numbers is added to `analyticsAdjustments/{date}` (counts only) before its data is removed, so recent history does not shift. Older days are final and already include it. Deletions by the restore flow keep the install but are not counted as deleted people.

## Schedule

The rollup job runs every hour at minute 7 (UTC). Hourly runs rewrite today and yesterday (usage is at most an hour old); the 03:07 run rewrites the last 40 days (retention matures, older installs progress through the funnel) and reports yesterday's checks. Checks that mean lost data, a broken promise or impossible numbers (`records_not_stored`, `batches_rejected`, `uploads_missing`, `past_deletion_date`, `counts_inconsistent`), and a failed run, log `analytics problem`, which raises the "Analytics numbers need attention" alert. Days written before this version (no `version: 2`) counted installs as users and included test traffic; answers that include them say so.

## Monthly report

`writeAnalyticsReport` runs daily at 05:13 UTC and writes last month's report if it does not exist yet (create-only: the first successful run wins, later runs never change it, so two versions of a month can never be compared). Population: people (Apple-linked or assistant-using accounts, internal and deleting excluded) with at least one successful data tool call in the month. Profile, region and iOS version are each person's latest values at writing time.

Tables are one-way only, no cross-tabs: About you answered / not, sport, goal, region bucket, iOS version bucket, and distinct people per tool for an allowlist (`REPORT_TOOLS`). Tools whose use alone could reveal a sensitive data group or location use (`get_nutrition_log`, `get_profile`, `get_hourly_series`, `get_workout_route`) are never reported.

Disclosure control (`protectTable` in `analytics/reports.ts`): counts 1–4 are hidden; if exactly one cell of a table would be hidden, the smallest cell of at least 5 is hidden too, so the total cannot reveal it; a table is withheld when its total is under 5, when no cell with people in it can be shown, or when everyone is in one cell (that would reveal each person's answer). Fewer than 5 people withholds the whole report. Residual risk: comparing different months can show change in a group when one known person leaves; months are disjoint and never rewritten, which limits this.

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
- `monthly_report`: the fixed report for one month (`YYYY-MM`), read as stored; no filters or ranges.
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
