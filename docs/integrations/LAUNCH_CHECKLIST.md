# Integrations pre-launch checklist (owner testing pass)

Built integrations stay behind their feature flags (off by default) until the owner tests them all together once the builds are done. Each integration records its exact pre-launch taps here so nothing is forgotten.

## Concept2 Logbook (PR #243, flag `CONCEPT2_ENABLED=false`)
- [ ] Sign in to Concept2's API Key portal at https://log.concept2.com/developers/keys and register a read-only OAuth app with redirect URL `https://krok-1d60a.web.app/connect/concept2/callback`.
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `CONCEPT2_CLIENT_ID` and `CONCEPT2_CLIENT_SECRET`.
- [ ] Re-run the **deploy** workflow once so the server picks up the new secrets.
- [ ] On a real iPhone (TestFlight): open **Connections → Concept2 → Connect Concept2**, sign in with a real Concept2 Logbook account, confirm workouts import, and ask your AI about a session (splits, pace, stroke rate).
- [ ] Confirm disconnect removes all Concept2 workouts from KROK.
- [ ] Switch `CONCEPT2_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## Intervals.icu (PR #240, flag `INTERVALS_ENABLED=false`)
- See [`intervals-icu.md`](intervals-icu.md) (secrets, Require PKCE, and legal wording already done; reviewer sample plan and real-iPhone check pending for the end-of-build testing pass).

## Lyfta (PR #253, flag `LYFTA_ENABLED=false`)
- [ ] Register KROK's Lyfta OAuth client once via `POST https://api.lyftadev.com/v2/oauth/register` with redirect URL `https://krok-1d60a.web.app/connect/lyfta/callback`, scope `training:read`, and `token_endpoint_auth_method: "none"` (or `"client_secret_post"`).
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `LYFTA_CLIENT_ID` (and `LYFTA_CLIENT_SECRET` if issued).
- [ ] Re-run the **deploy** workflow once so the server picks up the new secrets.
- [ ] On a real iPhone (TestFlight): open **Connections → Lyfta → Connect Lyfta**, sign in with a real Lyfta account, confirm strength workouts import, and ask your AI about a session (sets, reps, weights, RIR, and Apple Watch overlap).
- [ ] Confirm disconnect removes all Lyfta workouts from KROK.
- [ ] Switch `LYFTA_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.

## Polar (PR #244, flag `POLAR_ENABLED=false`)
- [ ] Sign in to Polar AccessLink Admin at https://admin.polaraccesslink.com and create KROK's client with redirect URL `https://krok-1d60a.web.app/connect/polar/callback` and (for Live sync webhooks) webhook URL `https://krok-1d60a.web.app/connect/polar/webhook`.
- [ ] In GitHub → **Settings → Secrets and variables → Actions**, add `POLAR_CLIENT_ID` and `POLAR_CLIENT_SECRET` (plus optional `POLAR_V3_CLIENT_ID`, `POLAR_V3_CLIENT_SECRET`, and `POLAR_WEBHOOK_SECRET` if Polar issues separate v3/webhook credentials).
- [ ] Re-run the **deploy** workflow once so the server picks up the new secrets.
- [ ] On a real iPhone (TestFlight): open **Connections → Polar → Connect Polar**, complete both sign-ins (**Full history** + **Live sync**), confirm workouts, sleep, Nightly Recharge, and Cardio Load import, and ask your AI about a session.
- [ ] Confirm disconnect removes all Polar workouts and daily rows from KROK.
- [ ] Switch `POLAR_ENABLED=true` in `scripts/tasks/deploy.sh` when ready to launch to everyone.
