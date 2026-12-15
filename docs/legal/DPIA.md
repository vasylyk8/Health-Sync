# Data Protection Impact Assessment (DRAFT – for the owner and legal review)

**Processing:** mirroring Apple Health **workouts** (with second-by-second measurements and GPS routes), daily and hourly summaries and, **only for groups the user switches on**, event and sample logs (nutrition and alcohol, menstrual cycle, profile) (special-category data, GDPR Art. 9, plus location data) to a cloud store and exposing it, on the user's instruction, to a third-party AI assistant chosen by the user.

## Necessity and proportionality
- Purpose: users analyze their own health data with an AI assistant of their choice. Remote MCP connectors require an internet-reachable server, so a server copy is necessary (on-device access isn't technically possible).
- Minimization: read-only; a type is read only when a tool or feature uses it (selection rule, docs/COVERAGE_MATRIX.md). Workouts, activity, sleep and recovery are always on; **every other group is a separate switch, on by default (owner decision), with its own Apple Health permission request per type**, and switching it off deletes its server data.
 Not read at all: clinical records and documents, sexual activity, contraceptive, pregnancy and lactation data, reproductive/urogenital symptoms, GAD-7/PHQ-9 questionnaires, ECG, audiograms, glucose, insulin, blood pressure, heart alerts, lung function, symptoms, State of Mind and medications (removed in October 2026; data already stored is deleted by a scheduled job); no identity data (anonymous accounts); logs exclude health values and locations. Location is limited to the routes of the user's own workouts; the AI tools hide the first and last 300 m by default.
- Retention: deleted on request, or after 1 year of inactivity. Product events and access logs are kept 90 days; linked funnel milestones are deleted with the account; identifier-free daily rollups retain only aggregate counts and durations. The one-off removal of the earlier data types keeps a backup for 14 days (auto-expiring) as a safety net.

## Risks and mitigations
| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Connector link leaked (e.g. shared screenshot) | Medium | High | 256-bit random links; the app shows the link only in setup; revoke via Disconnect; rate limits; the link is stored hashed server-side and excluded from request logs. **Residual:** without the phone, a user can't revoke (owner-accepted); the link dies after 1 year of inactivity. |
| GPS routes reveal home/work and routines | Medium | High | Routes are only read for workouts; the AI tools trim the first/last 300 m by default and return exact routes only when explicitly requested; refused for very short routes; nothing location-related in logs. **Residual (owner-accepted):** the private link has no expiry or scope, so anyone with it can request full routes, and the AI provider receives whatever route points the user asks it for. Consider OAuth with scopes before a second user. |
| Cross-user data exposure (bug) | Low | High | Server derives the user only from the verified token/auth; per-user storage paths; automated isolation tests; no arbitrary SQL in v1. |
| Operator analytics link leaked | Low | Medium | Separate 256-bit secret URL stored hashed, excluded from request logs, rate-limited and immediately rotatable; tools read UID-free rollups, except the opt-in insights tools (people who said yes, by random label, every read logged). |
| AI provider retains or reuses data | Medium | Medium | Per-provider explicit consent naming the company; privacy policy disclosure. **Residual:** outside our control. |
| Unauthorized uploads / abuse | Low | Medium | Firebase Auth, App Check (App Attest), storage rules (create-only, own folder, size limits). |
| Breach of cloud storage | Low | High | Google-managed encryption at rest, private buckets, least-privilege service accounts, no public access. |
| Stale or partial data misleads users | Medium | Low | Every answer carries completeness and freshness flags, and the AI is instructed to disclose partial data. |
| The AI gives medical advice on cycle or other health data | Medium | High | Tools for these groups return an instruction to describe data and trends only: no diagnosis, no dosing or medication advice, suggest a clinician when appropriate. The app and listing state that KROK is not a medical device. **Residual:** the assistant's own behaviour is outside our control. |
| Sensitive categories collected without a real choice | Medium | High | Per-category switches (default on, owner decision: review before launch), Apple Health's per-type permission sheet (the user can deny any type), server-side enforcement (batches of a disabled category are dropped and never served), deletion on switch-off, no sensitive values in logs or analytics. |
| Sensitive data breach has high impact (cycle) | Low | High | Same technical safeguards as other data; sensitive groups are opt-in so most users never store them. Review whether additional encryption or shorter retention is warranted before launch. |
| Opt-in insights profiles ("Help us build a better KROK") are read by the team and re-identified | Low | Medium | Explicit, versioned consent (Art. 6(1)(a) + 9(2)(a)) with equal "Not now"; off by default and switched on from the server; random labels, never account IDs; individual reads logged for one year; no cycle or nutrition data and never exact routes: workout locations only as rough squares with the first and last 500 m of every route removed: about 5 km per person (in their profile), about 1 km only for everyone together where at least 3 people worked out (counts only); only for people who agreed to the notice that names them (2026-12-09). Residual risk accepted by the owner: a 5 km square can narrow down where someone lives in rural areas, and groups of 3 are small; deleted at withdrawal; purpose limited to improving KROK's insights, never marketing; operator analytics link rotated before switch-on. |
| Insights profiles reach an AI tool's provider | Medium | Medium | Profiles are read only through AI tools used under a data processing agreement (the owner's Claude must be on a business plan); disclosed in the privacy policy as a recipient category. **Residual (owner-accepted):** the owner's own plan is not enforced in code. |
| Notifications reveal health information on a lock screen | Low | Medium | Notification text is generic (no sport, values or dates); feature news is named on the notifications prompt and limited to KROK's own features (no offers or third parties); one switch in Settings turns all notifications off. |

### Strava push (pilot, not released; owner decision, December 2026)
- **What:** on the user's explicit, Strava-naming consent, KROK sends new workouts the user chose (type, times, GPS route, heart rate, power, cadence, distance, elevation, calories) to the user's own Strava account. KROK never reads Strava data. Details: docs/STRAVA.md.
- **Roles and basis:** Strava, Inc. (USA) is an independent controller for what it receives. KROK's lawful basis for the disclosure is explicit consent (Art. 9(2)(a)); the transfer to the US is made on the user's instruction (to confirm whether Strava's DPF certification covers it, else Art. 49(1)(a)).
- **Risk: wrong or duplicate workouts appear on a public Strava profile** (visibility follows the user's Strava default). Mitigation: server-side checks against the synced workout, never resending a send whose answer was lost, skip toggle for Apple workouts on by default, the consent screen says how to check visibility. Residual: Strava's own duplicate handling is not documented.
- **Risk: Strava tokens leak.** Mitigation: scope `activity:write` only, KMS encryption bound to the uid, a dedicated identity, revoke on disconnect and deletion, Strava's 24-hour incident notice in the runbook.
- **Retention:** KROK keeps its own delivery record until disconnect or account deletion; Strava-returned upload ids at most 24 h. Usage analytics hold KROK's own events only (enums, no workout values; sport group only for insights opt-ins).
- **Open:** Strava's written answers (docs/STRAVA.md Q1–Q6); owner approval of the consent and privacy-policy wording.

### Final Surge connection (owner decision, December 2026)
- **What:** the user's Final Surge email and password, and their training calendar (planned workouts, structured steps, coach notes). Read-only.
- **Risk: holding third-party credentials.** Mitigation: Cloud KMS encryption bound to the account; only a dedicated service account that runs nothing but the sync can decrypt; never logged; deleted on disconnect, account deletion and inactivity purge; the password is never kept on the phone.
- **Risk: coach-authored content and plans shared with AI providers.** Mitigation: connecting Final Surge is itself the opt-in (the connect screen says the AI will see the plan and coach notes; owner decision 9 Dec 2026 to drop the separate switch), on top of the per-assistant consent; disconnecting deletes the login and every plan.
- **Risk: Final Surge's terms.** Final Surge has no public API and its terms require written consent for automated access; KROK uses its web app's API without a partnership. The owner accepted this risk and is asking Final Surge for permission in parallel. The feature has a server switch (FINAL_SURGE_ENABLED) and can be turned off at once.
- **Open:** legal basis for coach notes that may contain third-party personal data; Final Surge's answer.

### Concept2 Logbook connection (owner approved, 15 Dec 2026)
- **What:** read-only OAuth access (`results:read` only; no profile or contact details) to the user's Concept2 Online Logbook workout results (dates, machine types, distance, work/rest time, split/interval summaries, stroke rate, drag factor, calories, heart rate and HR zones). Stored in the user's private EU provider store (`ext.concept2.workout`).
- **Roles and basis:** Concept2, Inc. (United States) is an independent controller of the user's Logbook; KROK reads data on the user's explicit OAuth authorization and processes imported workout data in the EU under explicit consent (Art. 9(2)(a)). No workout data is sent to Concept2.
- **Risk: OAuth tokens leak.** Mitigation: `results:read` scope only, dedicated Cloud KMS key (`concept2-token`, purpose `krok-concept2`, bound to uid), decrypt-only sync identity (`krok-concept2-sync`), tokens cleared and all imported workouts purged immediately on disconnect or account deletion (fenced by atomic `connVersion` increment).
- **Risk: double-counting with Apple Health / ErgData.** Mitigation: stored in a separate provider area (`ext.concept2.workout`), deduplicated at read time (Apple Watch > Concept2 > ErgData Apple Health copy), every value source-labelled.
- **Retention:** kept until disconnect, deletion at Concept2 (reconciled within 3 h for recent 90 days and weekly for full 2-year history), account deletion, or 1-year inactivity auto-deletion.
### Lyfta connection (December 2026)
- **What:** completed strength workouts from Lyfta (dates, titles, exercises, sets, reps, weights, RIR/RPE, personal records, volume, and body weight if logged) via official OAuth 2.0 + PKCE (`training:read` only). Read-only; no password, profile, email, or free-text notes stored.
- **Provider:** Lindberg Development AS (Norway, EEA). Lyfta's developer documentation explicitly invites AI agents with `training:read`.
- **Risk: holding OAuth tokens.** Mitigation: Cloud KMS encryption (`lyfta-token`, purpose `krok:lyfta:token:v1`) bound to `uid`; only the dedicated `krok-lyfta-sync` service account can decrypt; never logged; revoked at Lyfta and deleted on disconnect or account deletion.
- **Risk: duplicate workout counting.** Mitigation: stored in isolated `ext.lyfta.workout` files (never Apple Health tables); linked to overlapping Apple Watch strength workouts under `other_recordings` labelled `"Lyfta"`.
- **Open:** owner approval of Privacy Policy and DPIA wording before turning `LYFTA_ENABLED` on.

## Transfers
Health and location data is stored in the EU. The anonymous ID is processed by Firebase Auth (US, SCCs). AI providers process data per their terms, at the user's direction.

## Open items for legal review
- Whether per-provider consent plus the privacy policy satisfy Art. 9(2)(a) in all launch countries, and age limits per country.
- Processor terms: Google Cloud DPA (accept in the console); controller relationship with Anthropic/OpenAI/Google for Gemini (the user's own accounts; Gemini is Google's consumer service, separate from the Google Cloud processor role).
- Whether a DPO / EU representative is required at the expected scale.
- The Apple HealthKit third-party sharing assessment (see HEALTHKIT_SHARING.md).
- Whether the optional groups (cycle) need extra measures in launch countries (for example Washington My Health My Data Act authorization, Canadian provincial health-information rules), and whether any group should be hidden in the first App Store release (each can be hidden without removing code).
- Whether default-on collection of sensitive groups (cycle) is acceptable or whether those should be off by default at launch.
- Retention for sensitive groups (currently the same as other data: deleted on request, on switch-off, or after 1 year of inactivity).

_This document is a draft prepared by the developer and is not legal advice._
