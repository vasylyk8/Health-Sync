<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Developer agents (Codex, Claude Code, Cursor, Gemini CLI, OpenClaw, Hermes Agent)

- **Direction:** AI/MCP
- **Status:** Built behind `DEV_AGENTS_ENABLED=false` (PR #292, 17 Dec 2026); [plan](plans/ai-developer-agents.md)
- **Build order (README §2):** Step 4 (later) #27
- **Evidence:** the owner's private integrations research (ask the owner for access), §5; official callback/privacy docs verified during planning (`plans/ai-developer-agents.md`)

## Goal
Let terminal, IDE, and gateway developer agents (**Codex**, **Claude Code**, **Cursor**, **Gemini CLI**, **OpenClaw**, **Hermes Agent**, plus generic loopback PKCE and RFC 8628 headless device-code agents) connect to KROK safely with accurate consent naming and per-agent disconnect controls.

## Scope and steps
1. Map named loopback HTTP callbacks (`codex`, `claudecode`, `cursor`, `geminicli`, `openclaw`, `hermes`, fallback `devagent`) while preserving `'Claude'` / `'Claude Desktop'` -> `'claude'` and `'ChatGPT'` / `'ChatGPT Desktop'` -> `'chatgpt'`.
2. Add Cursor Cloud Agents HTTPS callback (`https://www.cursor.com/agents/mcp/oauth/callback`) while keeping `cursor://` custom URI schemes rejected.
3. Implement RFC 8628 Device Authorization Grant (`POST /oauth/device_authorization`, `GET /oauth/device/request`, `POST /oauth/device/consent`, pre-SDK `POST /token` `device_code` polling, discovery metadata, Firestore TTL indexes, and `purgeUserData` cleanup) with rate limits, timing-safe CSRF, denial tombstoning, and non-throwing `slow_down` persistence.
4. Show `#local-warning` and `#device-entry` on `/connect`, gate all 7 providers behind `DEV_AGENTS_ENABLED=false` (`DEV_AGENTS_TESTERS=be6b008f`), keep Home's 3-button layout unchanged, and expose connected agents under **Connections → AI assistants** in iOS.
5. Add draft privacy, terms, and DPIA disclosures and pre-launch live verification checks.

## Open decisions
- Owner review & approval of draft legal wording (`docs/legal/PRIVACY_POLICY.md`, `TERMS_OF_SERVICE.md`, `DPIA.md`) and live client testing before setting `DEV_AGENTS_ENABLED=true`.

## Definition of done
The shared checklist items that apply (README §3: legal text, connected-only iOS entries, screenshot test, unit/HTTP/Firestore/browser tests) plus mandatory plan-level security audit; live verification with each client tracked in `LAUNCH_CHECKLIST.md`.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 17 Dec 2026: drafted plan + threat model (`docs/integrations/plans/ai-developer-agents.md`), ran mandatory plan-level security audit before coding, and implemented named loopback PKCE, Cursor Cloud Agents callback, RFC 8628 device flow, CSP-clean web warnings/UI, connected-only iOS rows, legal drafts, and automated tests behind `DEV_AGENTS_ENABLED=false` (PR #292).
