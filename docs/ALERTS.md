# Alert emails

Every alert email comes from **Google Cloud Alerting** and goes to `ALERT_EMAIL`. Each one means something is wrong
for real users or real data: forward it to an agent. Set up by `scripts/tasks/monitoring.sh` on every deploy.

GitHub's own "Run failed" emails are not alerts: most are checks failing on a branch while an agent is still working.
The owner switches them off (github.com → Settings → Notifications → Actions). The GitHub checks that matter reach
the owner through "A KROK check failed" instead (`.github/workflows/check-alerts.yml`).

| Email | Sent when | What an agent does |
|---|---|---|
| Health Sync is down | The server's health page stops answering (uptime check, every 5 minutes) | Check the latest deploy and the server logs |
| People can't sign in to connect an assistant | The sign-in service failed 2 or more times in 10 minutes (HTTP 5xx) | `oauth-diag` task via `bootstrap` |
| Assistants can't read KROK data | The AI connector failed 3 or more times in 10 minutes (HTTP 5xx) | `mcp-probe` workflow, server logs |
| Uploads being rejected | More than 20 phone upload batches rejected in 10 minutes: data may be lost | `rejected-batches` task |
| A server ran out of memory | Any server was killed for running out of memory | `memory-diag` (crashes by service); raise that function's memory |
| Analytics numbers need attention | The analytics job found lost records, missing uploads, accounts past their deletion date, impossible numbers, or could not run | `data-health` task |
| KROK spending needs attention | 50/80/100% of the 100 USD monthly budget, a month-end forecast over budget, a day costing twice the usual, or cost data stopped | `cost-check` task, `docs/COSTS.md` |
| Final Surge sync needs attention | More than 2 Final Surge problems in 10 minutes (its unofficial API changed, or the login key broke) | `docs/FINAL_SURGE.md` |
| Concept2 sync needs attention | More than 2 Concept2 problems in 10 minutes (API changed, token key or sync identity broke, or queueing failed) | `docs/integrations/plans/concept2.md` |
| Airthings sync needs attention | More than 2 Airthings problems in 10 minutes (API changed, credentials key broke, or repeated sync failure) | `docs/integrations/plans/airthings.md` |
| Google Health sync needs attention | More than 2 Google Health problems in 10 minutes (API changed, token key broke, or repeated sync failure) | `docs/integrations/plans/google-health.md` |
| Lyfta sync needs attention | More than 2 Lyfta problems in 10 minutes (API changed, token key broke, or repeated sync failure) | `docs/integrations/plans/lyfta.md` |
| Withings sync needs attention | More than 2 Withings problems in 10 minutes (API changed, token key or sync identity broke, or queueing/revoke failed) | `docs/integrations/plans/withings.md` |
| Wahoo sync needs attention | More than 2 Wahoo problems in 10 minutes (API changed, token key or sync identity broke, or queueing/revoke failed) | `docs/integrations/plans/wahoo.md` |
| Suunto sync needs attention | More than 2 Suunto problems in 10 minutes (API changed, token/APIM key or sync identity broke, missing secret, or queueing/revoke failed) | `docs/integrations/plans/suunto.md` |
| Garmin export import needs attention | More than 2 Garmin problems in 10 minutes (unexpected server ingest or purge failure) | `docs/integrations/plans/garmin-export-zip.md` |
| Strava push needs attention | More than 2 Strava problems in 10 minutes (only while people use the Strava pilot) | `docs/STRAVA.md` |
| Polar sync needs attention | More than 2 Polar problems in 10 minutes (API changed, token key/identity broken, secret missing, or queueing failed) | `docs/integrations/plans/polar.md` |
| Nolio push needs attention | More than 2 Nolio problems in 10 minutes (API changed, token key/identity broken, secret missing, or repeated delivery_unknown) | `docs/integrations/plans/nolio.md` |
| Train xHale push needs attention | More than 2 Train xHale problems in 10 minutes (API changed, token key/identity broken, secret missing, or repeated delivery_unknown) | `docs/integrations/plans/xhale.md` |
| Map My Tracks push needs attention | More than 2 Map My Tracks problems in 10 minutes (API changed, token key/identity broken, secret missing, or repeated delivery_unknown) | `docs/integrations/plans/map-my-tracks.md` |
| MapMyFitness push needs attention | More than 2 MapMyFitness problems in 10 minutes (API changed, token key/identity broken, secret missing, or repeated delivery_unknown) | `docs/integrations/plans/mapmyfitness.md` |
| A KROK check failed | A server deploy from `main` failed (a failed iPhone check, `ios-ci`, is not emailed: the agent that merged re-runs or fixes it); the post-deploy sign-in check (`reviewer-provision`) failed; or a scheduled check failed: hourly connector check, nightly daily-metrics check, weekly AI-answer evals, weekly usage cross-check. The email names the check and links the run. | Open the run, fix or re-run |

`alert-diag` (via `bootstrap`) prints how often each alert would have fired over the last 7 days. `check-alert-test` sends one test "A KROK check failed" email.

Removed: "Server errors" (any 10 error lines in 10 minutes). It said nothing about what broke and missed the
2026-12-12 sign-in outage; the specific alerts above replace it.
