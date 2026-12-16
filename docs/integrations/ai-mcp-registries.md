<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# MCP registries (Official MCP Registry, Glama, PulseMCP, Smithery)

- **Direction:** AI/MCP
- **Status:** Built: `server.json` and draft listing copy prepared (16 Dec 2026, not submitted; Smithery proxy shut down Oct 2026)
- **Build order (README §2):** Step 4 (later) #7
- **Evidence:** the owner's private integrations research (ask the owner for access), §5
- **Plan:** [`plans/ai-mcp-registries.md`](plans/ai-mcp-registries.md)

## Goal
Be discoverable by any MCP client and by people searching registries.

## Scope and steps
Self-serve metadata and listing preparation (no submissions made — submissions happen **only when the owner names them**, `AGENTS.md` red line):
- **Official MCP Registry:** Root [`server.json`](../../server.json) conforming to the `2025-12-11` schema using remote `streamable-http` (`https://krok-1d60a.firebaseapp.com/mcp`) and GitHub namespace `io.github.vasylyk8/krok` (`mcp-publisher login github`).
- **Glama:** Root [`glama.json`](../../glama.json) for maintainer ownership; Glama syncs Streamable HTTP endpoints hourly from the Official MCP Registry once published.
- **PulseMCP:** Checked 16 Dec 2026 — manual submission form (`pulsemcp.com/submit`) paused since Sep 2026; PulseMCP ingests from the Official MCP Registry. Draft copy prepared in [`docs/submission/MCP_REGISTRIES_DRAFT.md`](../submission/MCP_REGISTRIES_DRAFT.md).
- **Smithery:** Checked 16 Dec 2026 — Smithery shut down its MCP Proxy, managed identity/OAuth, `run.tools`/`server.smithery.ai` URLs, API, CLI, and accounts on **31 Oct 2026** (`smithery.ai/future`), leaving only a curated directory with no self-serve submission flow. **Skipped.**

## Open decisions
- Whether to allowlist any registry health-checker callback URI (such as Glama's OAuth Test Profile) in `firebase/functions/src/auth/oauth.ts`, or leave DCR limited to Claude, ChatGPT, Gemini, and loopback clients.
- When to run `mcp-publisher publish` and claim the Glama listing (requires explicit owner go-ahead).

## Definition of done
The shared checklist items that apply (README §3: legal text, setup sheet, screenshots, evals), plus: Published to Official MCP Registry, claimed on Glama, PulseMCP listing verified. (Draft copy and schema validation done; publication waits on owner go-ahead.)

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 16 Dec 2026: prepared root `server.json` (`2025-12-11` schema), root `glama.json`, draft listing copy in `docs/submission/MCP_REGISTRIES_DRAFT.md`, schema unit test, and `LAUNCH_CHECKLIST.md` steps; verified Smithery proxy shutdown (31 Oct 2026) and PulseMCP paused form. Not submitted.
