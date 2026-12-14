<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Nightscout

- **Direction:** In
- **Status:** Blocked: KROK doesn't read glucose (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #4: blocked: KROK doesn't read glucose
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.18

## Goal
CGM glucose, insulin/carb treatments and pump status for people with diabetes.

## What KROK reads
Entries (glucose), treatments, device status.

## What KROK sends
None.

## Sign-in and consent
The user would give KROK the address of their own Nightscout site and an access token limited to reading.

## Provider API (verify on the official developer docs before building)
Polling (daily is enough for history; more often for recency).

## Access and owner tasks
Self-serve (user's own server).

## Risks and terms
KROK stopped reading glucose and insulin and says so in its privacy policy; this integration reverses that and needs an owner decision, new legal text, DPIA, App Review notes and directory wording. If ever built: the server would call a user-entered URL, so block private/internal addresses, redirects and odd ports (SSRF), and encrypt the URL like a credential.

## Duplicates and precedence
CGM apps also write glucose to Apple Health; never add.

## AI tools
New glucose metrics; contract update.

## iPhone screens (mockup first)
Connect sheet with two fields and a read-only-token explainer.

## Definition of done
Every item of the shared checklist (README §3), plus: Owner decision to read glucose again, with legal text approved; then real-user verification.

## Open decisions
- Read glucose again? (Reverses a privacy-policy promise.)

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
