<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Hevy

- **Direction:** In
- **Status:** Applied: email sent and OAuth app created; waiting for Hevy's written answer on continuous sync and AI use (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #6: apply for an OAuth app; ask for written approval of continuous sync and AI use; Step 3 (build once approved) #3: only once Hevy accepts KROK's AI use in writing
- **Official docs (start here):** https://developers.hevy.com (JavaScript site; read it in a browser)
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.8

## Goal
Every set, rep, weight and exercise name from Hevy, so the AI can answer strength questions Apple Health can't (Apple Health only gets a generic strength workout).

## What KROK reads
Workouts with exercises and sets (reps, weight, RPE where present), volume, routines if useful, body measurements.

## What KROK sends
None.

## Sign-in and consent
Multi-user apps use **Hevy OAuth** (reported: 10 accounts before Hevy approves). Personal API keys (Hevy Pro) are meant for the user's own scripts, not for an app like KROK. Both audits report this; Hevy's developer site is JavaScript-only and was not read directly. Confirm in a browser.

## Provider API (verify on the official developer docs before building)
Webhooks for new workouts (reported). Handle edits and deletions. Check limits in the docs.

## Access and owner tasks
Owner: apply for a Hevy OAuth app and ask for written approval of continuous sync and of using Hevy data with the user's AI assistant (both reported to need prior written approval).
Application text and route: `APPLICATIONS.md` §6. Checked 14 Dec 2026: creating an OAuth app needs Hevy Pro on KROK's Hevy account; it works for 10 accounts before Hevy's review. Hevy's developer terms say mirroring sync is "generally less likely" to be approved, require approval for AI features, and forbid combining Hevy data across users for analytics. Contact: pavel@hevyapp.com.

## Risks and terms
Terms reportedly require written approval for syncing to another service and for AI features, and ban AI training.

## Duplicates and precedence
Hevy also writes a strength workout to Apple Health. Link the Hevy workout to that Apple Health row (time overlap) so the AI sees one session with sets, never two.

## AI tools
Either extend `get_workout` with a `sets` block for linked strength workouts or add a strength tool; update `docs/DATA_CONTRACT.md`.

## iPhone screens (mockup first)
Connect sheet with key field and "Requires Hevy Pro", connected state, disconnect.

## Definition of done
Every item of the shared checklist (README §3), plus: Hevy's written approval; real user connected by OAuth; sets visible to Claude and ChatGPT for a linked workout; edits and deletions reconciled.

## Open decisions
- Extend `get_workout` with sets, or add a separate strength tool?

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §6; route checked on the provider's site.
- 14 Dec 2026 (applied): the owner sent the application (`APPLICATIONS.md` §6).
- 14 Dec 2026: the AI-reuse clause in Hevy's terms is unresolved; launch waits for Hevy's written answer to the follow-up in `APPLICATIONS.md` §6 (Codex review of the applications PR).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #3.
- 14 Dec 2026 (terms update): Hevy emailed that its API Developer Terms were updated (continuing to use an integration counts as accepting them). Read the rendered terms at https://developers.hevy.com/terms (no effective date shown). Still in them: approval needed before offering an OAuth integration to others; mirroring sync "generally less likely" to be approved (clause 5); in an approved AI feature, use Hevy data only for the answer the user asks for, tell users which AI providers receive it and how long each keeps it, and stop providers reusing it (clause 8); no AI training; no cross-user analytics; delete on disconnect. Nothing in the update resolves the open question, so the status stays the same and the follow-up in `APPLICATIONS.md` §6 still applies.
