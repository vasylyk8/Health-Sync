# Final Surge training plan

Lets a KROK user connect Final Surge so their AI assistant can see the workouts a coach planned and compare them with what Apple Health recorded.

## Status
- **Step 1: connect, sync, store.** Live. `FINAL_SURGE_ENABLED` is on for everyone since 9 Dec 2026 (owner's decision; default in `scripts/tasks/deploy.sh`). Only app 1.2.1+ has the screen. The review account (`krok-reviewer-directory`) is always offered it and holds a sample plan (`scripts/synthetic/reviewer-plan.mjs`, week of 1 Jan 2024, marked `sample`: no login, never synced), written by `prepare-reviewer.mjs` and checked by `verify-reviewer-dataset.mjs`, so App Review and the AI directories can see the feature (guideline 2.3.1). The sample can't be disconnected or replaced from the app: on the review account with a sample, Disconnect and a new login are accepted but change nothing (`finalsurge sample kept`). The synthetic monitor is never offered it.
- **Step 2: AI tools** `get_planned_workouts` and `compare_plan_to_actual` (`src/query/plans.ts`, reader in `src/finalsurge/plan.ts`).
  - Listed for every account (ChatGPT freezes one tool list per published app version for all users, so per-account tool lists never reach ChatGPT). Accounts the feature is not offered to get "not available in KROK for this account yet"; not connected get a message saying what to do in the app.
  - ChatGPT shows them only after KROK's ChatGPT app is re-scanned and a new version is approved by OpenAI (owner's decision). Claude reads the tool list fresh.
  - `plan_first_seen_after_the_day` ignores the history imported at connection; only plans that appear in a later sync after their day are flagged.
  - Permission: the existing `health:workouts:read` (like `get_race_goal` reusing `health:daily:read`, so existing Claude/ChatGPT connections work without reconnecting), Connecting Final Surge in the app is the choice to share the plan with the assistants (the separate "Let AI assistants see my plan" switch was removed on 9 Dec 2026). A separate OAuth scope was planned, but Claude asks only for the default scopes, so a non-default scope would have hidden the plan from Claude users.
  - Only coach plans are returned: Final Surge's list also holds activities a watch uploaded, which are left out (Apple Health is the record of what was done).
  - Matching is by calendar day and sport; several candidates are `unresolved`, never guessed. Comparison is whole-workout; step-level checks point the assistant to `workout_splits` / `workout_hr_zones`.

## Real data shape (owner's account, field names and formats only)
- List row: `key`, `workout_date` (`YYYY-MM-DDT00:00:00`), `workout_time`, `name`, `description` (coach text), `workout_status_text` (`Planned`/`Completed`), `coach_assigned`, `is_race`, `MapURL` (a signed link that changes on every request: dropped before hashing and storage), `Activities[]` with `activity_type_name` (Run, Walk, Swim, Bike, Rest Day, Cross Training, Strength Training), `activity_sub_type_name`, `planned_amount` + `planned_amount_type` (km), `planned_duration` (seconds), and the recorded values and `Laps[]` of completed activities.
- Steps (`WorkoutBuilderGet`): `{ success, data: null }` when a workout has none; otherwise `target_options[].steps[]` with `type` step/repeat, `intensity` WARMUP/ACTIVE/REST/COOLDOWN, `durationType` TIME/DISTANCE/OPEN, `duration` `m:ss`/`h:mm:ss`, `durationDist` + `distUnit` (m/km/mi), `repeats`, `comments`, `target[]` (`targetType` open/hr/pace, `targetLow`/`targetHigh` as text, `targetOption` min/km), and `data[]` for the steps inside a repeat.

## How it works
- Final Surge has **no public API**. KROK uses the JSON API of Final Surge's own web app (`https://beta.finalsurge.com/api`): `POST /login`, `GET /WorkoutList`, `GET /WorkoutBuilderGet`. These are undocumented and may change; the client (`firebase/functions/src/finalsurge/client.ts`) treats anything unexpected as `changed`.
- **Risk accepted by the owner:** Final Surge's terms require written consent for automated access; Apple (guideline 5.2.2) may ask for proof of permission. The owner chose to build now and ask Final Surge for partner access in parallel. Turning `FINAL_SURGE_ENABLED` off hides the feature; connections keep syncing until users disconnect (or delete them with a one-off task if Final Surge objects).
- **Connect** (`connectFinalSurge` callable, runtime identity): checks the login with Final Surge, encrypts login and session with Cloud KMS (`krok/finalsurge-login`, europe-west1, bound to the uid), stores them, queues the first import. Max 10 attempts per hour per account.
- **Sync** (`finalSurgeSyncTask`, runs as `krok-finalsurge-sync`, the only identity allowed to decrypt): first import 365 days back and 42 ahead; then every 3 hours (`finalSurgeSchedule`) 7 days back and 28 ahead. Step detail is fetched only for new or edited workouts; at most 120 detail calls per run, nearest days first, a long first import continues 2 minutes later. Honours `Retry-After`; backoff 1 h → 24 h after failures; a rejected password sets status `reconnect` and stops until the user signs in again.
- **Safety:** every write checks account generation, deletion and the connection version; removals only after a complete listing; all data under `users/{uid}` (deleted with the account). Details in `docs/DATA_CONTRACT.md`.
- **App:** a "Connect Final Surge" pill on Home (only when offered) opens the Training plan sheet: email, password, status, disconnect (connecting lets the assistants read the plan).

## Operating it
- See the data shapes (no values) for the test accounts: run the `bootstrap` workflow with task `finalsurge-shapes`.
- Alert "Final Surge sync needs attention" fires on more than 2 `finalsurge problem` log lines in 10 minutes (`changed` = Final Surge changed its API, `crypto` = key or identity broken, `enqueue_failed`).
- Turn off for everyone: set `FINAL_SURGE_ENABLED=false` in the deploy environment and redeploy. Existing connections keep syncing until users disconnect.

## Partner request (owner sends from support@2ndopinions.ai)
Why this ask: Final Surge already runs an official sign-in for at least one partner app. HealthFit (iPhone, solo developer) opens `log.finalsurge.com` in a sheet titled "Login to authorize Final Surge access with HealthFit App", so HealthFit never holds the password. HealthFit also sends Final Surge completed workouts (FIT files, since Nov 2017) and optional daily wellness values (HRV, resting heart rate, SpO2, glucose summary). Seen on the owner's iPhone, HealthFit 12.17.5, 13 Dec 2026. KROK asks for the same kind of access, so it can drop the stored password.

Subject: Partner access for KROK, the same authorization HealthFit uses

> Hi Final Surge team,
>
> I'm building KROK, an iPhone app that keeps an athlete's Apple Watch workouts in sync and lets them ask Claude or ChatGPT about their training. Many of our athletes follow a coach's plan on Final Surge.
>
> I noticed HealthFit connects through your "Login to authorize Final Surge access" page. Could KROK get the same partner access? We'd like athletes to authorize KROK on your page (no password ever reaching us), with:
>
> 1. Read: their scheduled workouts (date, structured steps and targets, coach notes the athlete can see) and changes to them, so the athlete can compare the plan with what they actually ran.
> 2. Write: their completed Apple Watch workouts as FIT files, so the coach sees them next to the plan.
> 3. Optional, if useful to coaches: daily wellness values from Apple Health (resting heart rate, HRV), only when the athlete turns it on.
>
> Access would be revocable by the athlete at any time on either side. Could you share the documentation, rate limits, any test account, and your terms, including for showing plan data to the athlete through an AI assistant when they explicitly opt in? We're happy to start with a handful of consenting athletes.
>
> Thanks,
> KROK
> support@2ndopinions.ai

## Tool wording is service-neutral
The plan tools (`get_planned_workouts`, `compare_plan_to_actual`, `compare_workout_intervals`) describe "the training-plan services the user connected" without naming any service, and every returned plan says which service it came from. Another plan service can be added behind the same tools with no change to their names, descriptions or inputs, so once ChatGPT has approved this wording, a new service needs no new review. The same applies to `assess_race_readiness`: its wording is distance-neutral and the server decides which distances it supports (currently marathons; others return `unsupported_distance`).

## Interval-by-interval comparison and plan details (Dec 2026)
- `compare_workout_intervals(workout_id, plan_id?)`: when a coach's workout is run as a structured workout on the Apple Watch, the watch records one interval per step (`acts`). The plan's steps, repeats expanded, are paired with those intervals in order (status `aligned`, or `counts_differ` with a note when a step was skipped or the run ended early). Per interval: planned distance/time and heart-rate or pace target against actual distance, moving time, pace, average/max heart rate and time below/in/above the heart-rate target. A run without intervals returns `no_interval_markers`; nothing is split by guesswork.
- Heart-rate ranges Final Surge stores high-to-low (seen: 152-148) are returned in order with `order_fixed: true`.
- `notes_hr_target`: one unambiguous heart-rate range in the coach's description ("пульс 136-144", "HR 140-150") is read out; compare_plan_to_actual checks the average heart rate against it when the plan has no structured target. Two ranges or anything unclear stay text only.
- Plan tools return `coverage` (type `TrainingPlan`): the days the sync has read (12 months back from connecting, ahead to the later of connect + 6 weeks and last sync + 4 weeks) and when it last checked, so an empty day inside it means nothing assigned yet.
- Review account: the 1 Jan 2024 sample plan is structured (1 km warm-up, 3 km steady, 1 km cool-down) and the synthetic run that day carries matching intervals (scripts/synthetic/data.mjs), so reviewers can try the interval comparison.
