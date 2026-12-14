<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# File export, cloud drives and iOS Calendar

- **Direction:** Out
- **Status:** Not started (14 Dec 2026)
- **Build order (README §2):** Step 4 (later) #8
- **Evidence:** the owner's private integrations research (ask the owner for access), §4.7

## Goal
Let users export a workout as FIT/GPX/CSV through the iPhone share sheet, and add workouts to the iOS Calendar.

## What KROK reads
None.

## What KROK sends
Files built on the phone (KROK already builds FIT for Strava), shared through the share sheet only. **No automatic iCloud Drive sync:** App Review guideline 5.1.3 bars storing HealthKit data in iCloud and KROK's review notes say it doesn't. Calendar: iOS 17 write-only calendar access, not full access.

## Sign-in and consent
iOS permissions only.

## Provider API (verify on the official developer docs before building)
Per provider.

## Access and owner tasks
None.

## Risks and terms
Routes in exported files reveal home location (offer trimming). Automatic Dropbox/Google Drive/OneDrive sync: owner decision, later.

## Duplicates and precedence
None.

## AI tools
None.

## iPhone screens (mockup first)
Export menu; settings for automatic saving.

## Definition of done
Every item of the shared checklist (README §3), plus: Owner decision on which parts to build.

## Open decisions
- Automatic Dropbox/Google Drive/OneDrive saving, or share sheet only?

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
