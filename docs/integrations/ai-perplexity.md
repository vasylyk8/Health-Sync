<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Perplexity

- **Direction:** AI/MCP
- **Status:** Blocked (redirect not allowed) (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #5: only if users ask
- **Evidence:** the owner's private integrations research (ask the owner for access), §5

## Goal
Let Perplexity Pro/Max/Enterprise users add KROK as a custom remote connector.

## Scope and steps
Perplexity: Add custom → Connector → Remote, OAuth 2.0, Streamable HTTP. Needs Perplexity's callback hosts on KROK's allowlist and a provider entry in `PROVIDERS` (`firebase/functions/src/config.ts`; `auth/oauth.ts` has Gemini-specific exceptions to generalise), privacy-policy and consent text naming Perplexity, and a setup sheet. The Home screen's assistant buttons need a redesign before a fourth is added (mockup). Build only if users ask.

## Open decisions
- None recorded yet.

## Definition of done
The shared checklist items that apply (README §3: legal text, setup sheet, screenshots, evals), plus: A real Perplexity account answers a KROK question.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
