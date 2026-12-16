<!-- Scope file. Keep the Status line and Log current; see docs/integrations/README.md. -->

# File export, cloud drives and iOS Calendar

- **Direction:** Out
- **Status:** Built behind `EXPORT_ENABLED=false` (PR #267, 16 Dec 2026); [plan](plans/export-files-cloud-calendar.md)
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
- Resolved (15 Dec 2026): built share-sheet export (FIT/GPX/CSV with home-location trimming) and write-only iOS Calendar only. Automatic Dropbox/Google Drive/OneDrive sync skipped for now.

## Log
- 14 Dec 2026: scope file created from the integrations research.
- 14 Dec 2026 (later): corrected after two external audits (terms, sign-in endpoints, sensitive data, build order).
- 16 Dec 2026: built behind `EXPORT_ENABLED=false` (PR #267): on-device FIT/GPX/CSV export with start/end home-location trimming (Off / 200 m / 500 m / 1 km, default 500 m) via the native iOS share sheet, plus write-only iOS Calendar export (`NSCalendarsWriteOnlyAccessUsageDescription`). No iCloud Drive sync. Automatic cloud-drive sync skipped per owner decision.
