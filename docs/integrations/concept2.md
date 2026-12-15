<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Concept2 Logbook

- **Direction:** In
- **Status:** Built behind `CONCEPT2_ENABLED` (PR #243, 15 Dec 2026), not launched; turning it on is the owner's. Launch needs: Concept2 OAuth client secrets (`CONCEPT2_CLIENT_ID`, `CONCEPT2_CLIENT_SECRET`), one `deploy` re-run, and owner's real-iPhone / real-account check (deferred until all integrations are built; saved in [`LAUNCH_CHECKLIST.md`](LAUNCH_CHECKLIST.md)). Done: Privacy Policy & DPIA wording approved (15 Dec 2026), reviewer sample fixture added.
- **Build order (README §2):** Step 1 #16: nothing to send (read-only needs no approval); Step 2 (build while waiting) #5: moved up from step 3 (owner, 14 Dec 2026); after the foundation
- **Official docs (start here):** https://log.concept2.com/developers/documentation/
- **Plan:** [`plans/concept2.md`](plans/concept2.md)
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.11

## Goal
RowErg, SkiErg and BikeErg results with splits and stroke rate.

## What KROK reads
Logbook results: date, type, distance, time, split pace, stroke rate, drag factor, calories, heart rate, heart-rate zones, and per-split/interval breakdowns.

## What KROK sends
None.

## Sign-in and consent
OAuth at `log.concept2.com/oauth/authorize`, scope `results:read` only (corrected 15 Dec 2026 from `user:read,results:read`: `/api/users/me/results` needs only `results:read`, so KROK requests no profile or contact details).

## Provider API (verify on the official developer docs before building)
Scheduled polling every 3 hours (`GET /api/users/me/results`, up to 250 per page, plus `updated_after` and weekly full-history deletion reconciliation). Results must be in the Online Logbook (ErgData or Concept2 Utility) first. Summaries and splits, not stroke-by-stroke.

## Access and owner tasks
Application text and route: `APPLICATIONS.md` §14. Corrected 14 Dec 2026: Concept2's docs say read-only apps can use the live API directly; approval is needed only for writing.

**Pre-launch steps (saved for the end-of-build testing pass, also in [`LAUNCH_CHECKLIST.md`](LAUNCH_CHECKLIST.md)):**
1. Register a read-only OAuth app at https://log.concept2.com/developers/keys with redirect URL `https://krok-1d60a.web.app/connect/concept2/callback`.
2. Add `CONCEPT2_CLIENT_ID` and `CONCEPT2_CLIENT_SECRET` in GitHub → Settings → Secrets and variables → Actions, then re-run the `deploy` workflow once so the server picks them up.
3. On a real iPhone (TestFlight): open **Connections → Concept2 → Connect Concept2**, sign in with a real Concept2 Logbook account, confirm workouts import, and ask the AI about a Concept2 session (splits, pace, stroke rate).
4. Once verified, switch `CONCEPT2_ENABLED=true` in `scripts/tasks/deploy.sh` (owner decision).

## Risks and terms
Small audience. Concept2 Logbook terms (`log.concept2.com/terms`) have no AI restriction.

## Duplicates and precedence
ErgData can write to Apple Health; deduplicated by §2a rules (Apple Watch > Concept2 direct > ErgData Apple Health copy), never added together.

## AI tools
Workout rows with source (`ext.concept2.workout`), surfaced through `get_workouts`, `get_workout`, and `get_training_load`.

## iPhone screens (mockup first)
`Concept2Sheet` (matches `IntervalsSheet`; owner approved layout and privacy text on 15 Dec 2026).

## Definition of done
Every item of the shared checklist (README §3), plus: Real-user verification.

## Open decisions
- None.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §14; route checked on the provider's site.
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 2 (build while waiting) #5.
- 15 Dec 2026: plan audited by Codex (2 P1 findings fixed), owner approved sheet layout and privacy text; built behind `CONCEPT2_ENABLED=false` (scope narrowed to `results:read` only); merged in PR #243, deployed to server (smoke test passed) and uploaded to TestFlight.
- 15 Dec 2026 (later): pre-launch steps saved for later; owner will test all integrations together once built.
