# Planned workouts to the Apple Watch: plan

Scope: [`../apple-watch-workouts.md`](../apple-watch-workouts.md). Built in PR #264 behind `WATCH_WORKOUTS_ENABLED=false` (no testers by default). Overnight build without the owner (16 Dec 2026): the owner's standing instructions for the night were to skip mockups and sign-offs, draft legal wording in the PR, pick the simplest safe option for small choices and note it here.

## What users get
The user asks their AI "Put tomorrow's workout on my Apple Watch". KROK puts the coach's structured workout (from Final Surge or Intervals.icu) into the Watch's Workout app for that day, with its warm-up, repeats, recoveries, cool-down and heart-rate, pace, power or cadence ranges as alerts. "Take it off my Watch" removes it. There is no send button in the app (approved design, 14 Dec 2026).

## Technical approach
- **Baseline:** HealthFit-style push of a structured workout to the Watch, but started by the AI (approved). Apple's own way: WorkoutKit `CustomWorkout` scheduled with `WorkoutScheduler` (iOS 17 / watchOS 10). No partner, no OAuth, no provider terms.
- **Server builds, phone schedules.** `firebase/functions/src/watch/map.ts` turns the stored plan (the same normalised plan `get_planned_workouts` returns) into a small JSON workout; every decision about what fits on the Watch is made there, in TypeScript, with tests. The phone (`ios/HealthSync/Sync/WatchSchedule.swift`) only decodes that JSON into WorkoutKit types. `shared/watch-spec-fixtures.json` is written and checked by the server tests and read by the iPhone tests, so both sides agree on the shape.
- **Queue:** `users/{uid}/watchQueue/{id}` (server-only under the Firestore rules; removed with the account's subtree on deletion). States: `queued` → `scheduled` | `failed(code)`; `remove_requested` → deleted. The phone reports with fixed codes only (`not_supported`, `permission_denied`, `needs_permission`, `unsupported_sport`, `watch_full`, `invalid`, `past`, `error`), never text.
- **How the phone is woken:** (1) every time KROK opens or syncs, the status call says whether anything is pending and the phone runs the queue; (2) the hourly-ish background refresh runs it when the feature is on; (3) a silent push (`content-available`, no text) when `PUSH_ENABLED` is on and the user has a push token (adds the `remote-notification` background mode). iOS decides when (2) and (3) run, so the AI is told honestly: `waiting_for_phone` until the phone reports, and "opening KROK does it at once".
- **Permission:** WorkoutKit's one-time "allow scheduling" prompt can only show while KROK is on screen. In the background a missing permission is reported as `needs_permission` (the AI asks the user to open KROK) and asked on the next open.
- **Edits and duplicates:** each plan gets a stable Watch id (hash of account + plan id). Sending the same plan again reports its status without queueing twice; if the coach changed the plan, it is rebuilt and replaces the Watch entry (same id), never doubled. A late phone report for an older version is ignored (matched by content hash). A removal asked while the phone was scheduling wins.
- **Cap and window:** today up to 14 days ahead; the phone clears this app's past scheduled workouts first and reports `watch_full` at `WorkoutScheduler.maxAllowedScheduledWorkoutCount`. WorkoutKit only shows an app its own scheduled workouts, so clearing never touches another app's.
- **Not built (simplest safe option):** no automatic re-send when the coach edits a plan already on the Watch (ask the AI again; the result says it replaced the old one); no planned-workouts list screen (the approved flow doesn't need one). Both can follow if users ask.

## Data correctness
- Nothing is recorded or stored as Health data. The workout the user runs comes back through Apple Health like any other and `compare_workout_intervals` compares it step by step.
- Never guessed: a step length the Watch can't hold (calories, an unknown unit, a "longer than 6 hours" typing slip), a sport WorkoutKit custom workouts don't take (swim, strength...) or more than 60 steps stops the send with a reason. Targets the Watch can't alert on (zones, % of threshold, a ramp, a second target on one step) are left out and listed in `left_out` for the AI to tell the user; Intervals.icu's own conversion of a relative target to bpm/W/pace is used as Intervals.icu resolved it.
- Pace becomes speed (m/s) from the plan's own unit (min/km, min/mi); heart rate in bpm, power in W, cadence per minute. A repeat inside a repeat is written out in full (the Watch holds one level). A plan without steps goes as one step with the coach's total distance, else duration, else open.
- Choice (simplest safe): a plan without a time of day is scheduled for 06:00 on its day; the AI is told. Sent later on its own day, the phone schedules it a few minutes from now instead of in the past.
- Intervals.icu doesn't mark recovery steps (only warm-up and cool-down), so its other steps go as work intervals; the AI is told. A plan without steps that has both a distance and a duration goes with the distance; the duration is named in `left_out`.
- The phone checks every goal and alert with WorkoutKit's own support checks for the sport and indoor/outdoor before replacing anything; an earlier version on the Watch is only removed once the new one is ready.

## AI tools
**Added 18 Dec 2026 (owner): `create_watch_workout`** lets the user's AI design a workout (running, cycling, walking, hiking: warm-up, repeat blocks, cool-down, goal per step, optional heart-rate, pace, power or cadence range) and put it on the Watch. Requires `confirmed: true` after the AI has shown the user the workout; every field is bounded in `watch/create.ts`; same queue, same phone scheduler, no new storage; `remove_workout_from_watch` takes the returned `workout_id`. Only the owner's account sees it while `WATCH_WORKOUTS_ENABLED` is off. ChatGPT's directory listing needs a resubmission to show it (owner names it).

`send_workout_to_watch` (not read-only, idempotent) and `remove_workout_from_watch` (not read-only, destructive, idempotent), plus a 12th paragraph in the server instructions. **Listed only for accounts where the flag is on**, so the tool list every other account sees (and ChatGPT's frozen list) is unchanged. They need the same OAuth permission as reading the plan (`health:workouts:read`); whether a separate write permission is wanted is a launch decision for the owner (below).

## Ship readiness
- Flag `WATCH_WORKOUTS_ENABLED` (default false) and `WATCH_WORKOUTS_TESTERS` (empty) in `scripts/tasks/deploy.sh`. Off hides the tools and stops the phone's queue (the phone asks only when the server says it is on).
- Tests: server `test/unit/watch.test.ts` (mapping, queue states and races, tool listing and annotations, the shared fixture); iPhone `HealthSyncTests/WatchScheduleTests.swift` (every fixture builds a WorkoutKit workout; refusals).
- Not verified (needs the owner's iPhone and Watch): that a scheduled workout appears in the Watch's Workout app, alerts fire, the permission prompt reads well, silent pushes arrive. Listed in the launch checklist.
- No screen changed: the only new UI is Apple's own permission prompt.

## Draft wording for the owner (not live; approve before turning the flag on)
- **Terms of service** (replace "read-only" where it describes assistant access): "Assistants you connect can read your data. If you ask one to, it can also put a workout from your connected training plan on your Apple Watch, or take it off again. KROK never changes your Apple Health data or your training plan."
- **Privacy policy** (new paragraph under connected services): "Apple Watch workouts: when you ask a connected assistant to put a planned workout on your Watch, KROK's EU server builds the workout from your stored plan and keeps it in a queue until your iPhone schedules it with Apple's WorkoutKit. The queue holds only the workout's steps, targets and date; entries are deleted when the workout is taken off the Watch, when your iPhone next checks in after its day is a week past, or with your account."
- **Consent / sign-in page for assistants:** add one line to the permissions shown: "Put planned workouts on your Apple Watch when you ask".
- **AI-directory listings and App Review notes:** "KROK can also schedule a planned workout on the user's Apple Watch when the user asks (WorkoutKit)." Tool annotations already mark both tools as not read-only. Resubmission only when the owner names it.

## Definition of done
Scope file and §3 checklist items that apply (no provider, so no tokens, terms or disconnect). Real Watch check is the owner's (launch checklist).
