<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Manus

- **Direction:** AI/MCP
- **Status:** Built behind `MANUS_ENABLED=false` (17 Dec 2026); [plan](plans/ai-manus.md)
- **Build order (README §2):** Step 4 (later) #24
- **Evidence:** the owner's private integrations research (ask the owner for access), §5

## Goal
Let Manus users add KROK by URL.

## Scope and steps
Same steps as Perplexity (`https://manus.im/api/webhook/mcp/callback` allowlisted behind `MANUS_ENABLED=false`, public/confidential PKCE, optional `resource`, connected-only iOS disconnect, and legal drafts). Verify on a real Manus account before enabling `MANUS_ENABLED=true`.

## Open decisions
- Owner legal review of Manus AI terms (`https://manus.im/privacy`, `https://manus.im/terms`), connector persistence in conversations/task files/object storage/memory, and international transfer wording before flipping `MANUS_ENABLED=true`.

## Definition of done
The shared checklist items that apply (README §3: legal text, setup sheet, screenshots, evals), plus: Verified with a real account.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 17 Dec 2026: unblocked by owner; built behind `MANUS_ENABLED=false` (`https://manus.im/api/webhook/mcp/callback`, public/confidential PKCE, omitted `resource`, connected-only iOS row + disconnect, and legal drafts); see [plan](plans/ai-manus.md).
