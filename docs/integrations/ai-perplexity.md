<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Perplexity

- **Direction:** AI/MCP
- **Status:** Blocked (redirect not allowed) (14 Dec 2026)
- **Build order (README §2):** Step 2 (build while waiting) #7: redirect allowlist, provider entry, legal text
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §5

## Goal
Let Perplexity Pro/Max/Enterprise users add KROK as a custom remote connector.

## Scope and steps
Perplexity: Add custom → Connector → Remote, OAuth 2.0, Streamable HTTP. Needs Perplexity's callback hosts on KROK's allowlist and a provider entry in `PROVIDERS` (`firebase/functions/src/config.ts`), privacy-policy and consent text naming Perplexity, and a setup sheet. Use Gemini's addition as the worked example.

## Definition of done
The shared checklist items that apply (README §3: legal text, setup sheet, screenshots, evals), plus: A real Perplexity account answers a KROK question.

## Log
- 14 Dec 2026: scope file created from the integrations research.
