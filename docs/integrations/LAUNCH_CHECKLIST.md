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
