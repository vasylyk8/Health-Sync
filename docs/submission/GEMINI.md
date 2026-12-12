# Gemini (Google Connected Apps Platform)

Status (2026-12-12): owner joined the Connected Apps Platform preview waitlist. No console access, no listing, no submission yet.

## What Google requires (read from developers.google.com/connected-apps, 2026-12-12)
- Preview opened 2026-10-28. Waitlist only; Google contacts selected partners. Selected apps go through security, quality and policy review.
- OAuth: authorization code + PKCE, discovery at `/.well-known/oauth-authorization-server`, `registration_endpoint` (DCR) or a client ID/secret entered in the console.
- Callbacks to allowlist: `https://oauth-redirect[-sandbox|-test].googleusercontent.com/{r,a}/*`.
- Testing: Gemini Apps Developer Mode (`gemini.google.com/devmode`, "+ Create new" with the MCP URL).
- Policy (`/connected-apps/connected-apps-policy`): no health-specific ban. Requires a privacy policy that discloses sharing, user help on managing and deleting data, statically declared tools, no ads, and `destructiveHint` on irreversible tools (KROK has none). Apps may only offer operations supported for their registered vertical. The published verticals (`/connected-apps/mcp/vertical-journeys`) do not yet include fitness or health ("more coming soon").

## What KROK does today
- The server accepts the Google callbacks above and records connections as provider `gemini`.
- **Gate:** only internal accounts (`analytics.internal`, set by the `analytics-internal` task) and `krok-reviewer-*` can approve a Gemini connection (`geminiAllowed` in `firebase/functions/src/auth/oauth.ts`). Everyone else sees "KROK is not available in Gemini yet." Remove the gate only after the privacy policy, terms and consent copy name Google/Gemini and the owner approves them.
- The iPhone app has no Gemini entry and cannot disconnect a Gemini connection; revoke via account deletion or the grant expiry until the app adds it.

## Not yet verified
- Whether Gemini's DCR registers as a public client (`token_endpoint_auth_method: none`), which KROK requires. Check in Developer Mode.
- A full connection and tool calls from Gemini.

## Still to do if Google selects KROK
1. Privacy policy, terms, DPIA and consent copy name Google (owner approval), then remove the gate.
2. Domain verification file from the console.
3. App: Gemini on the Connect screen (mockup first) with disconnect.
4. Listing: description under 30 words, 3+ capabilities, 3+ example prompts, reviewer account, demo video.
