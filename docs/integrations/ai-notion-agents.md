<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Notion Custom Agents

- **Direction:** AI/MCP
- **Status:** Built behind `NOTION_ENABLED=false` (17 Dec 2026); [plan](plans/ai-notion-agents.md)
- **Build order (README §2):** Step 4 (later) #26
- **Evidence:** the owner's private integrations research (ask the owner for access), §5

## Goal
Let Notion Business/Enterprise agents use KROK.

## Scope and steps
Needs admin-enabled custom MCP in the workspace. Same steps as Perplexity (`https://app.notion.com/workflows/mcp/oauth/callback` allowlisted for public PKCE behind `NOTION_ENABLED=false`, omitted `resource`, connected-only iOS row + disconnect, and legal drafts). Users must keep KROK-connected Custom Agents private (shared workspace agents run with the creator's KROK access). Keep refresh-token replay revocation intact and verify concurrent refresh behavior live before enabling `NOTION_ENABLED=true`.

## Open decisions
- Owner legal review of Notion Labs privacy/security terms (`https://www.notion.com/trust/privacy-policy`, `https://www.notion.com/help/notion-ai-security-practices`), shared Custom Agent access caution, and live concurrent-refresh check on Business/Enterprise before flipping `NOTION_ENABLED=true`.

## Definition of done
The shared checklist items that apply (README §3: legal text, setup sheet, screenshots, evals), plus: Verified with a real workspace.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 17 Dec 2026: unblocked by owner; built behind `NOTION_ENABLED=false` (`https://app.notion.com/workflows/mcp/oauth/callback`, public PKCE only, omitted `resource`, extra `/authorize` query-param + HTTP flow coverage, connected-only iOS row + disconnect, and legal drafts with private-agent caution); see [plan](plans/ai-notion-agents.md).
