# Draft for legal review: "Help us build a better KROK", notifications and analytics changes

Status: **approved by the owner's lawyer (7 December 2026), with the recommendations below on the open questions.** Policy pages updated. The iPhone release with the screens was approved; "Help us build a better KROK" was switched on for everyone on 8 December 2026 (notifications: `PUSH_ENABLED` still off).

Previous status: draft, not published. Nothing here is live. The server features are switched off (`INSIGHTS_ENABLED`, `PUSH_ENABLED`) and the iPhone screens are not released. After approval: update `PRIVACY_POLICY.md`, `privacy.html`, `DPIA.md`, `HEALTHKIT_SHARING.md` and `APP_STORE.md`, then release the app and switch the features on.

## Decision, 9 December 2026: onboarding order, asking up to four times, rough workout areas

The owner decided these without going back to the lawyer (the owner asked Claude to draft the changes).
- **Order:** Apple Health → Sign in with Apple → "Help us build a better KROK" → notifications.
- **Asking:** at sign-up, then after each "Not now" on the first app open from day 7, 14 and 30 after sign-up, at least a week apart; never after the fourth "Not now" or after turning it off. Settings keeps the switch. Previously: once, and once more after 30 days. Privacy policy wording updated ("asked at sign-up and a few more times during your first month").
- **Rough workout areas (notice version 2026-12-09):** the profile now includes the rough areas where people work out, for product decisions. The first and last 500 m of every route are removed and routes under 1 km ignored, last 12 months. Per person: squares of about 5 km (0.05°, ~5.5 × 4 km in Toronto) in their profile. For everyone together: squares of about 1 km (0.01°), shown only where at least 3 different people worked out. Never exact routes, points or times. (Revised the same day from group-only 1 km/10 km squares with a minimum of 5 people; the owner chose per-person 5 km and groups of 3, keeping the in-app wording.) The "What's included" list names it; the title, text and buttons are unchanged. A yes to the older notice (2026-12) does not cover areas: those people are shown the updated notice once; "Not now" keeps their earlier yes without areas.
- **Purpose wording** broadened to "to improve KROK and the insights it gives you".
- **Owner action:** App Store privacy label, Location → Precise Location: add the purpose "Analytics".
- **Risk noted to the owner:** asking four times in a month and adding location are both steps beyond what the lawyer reviewed; the wording stays explicit about areas so the consent remains specific (a vaguer notice would not cover location).

## Decision, 8 December 2026: one notifications choice

The owner asked for feature news to be part of the single notifications opt-in instead of a separate box, and asked for a decision without going back to the lawyer. Decided: allowed, with these conditions.
- The prompt names all three kinds, news included ("…and when we add something new"), before Apple's permission prompt: explicit consent language for Apple Guideline 4.5.4.
- News is only about KROK's own features: no offers, prices or third parties, and at most about once a month.
- One switch in Settings turns all notifications off (withdrawal as easy as consent).
- Residual risk: an EU regulator could see bundling promotional messages with service alerts as consent that is not freely given (GDPR Art. 7(4)). Judged low because the messages are about the service the person uses, are rare, and are easy to stop. If challenged: restore a separate news switch in Settings.

## 1. The consent screen (shown once at sign-up; once to existing users)

Placed after the Apple Health permission and before Sign in with Apple. Existing users see it once on Home. Neither button is pre-selected; "Not now" is equally easy.

> **Help us build a better KROK**
> Share your Apple Health data with our team to help us improve the insights KROK gives you. Turn it off anytime.
> What's included ›
> **[Sure, count me in]**   Not now

"What's included" opens:

- Age, sex, height, weight and body measurements
- Your sports and training volume
- Sleep, heart rate, HRV, VO2 max, steps
- Apps and devices connected to Apple Health
- How you use KROK, including the topics you ask about (never your questions)
- Not your cycle data or exact routes
- Kept while this is on; deleted when you turn it off

"Not now" asks again once after 30 days, then never. It can be turned on or off any time in Settings (••• menu). Every answer is logged with the notice version and time.

## 2. Privacy policy changes

**What we collect**, add:
- **If you say yes to "Help us build a better KROK":** a profile built from the Health data KROK already stores: age, sex, height, weight and body-fat history, sports and weekly training volume, running pace and heart rate, sleep, resting heart rate, HRV, VO2 max, steps, the apps and device types that recorded your workouts, and how you use KROK (when you use it, which assistant, how often, and the topics of questions, worked out from which data the assistant read, never the question text). Never cycle data, exact routes or nutrition.
- **Notifications** (if you allow them): a push token and your choices for sync alerts, workout reminders and feature news.
- **Question topics** for everyone: the coarse topic of each assistant request (for example "sleep" or "workouts"), used only in totals unless you said yes above.

**Why we use it (legal bases)**, add:
- "Help us build a better KROK": your **explicit consent** (GDPR Art. 6(1)(a) and Art. 9(2)(a)), to improve the insights KROK gives you. Withdraw any time in Settings; the profile is deleted at once.
- Feature news notifications: your consent (separate box, unticked). Sync alerts and workout reminders: to provide the service you switched on (Art. 6(1)(b)).

**Who receives it**, add:
- **The KROK team**, to improve KROK's insights. Never for advertising, never sold.
- **AI tools our team uses to analyse this data, under data processing agreements; they may not use it for anything else.**
- **Apple and Google (Firebase Cloud Messaging)** deliver notifications; notification text never contains your health data.

**Correct these sentences** (they would no longer be accurate):
- "We never sell your data, use it for advertising, or share it with anyone else." → "We never sell your data or use it for advertising. Apart from the recipients listed above, we share it with no one."
- "These [usage events] never contain Health values…" and "Crash and usage diagnostics… never contain health data" → keep for product events, add "except the opt-in profile described above".
- Remove Google Analytics for Firebase (the app stops using it). Crashlytics: see open question 3.

**How long we keep it**, add: the profile while "Help us build a better KROK" is on (rebuilt daily, deleted when turned off or with the account); consent records until account deletion; a log of the team's access to individual profiles (which profile and when, no health data) for one year.

## 3. DPIA additions

- New processing: opt-in profile per person (fields in section 2), readable by the owner through the KROK Analytics connector, by a random label (not the account ID, name or email).
- Field-by-field reason: body and training fields show which sports, volumes and body types KROK must serve; recovery fields show which insights people can use; source apps and devices show which integrations matter; usage and topics show which questions KROK answers well or badly.
- Safeguards: off by default; explicit consent with a versioned notice; separate news opt-in; deletion at withdrawal; internal accounts excluded; no cycle, route or nutrition data; access logged for one year; the connector link rotated before switch-on; profile reads only through AI tools under a data processing agreement (owner on a Claude Team or Enterprise plan).
- Residual risks: re-identification from a detailed profile by the team itself (mitigated by labels, access logging and purpose limitation); a profile reaching an AI tool's provider (mitigated by the processing agreement).

## 4. App Store privacy label changes

- Remove: Location → Coarse Location (Firebase Analytics); Identifiers → Device ID if Firebase Analytics was its only use.
- Health & Fitness → Health and Fitness: add purpose **Product Personalization / Analytics** (decide which Apple category best fits "improve KROK's insights"), linked to user.
- Usage Data → Product Interaction: still Analytics; now includes question topics and screens.
- Identifiers → Device ID / push token: App Functionality (notifications).
- Still "Used to track you: No".

## 5. App Review notes (for the release)

"KROK asks users (once, optional, with equal 'Not now') whether to share their Apple Health data with the KROK team to improve the insights KROK gives them (Guideline 5.1.3: improving health management, with permission). It is never used for advertising or sold. Off by default; can be turned off in Settings, which deletes the data. Notifications: sync alerts and workout reminders the user switches on; feature news only with a separate opt-in (4.5.4), with an opt-out in Settings. These features are switched on from the server after approval of this build."

## 6. Open questions for the lawyer (decided: 1 add a privacy-policy link on "What's included"; 2 proceed, never use profiles for marketing or targeting news; 3 crash reports on by default with an off switch; 4 no change; 5 yes)

1. Is one explicit-consent screen enough for both the improvement purpose and the team's AI-assisted analysis, given the policy lists the AI-tool recipient category but the screen does not?
2. Does Apple's restriction on HealthKit data ("not for marketing or data mining"; HealthKit data only for health and fitness services) allow team analysis of individual profiles for product improvement? We think yes with consent (5.1.3(i)), but this is the main App Review risk.
3. Crashlytics: keep it on by default under legitimate interest, or ask? The app keeps it off until you decide.
4. Is "sex" from Apple Health special-category data on its own, and is the age/sex pair acceptable in an individual profile?
5. Retention of consent records after withdrawal (until account deletion): sufficient as proof of consent?
