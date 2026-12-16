<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Train xHale

- **Direction:** Out
- **Status:** Built behind `XHALE_ENABLED=false` (PR #276); OAuth credentials issued by Train xHale (16 Dec 2026). Waiting on the owner to add them as GitHub secrets, then the legal-text OK and the real-account check.
- **Build order (README §2):** Step 4 (later) #23
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.7

## Goal
Push completed Apple Watch workouts to Train xHale (training platform at trainxhale.com).

## What KROK reads
None.

## What KROK sends
Completed workouts as FIT, through the same pipeline as Strava (delivery states, per-type choice, no automatic re-send of unknown results).

## Sign-in and consent
Observed sign-in host: `trainxhale.com`. Prefer the provider's OAuth; never collect passwords in KROK.

## Provider API (verify on the official developer docs before building)
Check Xhale's developer docs for an upload API and duplicate handling.

## Access and owner tasks
Train xHale whitelisted `https://krok-1d60a.web.app/connect/xhale/callback` and issued an OAuth client (16 Dec 2026). The client secret came as a one-time link that can be opened once and expires after 7 days (by 23 Dec 2026); if it lapses, ask Train xHale to resend or refresh it. API docs: https://trainxhale.com/api/docs/. Owner: save both values in the password manager, then add them as the GitHub Actions secrets `XHALE_CLIENT_ID` and `XHALE_CLIENT_SECRET` (`LAUNCH_CHECKLIST.md`, Train xHale). Never paste them into the repo or chat.

## Risks and terms
Small audience. Non-EU services: the transfer must be covered in the privacy policy.

## Duplicates and precedence
Never send a workout the destination already has.

## AI tools
None.

## iPhone screens (mockup first)
Connect sheet and push section (shared design for all push destinations).

## Definition of done
Every item of the shared checklist (README §3), plus: Real-account upload verified.

## Open decisions
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applied): the owner sent the message in `APPLICATIONS.md` §18.15.
- 15 Dec 2026 (reply): Train xHale said it can set up access and asked which OAuth redirect URL to whitelist. Reply drafted in `APPLICATIONS.md` §18.15. Build stays in its turn (Step 4 #23).
- 16 Dec 2026: Built behind `XHALE_ENABLED=false` (PR #276): Cloud Functions OAuth 2.0 flow, KMS-encrypted token store, atomic FIT workout upload via `POST /api/uploads/`, iOS Train xHale connection sheet, and draft Privacy Policy / DPIA wording. Waiting on Train xHale OAuth client credentials and real-account upload verification.
- 16 Dec 2026 (reply): Train xHale whitelisted the redirect URL and sent OAuth credentials (secret by one-time link, expires after 7 days) plus its API docs link. Next: the owner adds the GitHub secrets; then the deploy is re-run, the draft legal text approved and a real-account upload checked before `XHALE_ENABLED` is turned on.
