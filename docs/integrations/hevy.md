<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Hevy

- **Direction:** In
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 2 (build while waiting) #2
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §3.8

## Goal
Every set, rep, weight and exercise name from Hevy, so the AI can answer strength questions Apple Health can't (Apple Health only gets a generic strength workout).

## What KROK reads
Workouts with exercises and sets (reps, weight, RPE where present), volume, routines if useful, body measurements.

## What KROK sends
None.

## Sign-in and consent
User pastes their own API key, taken from Hevy → Settings → Developer (`hevy.com/settings?developer`). **Requires Hevy Pro** (say so before they start). Key entered in the KROK app, never in an AI chat.

## Provider API (verify on the official developer docs before building)
No webhooks known: poll on a schedule. Handle later edits and deletions (re-read the workout list). Check Hevy's public API docs for limits.

## Access and owner tasks
Self-serve (each user's own key).

## Risks and terms
Key leakage: store encrypted with Cloud KMS bound to the uid, like the Final Surge login (`firebase/functions/src/finalsurge/crypto.ts`).

## Duplicates and precedence
Hevy also writes a strength workout to Apple Health. Link the Hevy workout to that Apple Health row (time overlap) so the AI sees one session with sets, never two.

## AI tools
Either extend `get_workout` with a `sets` block for linked strength workouts or add a strength tool; update `docs/DATA_CONTRACT.md`.

## iPhone screens (mockup first)
Connect sheet with key field and "Requires Hevy Pro", connected state, disconnect.

## Definition of done
Every item of the shared checklist (README §3), plus: Real Hevy Pro user connected; sets visible to Claude and ChatGPT for a linked workout; edits and deletions reconciled.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
