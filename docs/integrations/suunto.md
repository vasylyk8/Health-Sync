<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Suunto

- **Direction:** In + out (PR #283 builds **read / data-in only**; push/`suunto_out` stays deferred)
- **Status:** Speculative read/data-in built behind `SUUNTO_ENABLED=false` (16 Dec 2026); launch waits for 2ndOp Inc partner approval & real credentials
- **Build order (README §2):** Step 1 (apply now) #4: apply to the partner program; ask about AI use; Step 3 (build once approved) #4
- **Official docs (start here):** https://apizone.suunto.com
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.5, §4.7

## Goal
Suunto workouts (with FIT laps and pauses — no GPS routes), sleep and recovery; optionally send Apple Watch workouts to Suunto later.

## What KROK reads
Workouts (JSON summaries + capped FIT laps/pauses; routes/GPS excluded), sleep (no naps; RMSSD HRV -> `hrvRmssd`), recovery balance/stress, daily steps and total daily energy.

## What KROK sends
Optional later follow-up (`suunto_out` untouched in PR #283): completed workouts as FIT after partner approval and open send-queue work settle.

## Sign-in and consent
OAuth 2 at `cloudapi-oauth.suunto.com` (`scope=` omitted; login with Suunto app account, Facebook or Apple; best-effort disconnect via `/oauth/deauthorize`).

## Provider API (verify on the official developer docs and live partner account before enabling)
Webhooks (`X-HMAC-SHA256-Signature` over `rawBody`; `ROUTE_CREATED` ignored) + REST pull (`/v3/workouts/`, `/v3/workouts/{workoutKey}/fit`, `/247samples/sleep`, `/247samples/recovery`, `/247/daily-activity-statistics`) carrying both Bearer token and `Ocp-Apim-Subscription-Key`. History per data type; training and daily records can cover different dates; verify workout `energyConsumption` units and 24/7 field schemas on the first live response before enabling `SUUNTO_ENABLED=true`.

## Access and owner tasks
Suunto partner program: approval, companies only. Owner: apply as 2ndOp Inc (**launch still waits for 2ndOp Inc partner approval**).
Application text and route: `APPLICATIONS.md` §4. Apply through the form on Suunto's partner page (linked from apizone.suunto.com); reviews weekly, at most two weeks.

## Risks and terms
Approval (launch blocked on 2ndOp Inc partner approval, signed API agreement confirming AI use, and Secret Manager secrets); 24/7 schemas & workout `energyConsumption` units are speculative from public docs until tested live.

## Duplicates and precedence
Suunto writes to Apple Health; never add the copies (`dedupe.ts`: Apple Watch > Suunto > Suunto Apple Health copy). Tagging KROK uploads on read-back applies only when `suunto_out` push is built later.

## AI tools
Workout & health tools with Suunto source (`ext.suunto.workout`, `ext.suunto.daily`) — automatic via §2a query layer.

## iPhone screens (mockup first)
Connect sheet, connected state (`SuuntoSheet`, PR #283; mockup waived for autonomous speculative build); push uses Strava-style per-type choice when built later.

## Definition of done
Every item of the shared checklist (README §3), plus: 2ndOp Inc partner approval + signed API agreement; Secret Manager + GitHub secrets provisioned; first live response verified (`energyConsumption` & 24/7 fields); real-user read verified.

## Open decisions
- Confirm `energyConsumption` (workout kcal vs joules) and 24/7 response field schemas on first approved live account before setting `SUUNTO_ENABLED=true`.
- Brand logo check (`Logo-suunto.imageset` vs letter tile fallback) against Suunto partner branding terms.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §4; route checked on the provider's site.
- 14 Dec 2026: Partner form sent by the owner. Suunto reviews weekly, at most two weeks.
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #4.
- 16 Dec 2026: Speculative read/data-in implementation built behind `SUUNTO_ENABLED=false` from official docs (`apizone.suunto.com`, PR #283); `suunto_out` send queue untouched. Launch still waits for 2ndOp Inc partner approval, signed API agreement, credentials, and live-response schema/unit check.
