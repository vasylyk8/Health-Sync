<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# File export, cloud drives and iOS Calendar

- **Direction:** Out
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #9
- **Evidence:** `vasylyk8/freddy-research` (private) → `analysis/INTEGRATIONS_BUILD_REFERENCE.md` §4.7

## Goal
Let users export workouts as FIT/GPX/CSV/Markdown, save them automatically to iCloud Drive, Dropbox, Google Drive or OneDrive, and add workouts to the iOS Calendar.

## What KROK reads
None.

## What KROK sends
Files built on the phone (KROK already builds FIT for Strava). Cloud drives through each provider's OAuth; iCloud Drive through the device account; Calendar through EventKit full access.

## Sign-in and consent
Provider OAuth (Dropbox, Google, Microsoft); iOS permissions.

## Provider API (verify on the official developer docs before building)
Per provider.

## Access and owner tasks
Self-serve developer apps (Google Drive scope may need verification).

## Risks and terms
Low value next to the AI link; routes in exported files (home location).

## Duplicates and precedence
None.

## AI tools
None.

## iPhone screens (mockup first)
Export menu; settings for automatic saving.

## Definition of done
Every item of the shared checklist (README §3), plus: Owner decision on which parts to build.

## Open decisions
- (add product decisions the owner must make before building)

## Log
- 14 Dec 2026: scope file created from the integrations research.
