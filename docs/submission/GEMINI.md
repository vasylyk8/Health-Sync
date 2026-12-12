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

- What Gemini actually sends (production log, 2026-12-12): a **public** client (`token_endpoint_auth_method: none`), grants
  `authorization_code refresh_token`, no scope, no `resource`, and **six** callbacks
  (`oauth-redirect[-sandbox|-test].googleusercontent.com/{r,a}/user_bound_custom-mcp-<id>`). KROK allows up to 10 callbacks
  (each must pass the allowlist) and lets Gemini clients omit `resource` (a value sent must still match; Claude and ChatGPT
  must send it). Confidential Gemini registrations (`client_secret_basic`/`_post`) are also accepted, with only a hash of the
  secret stored. PKCE is required for everyone. Rejected registrations log the reason (`oauth registration rejected`).
- Custom-app link that pre-fills the URL (works, owner-tested 2026-12-12):
  `https://gemini.google.com/customize/connectors?pli=1&mcp_url=https://krok-1d60a.firebaseapp.com/mcp`.
  Custom apps: US, 18+, personal Google account, Gemini History on, English; added only on a computer, then usable on the phone.
- Read-only log check: `bootstrap` task `oauth-diag` (OAuth requests and rejections, no tokens or bodies).

- Also needed for Gemini: `state` up to 4 KB (Google's account-linking state is long) and `scope=` (empty) meaning the
  defaults. Refused authorizations log the reason (`oauth authorize rejected`).

## Verified
- 2026-12-12: owner connected KROK as a Gemini custom app (internal account) and got an answer from their data.

## Still to do if Google selects KROK
1. Privacy policy, terms, DPIA and consent copy name Google (owner approval), then remove the gate.
2. Domain verification file from the console.
3. App: Gemini on the Connect screen (mockup first) with disconnect.
4. Listing: description under 30 words, 3+ capabilities, 3+ example prompts, reviewer account, demo video.
