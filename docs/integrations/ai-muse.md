<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Muse

- **Direction:** AI/MCP
- **Status:** Built behind `MUSE_ENABLED=false` (PR #287, 17 Dec 2026); [plan](plans/ai-muse.md)
- **Build order (README §2):** Step 4 (later) #25
- **Evidence:** the owner's private integrations research (ask the owner for access), §5, and production `oauth-diag` logs (17 Dec 2026)

## Goal
Muse directory listing / custom connector over OAuth 2.0 + public PKCE.

## Scope and steps
- **Owner approval (16 Dec 2026):** Unblocked OAuth redirect allowlisting behind `MUSE_ENABLED=false`, keeping Home's 3-button layout unchanged (connected-only visibility + disconnect in **Connections**).
- **Implemented in PR #287 (+ follow-up PR):**
  - Allowlisted Muse's verified production callbacks (`https://platform.muse.ai/oauth/credential-test/callback`, `https://muse.ai/api/hatch/oauth/callback`) as `'muse'` in `PROVIDERS` / `ASSISTANTS` / `web/connect.ts` with omitted RFC 8707 `resource` support and public PKCE.
  - Issued 2-hour (`expires_in: 7200`) access tokens for Muse (Muse rejects tokens under 1 hour even with refresh tokens), while keeping other assistants at 15 minutes and keeping immediate revocation via `oauthEpochs.muse` / `activeGrant`.
  - Gated consent behind `MUSE_ENABLED=false` + `MUSE_TESTERS` + `isReviewerUid` so Muse's credential test on `platform.muse.ai` can be re-run without affecting general users or touching `krok-reviewer-directory`.
  - Wired `AIProvider.muse` in `AIProvider.connectedOnly` so connected accounts see **Muse** in **Connections** and can disconnect immediately.
- **Directory listing:** already submitted by owner; **never** resubmit or touch `krok-reviewer-directory`. After deploy, tap **"Sign in again"** on `platform.muse.ai`.

## Open decisions
- Owner approval of draft legal wording (`docs/legal/PRIVACY_POLICY.md`, `TERMS_OF_SERVICE.md`, `DPIA.md`, including Meta's default-on training toggle, memory retention, and Muse's 2-hour access credential lifetime) before flipping `MUSE_ENABLED=true`.
- Optional Meta Muse brand asset review if upgrading from the `"M"` letter tile.

## Definition of done
The shared checklist items that apply (README §3: legal text, setup sheet, screenshots, evals), plus: Verified with `platform.muse.ai` credential test and a real Muse account.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 17 Dec 2026 (PR #287): unblocked per owner approval; built Muse OAuth support (verified callbacks + omitted `resource`), connected-only iOS disconnect, draft legal wording, and checklist behind `MUSE_ENABLED=false`.
- 17 Dec 2026 (follow-up): `platform.muse.ai` credential test rejected 15-minute access tokens (`< 1 hour`); extended `'muse'` access token lifetime to 2 hours (`expires_in: 7200`).
