<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Developer agents (Codex, Claude Code, Cursor, Gemini CLI, OpenClaw, Hermes Agent)

- **Direction:** AI/MCP
- **Status:** Blocked (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #28
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §5

## Goal
Let terminal and IDE agents connect to KROK.

## Scope and steps
These register dynamically with localhost or custom-scheme callbacks, and headless ones need the OAuth **device code** grant. KROK's allowlist refuses them by design. Opening up means: accepting loopback redirects for public clients with PKCE, possibly adding a device flow, and a security review (any local app could request a token, so the consent screen must name the client clearly).

## Definition of done
The shared checklist items that apply (README §3: legal text, setup sheet, screenshots, evals), plus: Owner decision after a security review; verified with each client.

## Log
- 14 Dec 2026: scope file created from the integrations research.
