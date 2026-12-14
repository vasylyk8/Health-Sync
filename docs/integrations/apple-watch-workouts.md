<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Planned workouts to the Apple Watch

- **Direction:** Out (to the Watch)
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 2 (build while waiting) #2: needs a phone-side plan list first (see file)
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
An AI-triggered send would be KROK's first write action through MCP: tool annotations change (not read-only), directory reviews and consent need updating. Start with sending from the app ("Send to Watch" on a planned workout), AI later.

## Duplicates and precedence
Workouts recorded from a scheduled plan already come back through Apple Health with intervals (`compare_workout_intervals`).

## AI tools
First version: none. Later: a send/manage tool (owner decision).

## iPhone screens (mockup first)
Planned-workout detail with "Send to Apple Watch", permission prompt, sent state. Mockup first.

## Definition of done
Every item of the shared checklist (README §3), plus: A Final Surge structured workout appears on a real Apple Watch and the recorded run aligns step by step.

## Open decisions
- Later: let the AI send workouts to the Watch (KROK's first write tool)?

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
