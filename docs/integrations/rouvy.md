<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# ROUVY

- **Direction:** In
- **Status:** Applied: ROUVY support says integration requests go to api@rouvy.com; proposal to be sent there (blocked: private partner API, no public docs — 16 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #17: ask for partner API access; Step 3 (build once approved) #13
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.14

## Goal
Indoor rides with power and FIT, and FTP.

## What KROK reads
Rides (power, HR, cadence, speed, NP/IF/TSS when present, FIT), FTP.

## What KROK sends
None.

## Sign-in and consent
OAuth consent on `account.rouvy.com`, scopes `profile:read activities:read`.

## Provider API (verify on the official developer docs before building)
ROUVY has **no public API and no public developer documentation**. Official OAuth integrations (`account.rouvy.com`, notifications, ride list, FIT download, FTP) use a private commercial partner API whose token URL, activity/FIT endpoints, webhook format, and rate limits are disclosed only after partner approval. Only the last year of rides is served; reconcile deleted rides daily.

Unofficial community integrations scrape ROUVY's private web routes using the rider's email and password; KROK never collects another service's password, and ROUVY's Terms of Use (§29.h) prohibit reverse engineering and automated access.

## Access and owner tasks
Commercial partner API. Application sent via `APPLICATIONS.md` §15 (14 Dec 2026, help desk); on 16 Dec 2026 support redirected it to the integrations team at api@rouvy.com (owner sends the proposal in §15). Blocked until ROUVY supplies official partner API docs, OAuth credentials, and written confirmation that riders may use their imported ROUVY data with their own AI assistant.

## Risks and terms
Small audience. Private partner API with no self-serve access; Terms of Use §29(h) prohibit automated/unofficial scraping.

## Duplicates and precedence
Never add with Apple Health copies.

## AI tools
Workout rows.

## iPhone screens (mockup first)
Connect sheet.

## Definition of done
Every item of the shared checklist (README §3), plus: Real-user verification.

## Open decisions
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §15; route checked on the provider's site.
- 14 Dec 2026 (applied): the owner sent the application (`APPLICATIONS.md` §15).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #13.
- 16 Dec 2026: blocked — verified ROUVY has no public API or developer docs (official OAuth/endpoints are partner-only, and ROUVY Terms §29(h) bar automated scraping of private web routes); awaiting ROUVY response to `APPLICATIONS.md` §15.
- 16 Dec 2026 (reply): ROUVY support said integration and API access requests are handled by its integrations team and asked for a proposal by email to api@rouvy.com. Proposal drafted in `APPLICATIONS.md` §15; the owner sends it.
