# Plan: Airthings

**Status:** built behind `AIRTHINGS_ENABLED` (off), 16 Dec 2026, because the owner asked to build it anyway. **Airthings' written OK is a blocking launch step** (see "Terms"); the flag must stay off until it is in.

## What the user gets
Indoor air readings (radon, CO2, VOC, PM2.5, PM1, temperature, humidity) per room, next to their sleep and training, so the AI can answer "how was the air in my bedroom the nights I slept badly?".

## Approach
- The user creates their own API client in the Airthings dashboard (Integrations, API Integrations, read-only "current values" scope) and pastes the Client ID and Secret into a sheet in KROK (same shape as the Final Surge sheet).
- The server checks the pair once (token, accounts, devices), then keeps it encrypted with its own Cloud KMS key (`airthings-credentials`, purpose `krok:airthings:credentials:v1`, bound to the user). Only the sync service account (`krok-airthings-sync`) can decrypt; the runtime account can only encrypt. The secret never stays on the phone and is never logged.
- Airthings has no refresh tokens: every sync gets a short-lived token (Client Credentials, scope `read:device:current_values`). A refused client (401/403 on the token) parks the connection as "reconnect" until the user enters new credentials.
- Sync (Cloud Tasks, same pattern as Google Health): the first sync and a weekly full reconcile read 365 days of hourly samples; a routine sync every 3 hours reads the last 4 days. Device samples are paged with the first response's `start`/`end` and the cursor, 5000 rows a page, at most 10 pages per device. A listing that does not finish writes nothing. One hourly request limit applies per client; a 429 backs off for at least an hour (never more than the API says).
- Data is stored in the user's private provider store as `ext.airthings.daily` (`src = "Airthings"`), one complete row per local day, never merged with Apple Health or with another room.

## Field mapping (`docs/DATA_CONTRACT.md`)
Hourly averages become local days in the phone's timezone. Keys are `<metric><Stat>@<room>`:
| Airthings column | Key stem | Stats |
|---|---|---|
| `radonShortTermAvg` (Bq/m3) | `airRadonBqM3` | Avg |
| `temp` (C) | `airTempC` | Avg, LowHour, PeakHour, NightAvg |
| `co2` (ppm) | `airCo2Ppm` | Avg, PeakHour, NightAvg |
| `voc` (ppb) | `airVocPpb` | Avg, PeakHour |
| `pm25` / `pm1` (ug/m3) | `airPm25UgM3` / `airPm1UgM3` | Avg, PeakHour / Avg |
| `humidity` (%) | `airHumidityPct` | Avg, NightAvg |
Also `airHours@<room>` (hours with data that day). Night = local 23:00 to 06:59, dated by the morning. A unit that is not the expected one (temperature and radon are checked) is skipped, never converted. Missing sensors and missing hours are left out, never zero. The AI sees these under `other_sources` labelled "Airthings", in the `air` group, with a note that explains the keys.

## Small choices made overnight (owner can change)
- Radon is the short-term average only (the long-term figure is not in the history endpoint).
- Pressure, light and sound are not imported (not useful for the owner's training questions; easy to add).
- The sheet uses plain steps with no screenshots of Airthings' dashboard and no logo (letter tile) until Airthings' brand rules are checked.
- Room names come from the device name; the same name twice gets the serial's last four characters.
- No mockup was made (overnight rule). The sheet copies the Final Surge sheet layout.

## Terms (blocking before launch)
- Airthings' Consumer API documentation calls it "the limited read-only consumer version of the api, for personal use only", one API client per consumer. Airthings' Terms of Use (7 Jul 2026) allow the products to be used by Customers and Partners "if authorized by the Customer" and say "You agree not to allow any unauthorized third-party access". KROK's server reading with the user's own client is third-party access unless Airthings agrees. The business API (developer-business.airthings.com) is for paid business accounts and not a route for this app.
- So: get Airthings' written OK before `AIRTHINGS_ENABLED` is turned on for anyone. The sheet already says the key is offered for personal use only.

Draft question to Airthings (support or partner contact; KROK's public contact is support@2ndopinions.ai):

> Hello Airthings team, KROK is an iPhone app that keeps a person's own health data in a private EU store so the AI assistant they choose (Claude, ChatGPT) can answer questions about it. Several users asked to include their indoor air readings (radon, CO2, VOC, PM, temperature, humidity) next to their sleep. Could we, with each user's explicit consent, read their readings through the Consumer API using the API client they create in their Airthings dashboard and share with KROK, and show those readings to the AI assistant the user connects? KROK would only read (never change settings), store the credentials encrypted, and delete everything when the user disconnects. If the Consumer API isn't meant for this, is there a partner route for third-party apps? Thank you.

## Risks
- One API client per consumer: a user who already uses their one client elsewhere must reuse it or replace it. The sheet says so.
- Airthings could change the API: unknown response shapes raise a "changed" error and the monitor alert "Airthings sync needs attention" (`docs/ALERTS.md`); nothing is written on a half-read listing.
- Not verified against a real Airthings account (none available overnight): the endpoints, fields and units were taken from Airthings' published OpenAPI file.
