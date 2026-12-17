<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Grok (incl. Grok Bot)

- **Direction:** AI/MCP
- **Status:** Built behind `GROK_ENABLED=false` (17 Dec 2026); [plan](plans/ai-grok.md)
- **Build order (README §2):** Step 4 (later) #6: only if users ask
- **Evidence:** the owner's private integrations research (ask the owner for access), §5

## Goal
Let Grok users add KROK at grok.com/connectors (custom).

## Scope and steps
Same steps as Perplexity (`https://grok.com/connectors-oauth-exchange-code/`, `https://grok.com/connectors-oauth-exchange-code`, and `https://www.cursor.com/bot/mcp/oauth/callback` allowlisted behind `GROK_ENABLED=false`). Before flipping `GROK_ENABLED=true`, check SpaceX Super Intelligence's Privacy Policy §2 sensitive-health-data wording and Privacy Mode / training controls.

## Open decisions
- Owner legal review of SpaceX Super Intelligence Privacy Policy §2 (asks users not to provide sensitive health data) and Privacy Mode / training opt-out before enabling `GROK_ENABLED=true`.

## Definition of done
The shared checklist items that apply (README §3: legal text, setup sheet, screenshots, evals), plus: A real Grok account answers a KROK question.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 17 Dec 2026: unblocked by owner; built behind `GROK_ENABLED=false` (`grok.com` + `www.cursor.com/bot/mcp/oauth/callback`, public/confidential PKCE, omitted `resource`, connected-only iOS row + disconnect, and legal drafts); see [plan](plans/ai-grok.md).
