<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Ultrahuman

- **Direction:** In
- **Status:** OAuth app created (13 Dec 2026); written approval for AI use requested (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #14: apply to the partner programme; ask about AI use; Step 3 (build once approved) #9
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.13

## Goal
Ring sleep, recovery, HRV, temperature, and M1 glucose.

## What KROK reads
Sleep stages, HRV, resting HR, recovery, skin temperature, movement. Not glucose or HbA1c: KROK's privacy policy says KROK never reads ECG, reproductive health, glucose, insulin, blood pressure or medications; do not request or store them.

## What KROK sends
None.

## Sign-in and consent
Ultrahuman login (`auth.ultrahuman.com`: passcode, Google, Apple; Apple Private Relay not supported). Users may need a six-character Access Code from the Ultrahuman app (Profile → Access Code).

## Provider API (verify on the official developer docs before building)
Polling. Day records can change after processing.

## Access and owner tasks
Self-serve: the owner created the OAuth app "KROK" in Ultrahuman's developer dashboard (vision.ultrahuman.com, Developer → OAuth Applications) on 13 Dec 2026, with scopes Ring Data, Ring Extended Data, Workout and Sleep Info (no glucose). The client id and secret are in the owner's password manager. Still needed: Ultrahuman's written approval for the AI use (`APPLICATIONS.md` §12).

## Risks and terms
Ultrahuman's API Agreement (Notion page linked as "API Terms" from the developer dashboard, read 14 Dec 2026): "Partner shall not provide access to the API or associated data to any third party without Company's prior written approval"; data used "only for approved purposes"; no reselling or redistributing derived data; attribute Ultrahuman as the source; marketing that mentions Ultrahuman needs its approval in advance; Sandbox and Production access are unpaid; Indian law. The member's AI assistant counts as a third party, so launch waits for written approval. Glucose data from M1 must be ignored.

## Duplicates and precedence
Never add with Apple Health copies.

## AI tools
Daily rows with source.

## iPhone screens (mockup first)
Connect sheet with the access-code hint.

## Definition of done
Every item of the shared checklist (README §3), plus: Approval; real-user verification.

## Open decisions
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §12; route checked on the provider's site.
- 13–14 Dec 2026: OAuth app created by the owner; API Agreement read; written AI approval requested via `APPLICATIONS.md` §12.
- 14 Dec 2026 (applied): the owner sent the written-approval request (`APPLICATIONS.md` §12).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #9.
