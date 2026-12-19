<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Planned workouts to the Apple Watch

- **Direction:** Out (to the Watch)
- **Status:** Building: built behind `WATCH_WORKOUTS_ENABLED=false` (PR #264, 16 Dec 2026); [plan](plans/apple-watch-workouts.md)
- **Build order (README §2):** Step 2 (build while waiting) #3: started by asking the AI (approved design); needs a phone-side plan list first (see file)
- **Official docs (start here):** https://developer.apple.com/documentation/workoutkit
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.5

## Goal
Put the coach's planned workouts (Final Surge, Intervals.icu, later TrainingPeaks) into the Apple Watch Workout app, so the athlete runs them as structured workouts and KROK can compare plan vs actual interval by interval.

## What KROK reads
Plans already stored by KROK.

## What KROK sends
WorkoutKit (iOS 17+ / watchOS 10+): `CustomWorkout`, `SingleGoalWorkout`, `PacerWorkout`, `SwimBikeRunWorkout`; scheduled with `WorkoutScheduler`. Map plan steps and targets (pace as speed, heart-rate range/zone, power, cadence).

## Sign-in and consent
No partner: Apple frameworks plus the user's scheduling permission.

## Provider API (verify on the official developer docs before building)
Prerequisites in KROK: the phone cannot read planned workouts today (Firestore rules block it and the app only gets a count), so add a server call that returns the plan to the phone and a planned-workouts list screen. `WorkoutScheduler` caps the number of scheduled workouts (`maxAllowedScheduledWorkoutCount`): keep a rolling window and update/remove by id when the plan changes.

## Access and owner tasks
None.

## Risks and terms
Approved design (owner, 14 Dec 2026): the user asks their AI ("Put tomorrow's workout on my Apple Watch") and the workout appears in the Watch's Workout app; KROK has no send button. This is KROK's first write action through MCP: tool annotations change (not read-only), and the consent text, the terms of service ("read-only") and the AI-directory listings must be updated before it ships. Directory resubmission only when the owner names it.

## Duplicates and precedence
Workouts recorded from a scheduled plan already come back through Apple Health with intervals (`compare_workout_intervals`).

## AI tools
A write tool that queues a stored planned workout for the user's Watch (and removes it when asked). The server cannot reach the Watch directly: the phone picks up the queue and schedules it with `WorkoutScheduler`; the plan must say how the phone is woken (for example a silent push) and what the AI is told while the workout is still waiting for the phone.

## iPhone screens (mockup first)
Approved mockups on the KROK mockups canvas, "connections" page: the connected-service sheet with "Try asking your AI" questions to copy, and the "Try asking" screen. Still to mock up if the build needs them: the Watch scheduling permission prompt and a planned-workouts list.

## Definition of done
Every item of the shared checklist (README §3), plus: A Final Surge structured workout appears on a real Apple Watch and the recorded run aligns step by step.

## Open decisions
- Decided (owner, 14 Dec 2026): sending is started by asking the AI. Still open: the wording of the consent and terms changes (owner approves), and when to resubmit to the AI directories (owner names it).

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 2 (build while waiting) #3.
- 14 Dec 2026 (design): owner approved the mockups; sending a planned workout to the Watch is started by asking the AI.
- 16 Dec 2026 (overnight build, PR #264): server builds the Watch workout and queues it; the iPhone schedules it with WorkoutKit when KROK runs (open, background refresh, or a silent push once `PUSH_ENABLED` is on). Two AI tools, listed only where the flag is on. No planned-workouts list screen and no automatic re-send on coach edits (simplest safe option). Consent, terms and listing wording drafted in the plan, not live; real-Watch check in the launch checklist.
- 18 Dec 2026 (owner): the planned-workout push duplicates what Final Surge and Intervals.icu already do, so the headline is now AI-designed workouts: `create_watch_workout` (running, cycling, walking, hiking; the AI must show the workout and get a yes first). Other sports wait for a check on the owner's Watch (`CustomWorkout.supportsActivity`). Still to do with the owner: an Apple Watch row under Connections → Data out (mockup first), ChatGPT directory resubmission when named.

## Apple Watch screen (owner approved mockup, 19 Dec 2026)
Connections → Data out has an **Apple Watch** row (symbol tile, "Set up" until allowed, then "On"; spinner while a workout waits). It opens a sheet: intro, three prompts to copy, the one-time Apple permission as a button (Apple's prompt only shows while KROK is on screen, so the first workout does not wait for it; the on-demand prompt stays as a fallback), and "N workouts waiting for your iPhone". Launch sports: running, cycling, walking, hiking.
Left out on purpose: "Take all workouts off my Watch" (needs the server to learn what was removed; the AI's remove tool covers it for now) and sending without opening KROK (needs silent push, off today).
