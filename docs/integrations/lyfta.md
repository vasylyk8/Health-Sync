<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Lyfta

- **Direction:** In
- **Status:** Built behind `LYFTA_ENABLED` (off by default, PR #253, 15 Dec 2026): official OAuth 2.0 + PKCE (`training:read`), awaiting OAuth client registration and real-account check; [plan](plans/lyfta.md)
- **Build order (README §2):** Step 2 (build while waiting) #6: after the foundation
- **Official docs (verified 15 Dec 2026):** https://my.lyfta.app/developers, https://my.lyfta.app/openapi.json, https://api.lyftadev.com/v2/.well-known/oauth-authorization-server, https://www.lyfta.app/terms
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.15

## Goal
Sets, reps, weights, RIR/RPE and personal records from Lyfta, linked to Apple Watch strength workouts so the AI can answer strength questions Apple Health alone cannot.

## What KROK reads
Completed strength workouts with exercises, sets (weight normalized to kg, reps, RIR, RPE, duration, distance, set type), personal record markers, total volume, and body weight if logged. Estimated 1RM is passed through only if Lyfta sends it (never invented). Free-text descriptions and profile identifiers are not stored.

## What KROK sends
None.

## Sign-in and consent
Official OAuth 2.0 + PKCE (S256) at `https://api.lyftadev.com/v2/oauth/authorize` and `/oauth/token` (scope `training:read` only; revocation at `/oauth/revoke`). Verified 15 Dec 2026 on `https://my.lyfta.app/developers`: Lyfta (`Lindberg Development AS`, Norway/EEA) explicitly welcomes AI agents with no sales contact or partner approval needed, and Lyfta Premium is not required.

## Provider API (verified 15 Dec 2026)
Polling (`GET https://my.lyfta.app/api/v1/workouts`, limit 100/page, optional UTC `from`/`to`; `GET /api/v1/workouts/summary`, limit 1000/page for deletion reconciliation). Rate limits: 60 req/min, 5,000 req/day.

## Access and owner tasks
- Register KROK's OAuth client once via `POST https://api.lyftadev.com/v2/oauth/register` with `redirect_uris: ["https://krok-1d60a.web.app/connect/lyfta/callback"]` and add `LYFTA_CLIENT_ID` (and `LYFTA_CLIENT_SECRET` if issued) to GitHub Actions secrets.
- Approve the Privacy Policy and DPIA wording for Lyfta before turning `LYFTA_ENABLED` on.
- Verify in production with a real Lyfta account before enabling for everyone.

## Risks and terms
- Consumer terms (`https://www.lyfta.app/terms`) contain no prohibition on AI assistants or syncing a user's own workouts; developer docs explicitly welcome AI agents (`training:read`).
- Token storage: Cloud KMS key `lyfta-token` (purpose `krok:lyfta:token:v1`), bound to `uid`, decrypted only by `krok-lyfta-sync`.

## Duplicates and precedence
Stored in `ext.lyfta.workout` via `sources/store.ts`. Overlaps with Apple Watch strength workouts keep the Watch summary and attach Lyfta's `strength_sets` and `service_metrics` under `other_recordings` labelled `"Lyfta"`, never added together.

## AI tools
Reuses §2a `get_workouts` and `get_workout` (`service_summary.strength_sets` and `other_recordings[].strength_sets`), no new MCP tools needed.

## iPhone screens
`LyftaSheet.swift` (reusing KROK's existing OAuth connect sheet pattern; approved by owner 15 Dec 2026).

## Definition of done
Every item of the shared checklist (README §3), plus: Real-user verification with a Lyfta account.

## Open decisions
- None.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 2 (build while waiting) #6.
- 15 Dec 2026: verified official Lyfta developer docs and OAuth 2.0 + PKCE (`training:read`); owner approved using one-tap OAuth sign-in; plan written (`plans/lyfta.md`) and built in PR #253 behind `LYFTA_ENABLED` (off by default).
- 15 Dec 2026 (ship): Codex audit findings fixed; owner approved screenshots and Privacy Policy / DPIA wording; merged behind `LYFTA_ENABLED` (off by default).
