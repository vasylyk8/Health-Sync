<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Google Antigravity

- **Direction:** AI/MCP
- **Status:** Built behind `ANTIGRAVITY_ENABLED=false` (16 Dec 2026); plugin packaged, draft legal text and Marketplace form copy prepared (not submitted)
- **Build order (README §2):** Step 4 (later) #31
- **Plan:** [`plans/ai-antigravity.md`](plans/ai-antigravity.md)

## Goal
Let Google Antigravity users connect KROK via an official Antigravity plugin and Marketplace listing over OAuth 2.0 + PKCE.

## Scope and steps
- **Server OAuth (`firebase/functions/src/auth/oauth.ts`, `config.ts`, `index.ts`):** Accept Antigravity's official redirect URIs (`https://antigravity.google/oauth-callback` for local surfaces as public PKCE, and `https://antigravity.google.com/oauth/callback` for Remote Agents as public or confidential PKCE), allow omitted `resource`, add `'antigravity'` to `PROVIDERS` and analytics `ASSISTANTS`, label `"Antigravity"` on `web/connect.ts`, and gate consent behind `ANTIGRAVITY_ENABLED=false` + `ANTIGRAVITY_TESTERS` + reviewer accounts.
- **Plugin bundle (`plugins/antigravity/krok/`):** Add `plugin.json` (`https://antigravity.google/schemas/v1/plugin.json`), `mcp_config.json` (`https://krok-1d60a.firebaseapp.com/mcp`), `assets/logo.png`, and `README.md`.
- **iPhone app (`ios/HealthSync/`):** Add `AIProvider.antigravity` as a connected-only assistant (hidden until connected; appears in **Connections** once authorized so the user can view and disconnect it, using a letter tile until Antigravity brand rules are checked).
- **Submission & legal drafts (not published or submitted):** Draft wording in `docs/legal/PRIVACY_POLICY.md`, `TERMS_OF_SERVICE.md`, `DPIA.md`, and `docs/submission/ANTIGRAVITY_MARKETPLACE_DRAFT.md`.

## Open decisions
- Owner approval of the draft Privacy Policy, Terms of Service, and DPIA wording before publishing live and turning `ANTIGRAVITY_ENABLED=true`.
- Whether and when the owner submits the Antigravity Marketplace partner interest form (linked from `https://antigravity.google/docs/marketplace/`).
- Whether to add an Antigravity logo asset after checking Google's brand guidelines (otherwise keep the `"A"` letter tile).

## Definition of done
The shared checklist items that apply (README §3: legal text, Marketplace draft, screenshots, tests), plus: `agy plugin validate --strict ./plugins/antigravity/krok` passes on a machine with `agy`, real-account end-to-end connect and iPhone disconnect verified in production, and (only if owner decides to submit) Marketplace form submitted.

## Log
- 16 Dec 2026: scope file, plan, server OAuth support behind `ANTIGRAVITY_ENABLED=false`, plugin bundle (`plugins/antigravity/krok/`), connected-only iOS support, draft legal text, and Marketplace submission draft created (not submitted).
