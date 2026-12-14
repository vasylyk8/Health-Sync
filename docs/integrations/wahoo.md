<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Wahoo

- **Direction:** In
- **Status:** Approved: Production app (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #13: apply to Wahoo; ask about AI use; Step 3 (build once approved) #11
- **Evidence:** the owner's private integrations research (ask the owner for access), §3.12

## Goal
Rides with power and FIT, zones and training plans from Wahoo.

## What KROK reads
Workouts with FIT, power/heart-rate zones, plans (`plans_read`).

## What KROK sends
Check whether Wahoo accepts planned workouts (not researched).

## Sign-in and consent
OAuth at `api.wahooligan.com/oauth/authorize` behind a SAML login; scopes `user_read workouts_read power_zones_read plans_read offline_data`.

## Provider API (verify on the official developer docs before building)
Notifications. Cloud records only (not KICKR or sensors directly).

## Access and owner tasks
Wahoo approval workflow.
Application text and route: `APPLICATIONS.md` §11. Request a Cloud API app in Wahoo's developer portal (Sandbox and Production are separate apps).

## Risks and terms
Approval.

## Duplicates and precedence
Never add Wahoo and Apple Health copies.

## AI tools
Workout rows; plans through the service-neutral plan tools.

## iPhone screens (mockup first)
Connect sheet.

## Definition of done
Every item of the shared checklist (README §3), plus: Approval; real-user verification.

## Open decisions
- None recorded yet. Add any product choice the owner must make before building.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §11; route checked on the provider's site.
- 14 Dec 2026 (applied): the owner sent the application (`APPLICATIONS.md` §11).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #11.
- 14 Dec 2026 (reply): Wahoo approved KROK's Cloud API application as a Production app. The application stated the AI use (`APPLICATIONS.md` §11); still read Wahoo's API terms in full before building. Ready to build in its turn (step 3), after the §2a foundation.
