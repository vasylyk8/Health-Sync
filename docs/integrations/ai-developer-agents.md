<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Developer agents (Codex, Claude Code, Cursor, Gemini CLI, OpenClaw, Hermes Agent)

- **Direction:** AI/MCP
- **Status:** Blocked: needs an owner decision after a security review (15 Dec 2026)
- **Build order (README §2):** Step 4 (later) #27
- **Evidence:** the owner's private integrations research (ask the owner for access), §5

## Goal
Let terminal and IDE agents connect to KROK.

## Scope and steps
KROK already accepts local loopback callbacks (`http://localhost|127.0.0.1/callback`) but labels them Claude or ChatGPT by the client's name (`firebase/functions/src/auth/oauth.ts`). Work: name each client correctly on the consent screen, decide whether to support them officially, and add the OAuth device-code flow for headless agents. Security review first (any local app can ask for a token).

## Open decisions
- Support developer agents officially?

## Definition of done
The shared checklist items that apply (README §3: legal text, setup sheet, screenshots, evals), plus: Owner decision after a security review; verified with each client.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
