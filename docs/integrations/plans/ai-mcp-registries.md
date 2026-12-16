# MCP registries plan (Official MCP Registry, Glama, PulseMCP, Smithery)

**Status:** Prepared (not submitted; submissions wait for explicit owner direction per `AGENTS.md`).
**Pattern:** Metadata-only preparation (`server.json`, `glama.json`, and draft listing copy in [`docs/submission/MCP_REGISTRIES_DRAFT.md`](../../submission/MCP_REGISTRIES_DRAFT.md)); no runtime server code or OAuth allowlist changes.

## Technical approach
- **Official MCP Registry (`registry.modelcontextprotocol.io`):**
  - Publish-ready root [`server.json`](../../../server.json) conforming to schema `https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json`.
  - Uses remote `streamable-http` transport pointing directly to `https://krok-1d60a.firebaseapp.com/mcp` (`version: "1.0.0"`, matching `McpServer` in `firebase/functions/src/mcp/server.ts`).
  - Uses GitHub-verified namespace `io.github.vasylyk8/krok` (`mcp-publisher login github`), since KROK runs on `krok-1d60a.firebaseapp.com` with no custom domain configured today.
- **Glama (`glama.ai`):**
  - Glama automatically syncs remote Streamable HTTP connectors from the Official MCP Registry hourly without manual review.
  - Root [`glama.json`](../../../glama.json) establishes maintainer ownership for `vasylyk8`.
  - No proxy or third-party credentials are added; KROK continues returning `401` with RFC 9728 `WWW-Authenticate` metadata.
- **PulseMCP (`pulsemcp.com`):**
  - Checked December 2026: manual submission form at `pulsemcp.com/submit` paused in September 2026; PulseMCP ingests entries from the Official MCP Registry and directory crawls. Prepared draft listing copy in case manual submissions or claiming reopen.
- **Smithery (`smithery.ai`):**
  - Verified on `https://www.smithery.ai/future`: Smithery shut down its MCP Proxy, managed identity/OAuth, `run.tools` / `server.smithery.ai` URLs, API, CLI, accounts, and SDKs on **31 October 2026**. Only a curated directory powered by Arcade.dev remains, with no self-serve submission flow. Decision: **skip Smithery**.

## Data correctness & security
- **No OAuth widening:** `callbackProvider()` in `firebase/functions/src/auth/oauth.ts` remains strictly scoped to ChatGPT, Claude, Gemini, and native loopback `/callback` | `/auth/callback` URIs. No third-party registry callback URL is allowlisted without a separate owner security review.
- **Listing copy hygiene:** All titles, descriptions, and metadata match KROK's implemented 21 read-only OAuth tools (excluding the flag-gated Watch write tools until enabled), exclude prohibited words (`glucose`, `insulin`, `lab`, diagnosis/medical claims), omit personal contact info (uses `support@2ndopinions.ai` and `2ndOp Inc` only), and accurately state EU hosting (`europe-west1` / `eur3`) and 300 m route trimming.

## User value and growth impact
Makes KROK discoverable across the Official MCP Registry, downstream aggregators (Glama, GitHub MCP Registry, PulseMCP), and MCP-compatible desktop/loopback clients while keeping user authentication direct over KROK's own OAuth 2.0 + PKCE server.

## Ship readiness
- Automated unit tests (`firebase/functions/test/unit/mcp-registry.test.ts`) validate `server.json` against the 2025-12-11 schema rules, cross-check `version` against `mcp/server.ts`, verify `glama.json`, and guard against prohibited words or personal emails.
- No feature flag or production deploy risk: `server.json`, `glama.json`, and docs do not alter Firebase Functions runtime or Hosting behavior, and nothing is submitted to any registry.
- Pre-launch publish commands and verification steps are recorded in [`LAUNCH_CHECKLIST.md`](../LAUNCH_CHECKLIST.md).
