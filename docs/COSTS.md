# Running costs (measured, not guessed)

## How spending is tracked
KROK is free, so the target is to stay under **100 USD a month** (Google Cloud plus the AI test APIs) and to keep the **variable cost per active person** low (target 0.10 USD a month). Settings: `firebase/functions/src/costs/config.ts`.

- **Google Cloud:** Cloud Billing's *Detailed usage cost* export goes to the BigQuery dataset `billing_export` (the owner turns it on once, docs/SETUP.md step B5). Only this project's rows are read; the billing account may pay for other projects.
- **AI test APIs:** the weekly evals add up the tokens Claude and OpenAI report and price them with `scripts/evals/prices.json` (list prices; update it when a price or the eval model changes). Each run writes `aiSpend/{date}-{run}-{provider}`. No admin API keys are used. People's own Claude/ChatGPT use costs KROK nothing.
- **Cost job:** `rollupCosts`, every 6 hours at :37 UTC.
  - It rewrites the current and previous month of `costRollups/{UTC-date}` on every run (Google revises rows for a few days, adds late credits, and fills in history for several days after the export is turned on).
  - Each day holds: totals, spend by service, function and the top 15 SKUs, AI spend, and who caused it (real people, internal testing, overhead). It also holds that day's activity from `analyticsRollups`: real and internal assistant calls and uploads, active people and stored bytes.
- **How cost is split:**
  - Functions that work for people (`ingest`, `compactFragmented`, `mcp`, `authorization`, the app's callables, `purgeUserTask`) and data at rest are *user-driven*. Scheduled jobs, the analytics connector, builds, scheduling, secrets, monitoring and the evals are *overhead*.
  - Firestore, Storage operations, logging, network and Hosting cannot be traced to a function in Google's data. They are split between functions in proportion to compute cost.
  - *Internal testing* is the part of user-driven cost caused by internal accounts (synthetic monitor, the operator's phone, reviewers), by their share of assistant calls and uploads.
  - These splits are estimates, and the answers say so.
- **Asking:** the KROK Analytics connector has `cost_overview` (month to date vs budget, forecast, breakdowns, cost per person, unit costs, a projection for 100 / 1,000 / 10,000 people) and `cost_trend` (daily spend, biggest changes vs the previous period, spikes). Days are UTC, so a month can differ slightly from Google's invoice (Pacific time). The export lags by up to a day.
- **Alerts:** the email "KROK spending needs attention" (log metric `hs_cost_problem`). Each of the following is sent once (`costAlerts/{month}`):
  - 50%, 80% and 100% of the budget used;
  - a month-end forecast over budget (after 5 billed days);
  - a day costing more than twice the median of the previous 14 days and at least 1 more;
  - a billing export that went quiet for 48 hours;
  - no AI spend recorded for 9 days.
  - The manual Google budget (docs/SETUP.md step B3) stays as an independent backstop.
- **Checks:** the `cost-check` task (via `bootstrap`) refreshes the numbers and prints whether the export is connected, the share of the budget used and any problems. It prints no amounts, because Actions logs are public. `cost-alert-test` also sends a test alert email.
- **GitHub Actions:** this repository is public, and GitHub does not charge for its standard runners (macOS included) on public repositories, so CI is not tracked. Check the account's billing page if the repository ever becomes private.

Measured with `firebase/functions/bench/bench.ts` on the real ingestion and query code (local machine, so network and Firestore latency are not included). Prices are Google Cloud list prices for europe-west1 as I understand them in Sept 2026. Treat totals as estimates and verify them against the billing console after launch.

## Workouts with raw data
500 workouts of 90 minutes each, 7.1 million raw points in total (heart rate every 5 s, GPS at 1 Hz, running power at 1 Hz, speed, distance, steps and energy), with sensor-like noise (`NOISE=1`) and values rounded the way the app now rounds them before upload (`ROUND=1`: GPS 1 m, other values 4 decimals). The benchmark sends plain JSON; the app sends the compact integer-difference format, which is smaller still.

| Metric | Before (exact doubles, Parquet V1) | Now (scaled integers, Parquet V2 + zstd) |
|---|---|---|
| Upload per workout (gzipped, benchmark format) | 351 KB | 82 KB |
| Stored per workout | **309 KB** | **36 KB** |
| 500 workouts stored | ~150 MB | 17.5 MB |
| Ingest per workout (compute) | 155 ms | 130 ms |
| Any tool answer (list, series, route, zones, splits, best efforts) | 40–70 ms | 46–120 ms |

Stored size by stream (KB per workout): route 20.8, running power 5.9, running speed 2.8, distance 2.0, heart rate 1.9, steps 1.0, energy 1.0, summaries 0.4. (The benchmark still includes the energy stream the app no longer sends.)

The scaled-integer storage is the large saving: before it, the server stored every compact upload back as 64-bit doubles, which made the stored data several times larger than what was uploaded.

Real measurements from the owner's phone (3,337 workouts, upload size per the in-app speed test): 554 MB with the old format, 44 MB with compact chunks, and the planned further rounding, dropping of course/vertical accuracy and of the summary-only streams (active/basal energy, physical effort, exercise time, audio exposure) is estimated to bring this to about 22–28 MB. Re-run the speed test on the phone to confirm.

Routes are sent at one point per 5 s (about 35% of the previous route size, estimated 7–8 MB less over 3,337 workouts; confirm with the speed test row K).

## Other data (measured with the synthetic user, `bench/small-types.ts`)
| Data | Stored |
|---|---|
| Hourly heart rate (avg/min/max) and steps, one year | ~43 KB (about 20–25 KB per year uploaded in the compact format); 13 years ≈ 0.3–0.6 MB |
| Daily rows, one year (3 metrics in the test; the real rows have up to 87 keys) | ~32 KB test; real rows a few hundred KB per year at most |
| Nutrition entries | ~0.1 KB each |

Firestore reads by function and collection are logged as `firestore reads` lines (counts only; `firebase/functions/src/readcount.ts`). Read them with the `read-counters` task (bootstrap workflow). They are a close lower bound: a request's last few seconds can go unlogged, and aggregation `count()` queries, query streams, live listeners and `recursiveDelete` (account purges) are not included.

Each monthly Parquet file costs about 2.7 KB of fixed overhead, which the 6-hourly compaction merges away.

## Ongoing cost for one active user (estimate)
| Item | Estimate |
|---|---|
| Storage (3,000 workouts ≈ 110 MB, plus a few MB of daily, hourly and event data) | ~$0.003 / month |
| Ingestion: a workout is ~8 object writes and ~10 Firestore operations, once | < $0.001 per workout |
| Daily-context uploads (a small batch on each sync) | ~$0.02 / month |
| AI queries (a few dozen a month, each 40–120 ms compute) | < $0.01 |
| Product analytics (hourly scan of today, one daily scan of the last 40 days plus the stored-data snapshot, ~80 writes) | Fractions of a cent per user; the October 2026 bill showed the earlier hourly 90-day scan costing $14.25 (25.3 M reads) |
| **Total** | **well under $0.10 per user per month** |

The previous design sent ~7,000 small uploads a month per Apple Watch user (about $0.15/user). This design sends one upload per workout plus small context uploads: daily rows when they change (at most every 15 minutes), hourly series about once an hour, and a combined "checked, nothing new" status at most hourly. That is roughly 20–60 uploads a day for an active Watch user. It is still cheaper per user even though each workout carries far more data; the spending tracker's cost per 1,000 uploads measures it.

Fixed costs: ~$0–20/month (no always-on instance unless cold starts prove a problem), plus weekly evals (Claude Sonnet 5.5 since 16 Dec 2026, about 60% cheaper than Opus 5; there is no separate Opus run; set `CLAUDE_EVAL_MODEL` to change; ~$1–2/month).

## Cost levers
1. Done: the daily context is sent only when its content changed and at most every 15 minutes; hourly series about once an hour.
2. Keep raw route/series data only for the last N years (a retention setting), if storage ever matters.
3. Analytics recomputes a 40-day window once a day and only today hourly (yesterday too at 00:07) (it was hourly over 90 days until Nov 2026; the hourly 2-day scan reads about 1/45 of that). If daily reads ever become material, replace the scan with incremental counters; the MCP contract and rollup documents do not need to change.

## What drove the October 2026 bill ($18.33 for one user)
- 25.3 M Firestore reads ($14.25): the hourly analytics rescan of a 90-day log. Now a daily 40-day scan.
- A Google uptime check asked the connector a real question every 5 minutes from about 6 regions (107,070 checks in the month, two checks), which created most of the database writes, storage operations and server time with no user present. It now runs hourly from GitHub (`connector-check`); only the cheap `/health` ping stays as a Google uptime check.
- Background cleanup jobs: deletion sweep every hour (was 15 min), retired-type purge daily (was hourly). Scheduler cost is per job, not per run, so these save little; they mainly cut idle reads.
Per-user cost can only be judged on real users: the fixed part (scheduler jobs, a little server time) is divided among them.
