<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Perplexity

- **Direction:** AI/MCP
- **Status:** Built behind `PERPLEXITY_ENABLED=false` (PR #288, 17 Dec 2026); [plan](plans/ai-perplexity.md)
- **Build order (README §2):** Step 4 (later) #5: only if users ask
- **Evidence:** the owner's private integrations research (ask the owner for access), §5, and official Perplexity Help Center Remote Connectors docs (`13915507`, 12 Dec 2026)

## Goal
Let Perplexity Pro/Max/Enterprise users add KROK as a custom remote connector over OAuth 2.0 + PKCE.

## Scope and steps
- **Owner approval (16 Dec 2026):** Unblocked OAuth redirect allowlisting behind `PERPLEXITY_ENABLED=false`, keeping Home's 3-button layout unchanged (connected-only visibility + disconnect in **Connections**).
- **Implemented in PR #288:**
  - Allowlisted `https://www.perplexity.ai/rest/connections/oauth_callback` and `https://enterprise.perplexity.ai/rest/connections/oauth_callback` as `'perplexity'` in `PROVIDERS` / `ASSISTANTS` / `web/connect.ts`, supporting both public and confidential DCR clients with mandatory S256 PKCE and optional RFC 8707 `resource`.
  - Gated consent behind `PERPLEXITY_ENABLED=false` + `PERPLEXITY_TESTERS` + `isReviewerUid`.
  - Wired `AIProvider.perplexity` into `AIProvider.connectedOnly` so connected accounts can see and disconnect Perplexity in **Connections**.

## Open decisions
- Owner approval of draft legal wording (`docs/legal/PRIVACY_POLICY.md`, `TERMS_OF_SERVICE.md`, `DPIA.md`) before flipping `PERPLEXITY_ENABLED=true`.
- Optional Perplexity brand asset check if upgrading from the `"P"` letter tile.

## Definition of done
The shared checklist items that apply (README §3: legal text, setup sheet, screenshots, evals), plus: A real Perplexity account answers a KROK question and disconnects cleanly on iPhone.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 17 Dec 2026 (PR #288): unblocked per owner approval; built Perplexity OAuth support (consumer + enterprise callbacks, public/confidential DCR + omitted `resource`), connected-only iOS disconnect, draft legal wording, and checklist behind `PERPLEXITY_ENABLED=false`.
