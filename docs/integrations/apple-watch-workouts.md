<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Planned workouts to the Apple Watch

- **Direction:** Out (to the Watch)
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 2 (build while waiting) #3
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §4.5

## Goal
Put the coach's planned workouts (Final Surge, Intervals.icu, later TrainingPeaks) into the Apple Watch Workout app, so the athlete runs them as structured workouts and KROK can compare plan vs actual interval by interval.

## What KROK reads
Plans already stored by KROK.

## What KROK sends
WorkoutKit (iOS 17+ / watchOS 10+): `CustomWorkout` (warm-up, repeat blocks of work/recovery steps with goals and alerts, cool-down), `SingleGoalWorkout`, `PacerWorkout`; scheduled with `WorkoutScheduler` for a date. Map plan steps and targets (pace as speed, heart-rate range/zone, power, cadence).

## Sign-in and consent
No partner: Apple frameworks plus the user's scheduling permission.

## Provider API (verify on the official developer docs before building)
WorkoutScheduler limits (number of scheduled workouts) and what happens after edits: check Apple docs. Each send adds a workout: keep ids to update or remove.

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
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
