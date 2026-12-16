# Plan: File export and iOS Calendar

- **Scope file:** [docs/integrations/export-files-cloud-calendar.md](../export-files-cloud-calendar.md)
- **Feature flag:** `EXPORT_ENABLED` (default `false`), allowlist `EXPORT_TESTERS`
- **Owner pre-decisions (15 Dec 2026):**
  - Build **share-sheet file export (FIT, GPX, CSV with home-location trimming)** and **write-only iOS Calendar**.
  - Skip automatic Dropbox / Google Drive / OneDrive sync for now.
  - **No iCloud Drive sync** (App Review guideline 5.1.3 bars storing HealthKit data in iCloud).

## 1. Architecture
Everything runs **on-device** on the iPhone — no workout files are uploaded to KROK's servers or iCloud.

### Feature flag & status
- Server (`firebase/functions/src/index.ts`, `scripts/tasks/deploy.sh`): add `EXPORT_ENABLED` (`false`) and `EXPORT_TESTERS`. `getStatus` returns `export: { offered }`.
- Analytics (`firebase/functions/src/analytics/contract.ts`): add screen `"export"` and actions `"open_export"`, `"export_fit"`, `"export_gpx"`, `"export_csv"`, `"export_calendar"`.

### On-device export pipeline (`ios/HealthSync/Export/`)
1. `RouteTrimmer.swift`: pure haversine distance trimmer. Given a `FITInput` and a `RouteTrimRadius` (`off`, `m200`, `m500`, `m1000`; default `m500`), drops GPS points within the radius of the first point and within the radius of the last point. Never mutates Apple Health.
2. `GPXEncoder.swift`: encodes `FITInput` (after optional trimming) into standard GPX 1.1 XML with `<trkpt>`, `<ele>`, UTC ISO-8601 `<time>`, and `<gpxtpx:TrackPointExtension>` (`hr`, `cad`).
3. `CSVEncoder.swift`: encodes `FITInput` (after optional trimming) into UTF-8 CSV with columns `timestamp,elapsed_s,lat,lon,altitude_m,hr_bpm,power_w,cadence_rpm`.
4. `WorkoutExporter.swift`: coordinates reading a workout via `StravaHealth` (`fitInput`), applying `RouteTrimmer`, encoding FIT (reusing `FITEncoder`), GPX, or CSV, and writing a temporary file in `FileManager.default.temporaryDirectory` for `UIActivityViewController`.
5. `CalendarExporter.swift`: protocol `CalendarWriting` + `EventKitCalendarWriter` using iOS 17+ `EKEventStore.requestWriteOnlyAccessToEvents()` (write-only, never full calendar access). Saves title, start/end dates, and plain summary notes (duration, distance, active energy — no GPS coordinates).

### iOS project & UI
- `ios/project.yml`: add `EventKit.framework` to `HealthSync` dependencies and `NSCalendarsWriteOnlyAccessUsageDescription` to `Info.plist`.
- `ios/HealthSync/Views/ExportSheet.swift`: opened from `SettingsView` when `model.exportOffered` is true (and `-exportSheet` launch arg for UI tests). Lets the user pick a recent workout, choose format (FIT / GPX / CSV) and home-location trim radius (Off / 200 m / 500 m / 1 km), tap **Share file** (native iOS share sheet), or tap **Add to Calendar** (write-only EventKit).

## 2. Privacy, Legal & App Review
- **App Review 5.1.3:** Files are created in a temporary directory and handed to the iOS share sheet only when the user taps Share. Nothing is saved to iCloud Drive.
- **Calendar permission:** Write-only (`NSCalendarsWriteOnlyAccessUsageDescription`), so KROK cannot read the user's existing calendar events.
- **Privacy Policy & DPIA:** Updated with on-device file export and write-only iOS Calendar; owner legal review item added to `LAUNCH_CHECKLIST.md` before turning `EXPORT_ENABLED` on.

## 3. Verification
- Server: `npm run lint`, `npm run typecheck`, `app-actions.test.ts`, `deploy-params.test.ts`.
- iOS unit tests (`ios/HealthSyncTests/WorkoutExportTests.swift`): `RouteTrimmer`, `GPXEncoder`, `CSVEncoder`, FIT export with trimming, `CalendarExporter` (granted & denied).
- iOS UI test (`ScreenshotUITests.swift`): `testExportSheet`.
