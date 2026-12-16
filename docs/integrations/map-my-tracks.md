# Map My Tracks (data out)

See [integrations](README.md) for the rules every integration follows.

## What the user gets
- Turn **Map My Tracks** on once in **Connections** (behind `MMT_ENABLED=false` while partner credentials and branding review are finalized). Completed Apple Health workouts sync to their Map My Tracks feed automatically as private FIT files (`status=private`) so they show up alongside cycling, walking, running, and outdoor training.
- KROK only sends workouts — it never reads Map My Tracks data or exposes it to AI assistants.

## Access and terms
- **Where:** Email `support@mapmytracks.com` or [mapmytracks.com/contact](https://www.mapmytracks.com/contact) (the request letter is in [APPLICATIONS.md §18.11](APPLICATIONS.md#1811-map-my-tracks)).
- **Legal entity & transfer:** **Tinderhouse Ltd** (Canterbury, England & Wales, United Kingdom) — UK GDPR adequacy decision under EU GDPR Art. 45.
- **Auth & API:** Map My Tracks API v3 uses official OAuth 2.0 Authorization Code flow (superseding the older v1 username/password upload flow) with strict single-use refresh token rotation (`zero grace`).
- **Pre-launch notes:** Owner requests API v3 OAuth client credentials with redirect URI `https://krok-1d60a.web.app/connect/mapmytracks/callback`, verifies live `redirect_uri` vs `redirect_url` query parameter spelling against Map My Tracks' OAuth endpoint, confirms brand logo/attribution rules, and approves draft Privacy Policy / DPIA wording before flipping `MMT_ENABLED=true`.

## Log
- 14 Dec 2026: scope written. Auth & upload contract recorded from public API v3 docs (`github.com/MapMyTracks/api-v3`).
- 16 Dec 2026: built behind `MMT_ENABLED=false` (`PR #282`, plan in `plans/map-my-tracks.md`). Verified API v3 OAuth 2.0 + `POST /api3/uploadActivity` (`41` distinct `activity_type` values; zero-grace single-use refresh serialization under KMS key `mmt-token` and isolated SA `krok-mmt-push`). Still waiting for owner API credential request and branding check (`LAUNCH_CHECKLIST.md`).
