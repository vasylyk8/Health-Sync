# KROK — Apple Health & Training Analytics

Query your synced Apple Health workouts, server-computed splits, heart-rate drift, sleep, HRV, and training load directly in Google Antigravity over read-only OAuth 2.0.

## What KROK provides

- **Workouts & exact server calculations:** List workouts across Apple Health and connected training services (`get_workouts`, `get_workout`), and inspect exact moving-time pace splits (`workout_splits`), 5-zone heart-rate breakdown (`workout_hr_zones`), aerobic decoupling / heart-rate drift (`workout_hr_drift`), best efforts (`workout_best_efforts`), elevation gain/loss (`workout_elevation`), downsampled or paged streams (`get_workout_series`), and privacy-trimmed GPS routes (`get_workout_route`).
- **Recovery & training load:** Compare sleep stages, HRV, resting heart rate, breathing rate, SpO2, and wrist temperature against your personal baseline (`get_recovery`), track 42-day fitness / 7-day fatigue / form (`get_training_load`), and summarize daily, weekly, or monthly trends (`get_daily_context`, `get_hourly_series`).
- **Training plans & race readiness:** Read synced training calendars (`get_planned_workouts`), compare planned vs actual workouts and structured intervals (`compare_plan_to_actual`, `compare_workout_intervals`), check self-set race goals (`get_race_goal`), and assess marathon goal readiness (`assess_race_readiness`).
- **Opt-in nutrition, profile & account:** Inspect timed nutrition logs (`get_nutrition_log`), age/sex profile (`get_profile`) when enabled in the KROK iPhone app, and your connected account identifier (`get_account`).

## Prerequisites

1. Install the free **KROK** iPhone companion app from the [App Store](https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913).
2. Connect Apple Health inside KROK and wait for your workouts and daily history to sync.
3. Complete **Sign in with Apple** inside the KROK app so your synced data is linked to your Apple Account.

## Authentication

This plugin connects to KROK's hosted Streamable HTTP MCP endpoint (`https://krok-1d60a.firebaseapp.com/mcp`) using **OAuth 2.0 with PKCE (S256)** and Dynamic Client Registration.

- When Antigravity connects, your browser opens KROK's consent page (`https://krok-1d60a.firebaseapp.com/connect`).
- Sign in with the **same Apple Account** you used in the KROK iPhone app and click **Allow access**.
- You can disconnect Antigravity at any time from **Connections → Antigravity → Disconnect Antigravity** in the KROK iPhone app, or disable/uninstall the plugin in Antigravity.

## Example prompts

- *"What were my kilometre splits and heart-rate drift in my latest run?"*
- *"Compare my sleep, HRV, and resting heart rate this week against my baseline."*
- *"Summarize my training load and workouts from the last 14 days."*

## Privacy & safety

- **EU-hosted:** Your synced KROK health data is stored on Google Cloud servers in the EU (`europe-west1` / `eur3`).
- **Read-only:** KROK never modifies Apple Health.
- **Route privacy:** GPS routes hide the first and last 300 m by default unless you explicitly ask for exact start and end coordinates.
- **Not a medical device:** KROK describes recorded measurements and trends only and does not diagnose conditions or provide medical advice.

## Links & support

- [Setup guide](https://krok-1d60a.web.app/setup)
- [Privacy Policy](https://krok-1d60a.web.app/privacy)
- [Terms of Service](https://krok-1d60a.web.app/terms)
- [Support](https://krok-1d60a.web.app/support) · `support@2ndopinions.ai`
