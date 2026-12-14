<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# Final Surge

- **Direction:** In + out
- **Status:** Read: live (web login). Partner request sent (14 Dec 2026)
- **Build order (README §2):** Step 1 (apply now) #7: send the partner request in `docs/FINAL_SURGE.md`; Step 3 (build once approved) #2: move to the partner sign-in, then push
- **Existing doc (source of truth for what is built):** `docs/FINAL_SURGE.md`
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.2

## Goal
Move plan reading to Final Surge's official partner authorization, then push completed workouts (and optionally daily wellness) so coaches see them next to the plan.

## What KROK reads
Plans (built).

## What KROK sends
Completed workouts as FIT; optional daily wellness (resting HR, HRV; glucose and SpO2 summaries are accepted by Final Surge from other apps).

## Sign-in and consent
Final Surge runs an official partner authorize page on `log.finalsurge.com`, so the app never holds the password. Replace the stored-login flow with it once granted; migrate existing connections.

## Provider API (verify on the official developer docs before building)
Ask Final Surge for documentation in the partner request.

## Access and owner tasks
Owner: send the partner request in `docs/FINAL_SURGE.md`.
Application text and route: `APPLICATIONS.md` §7. The request now goes to info@finalsurge.com in KROK's own wording.

## Risks and terms
Today's web-login route breaks Final Surge's terms (owner accepted). Moving to the partner route removes that risk and the stored password.

## Duplicates and precedence
Push: never send a workout Final Surge already has; reuse Strava's rules.

## AI tools
Plan tools unchanged.

## iPhone screens (mockup first)
Connect sheet changes to the authorize page; push section with per-type choice.

## Definition of done
Every item of the shared checklist (README §3), plus: Partner access granted; all users migrated off stored logins; push live with delivery states.

## Open decisions
- Send daily wellness (resting HR, HRV) to Final Surge?

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 14 Dec 2026 (applications): application drafted in `APPLICATIONS.md` §7; route checked on the provider's site.
- 14 Dec 2026 (applied): the owner sent the application (`APPLICATIONS.md` §7).
- 14 Dec 2026 (build order): owner approved the build order; this item is now Step 3 (build once approved) #2.
