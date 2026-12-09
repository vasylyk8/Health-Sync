# KROK Privacy Policy (DRAFT – needs legal review before launch)

_Last updated: 9 December 2026. Controller: 2ndOp Inc · support@2ndopinions.ai._

## What KROK does
KROK copies your **workouts** from Apple Health, with their detailed measurements and GPS routes, plus **daily and hourly summaries** (sleep, heart rate, steps and similar), to our servers, so that the AI assistants **you** connect (Anthropic's Claude and/or OpenAI's ChatGPT) can answer questions about your training and recovery. If you choose, KROK can also share further groups of Apple Health data (see "Additional data groups").

## What we collect
- **Workouts** you allow in Apple Health: type, time, duration, energy, distance, heart rate and the other measurements recorded during the workout (for example speed, power, cadence), how they changed over the workout, and the plan the workout was run from, if any.
- **Location:** the **GPS route** of outdoor workouts (latitude, longitude, altitude, speed). Routes can reveal where you live or work. By default, the tools your AI assistant uses hide the first and last 300 metres of each route; exact routes are only returned if you ask your assistant for them.
- **Daily and hourly summaries**: sleep, resting heart rate, heart rate variability, hourly heart rate and steps, activity totals, fitness trends, body measurements, and similar. All of your available history is copied.
- **Account identifiers:** an anonymous Firebase account ID is created on your phone. When you choose Sign in with Apple, Firebase links an Apple account identifier to that same account so you can authorize assistants and restore access. KROK does not request your name or email from Apple; Apple and Firebase may process identity-token claims under their own policies. Dedicated directory-review accounts use an email/password and synthetic data, not customer health data.
- **Technical and product-usage data:** crash reports; app version; whether onboarding steps, a sync and an assistant connection succeeded; coarse sync and tool-call duration; which assistant and KROK tool were used; and when those events occurred. These events are linked to the pseudonymous KROK account so we can measure the activation funnel and retention. The coarse topic of each assistant request (for example "sleep" or "workouts") is worked out from which KROK data the assistant read, never from the request itself, and the screens you view and your answers to in-app prompts are recorded the same way. They never contain Health values, workout counts or metadata, GPS routes, Health dates, tool arguments, free text, connector links, your email or your Apple identifier.
- **If you say yes to "Help us build a better KROK"** (optional; asked at sign-up and a few more times during your first month until you answer; change it any time in **••• menu → Settings**): a profile built from the Apple Health data KROK already stores: age, sex, height, weight and body-fat history, your sports and weekly training volume, running pace and heart rate, sleep, resting heart rate, heart rate variability, VO2 max, steps, the apps and device types that recorded your workouts, how you use KROK (when, which assistant, how often, and the topics you ask about), and the rough areas where you work out (squares of about five kilometres, plus squares of about one kilometre that we only look at where at least three people work out; the start and end of every route are always left out). Never your cycle data, nutrition entries or exact routes.
- **Notifications** (if you allow them): a push token for your phone and whether notifications are on (sync alerts, workout reminders and news about new KROK features). Workout reminders are created on your phone; no workout details are sent for them.

## Additional data groups (on by default, you choose)
These groups are read when you connect Apple Health, if you track them. Apple Health shows each type and lets you allow or deny it. You control each group in Apple Health (**Settings › Health › Data Access & Devices › KROK**): turn a type off there and KROK stops reading it. KROK has no separate per-group switch; to remove data already copied to our servers, use **••• menu → Delete All My Data** or email support@2ndopinions.ai.
- **Nutrition and alcohol:** logged food and drink with the nutrients and times, alcoholic drinks, blood alcohol content.
- **Menstrual cycle:** cycle tracking entries.
- **Profile:** date of birth, sex, wheelchair use and activity mode, used to interpret your numbers.
This is health data of a particularly sensitive kind. KROK describes it back to you through your assistant; it does not diagnose, and neither KROK nor the assistant gives medical advice.

We do **not** read clinical records or documents, reproductive and sexual-health data such as pregnancy or contraception, or ECG recordings. Glucose, insulin, blood pressure, heart alerts, lung function, mood, symptoms and medications are **no longer read**: earlier versions of KROK could read them, and data of those kinds already copied to our servers is being deleted.

If you enter an optional **expected finish time for a race**, it is stored with the race name and date, shared with the AI assistants you connect, and deleted with your account.

If you connect **Final Surge** (optional, from the KROK app): KROK stores the email and password you use for Final Surge, **encrypted** with a key kept in the EU that only KROK's plan-reading service can use, and uses them only to sign in to Final Surge and **read** your training calendar a few times a day: planned and completed workouts, with their dates, titles, descriptions, structured steps (for example intervals with pace, heart-rate or power targets) and your coach's notes. KROK never changes anything in Final Surge. Once connected, the AI assistants you connect can read your plan when you ask them about it; disconnect Final Surge to stop that. Disconnecting Final Surge in the app deletes the stored login and every plan at once; deleting your account does too. Final Surge has not partnered with KROK on this connection.

## Why we use it (legal bases)
- To provide the service you asked for: storing your data so your connected assistants can read it (GDPR Art. 6(1)(b)).
- Health data is special-category data. We process it only with your **explicit consent** (GDPR Art. 9(2)(a)), given when you connect Apple Health (including the types you allow on Apple's permission sheet), and again, per assistant, when you connect Claude or ChatGPT. You can withdraw consent at any time by turning a type off in Apple Health, disconnecting, or deleting your data.
- "Help us build a better KROK": your **explicit consent** (GDPR Art. 6(1)(a) and Art. 9(2)(a)), to improve KROK and the insights it gives you. Turn it off any time in Settings; your profile is deleted at once.
- Notifications: sync alerts and workout reminders to provide the service you switched on (Art. 6(1)(b)); occasional news about new KROK features with your consent, which you give by turning on notifications (the prompt says so). One switch in Settings turns all notifications off.
- Crash and usage diagnostics: our legitimate interest in understanding and improving whether the service works (Art. 6(1)(f)). These never contain health data and are not used for advertising or tracking across apps or websites.

## Who receives it
- **Google Cloud / Firebase** (our processor) stores your health data **in the EU (Belgium)**. Your account identifiers are processed by Firebase Authentication, which may process them in the United States (EU Standard Contractual Clauses).
- **The AI assistant you connect: Anthropic (Claude) or OpenAI (ChatGPT).** Nothing is shared with either company until you tap **Allow** on the consent screen in the KROK app, which names the company and lists the data. After that, the assistant can read your workouts (with their measurements), GPS routes (first and last 300 m hidden unless you ask for the exact route), daily and hourly summaries, race goals, and the additional data groups you allowed in Apple Health. It reads only the parts it needs to answer a question you ask, and only while connected. Both companies commit in their privacy policies to protections equal to KROK's: they keep personal data secure, do not sell it, and let you access and delete it. Depending on your settings with them, they may use your conversations to improve their models; you can turn this off in their settings. See [Anthropic's privacy policy](https://www.anthropic.com/legal/privacy) and [OpenAI's privacy policy](https://openai.com/policies/privacy-policy/). Disconnect in the KROK app at any time to stop access immediately; copies the assistant already received stay with that company and can be deleted there.
- **The KROK team**, if you said yes to "Help us build a better KROK", to improve KROK and the insights it gives you. Never for advertising or marketing, and never sold.
- AI tools our team uses to analyse this data, under data processing agreements; they may not use it for anything else.
- **Final Surge**, if you connect it: KROK signs in to your own Final Surge account with the login you gave and only reads your training calendar. Final Surge's own privacy policy covers what it holds.
- **Apple and Google (Firebase Cloud Messaging)** deliver notifications. Notification text never contains your health data.
- We never sell your data or use it for advertising. Apart from the recipients listed above, we share it with no one.

## How long we keep it
Until you delete it (••• menu → Delete All My Data, completed within 24 hours), or automatically **one year after your last sync**. Product events and access logs (which tool was used and when, no health values or arguments) are kept for 90 days. One-time funnel milestones are deleted with the account. Daily analytics rollups contain aggregate counts and durations without account identifiers. If you said yes to "Help us build a better KROK", your profile is kept while it is on (rebuilt daily) and deleted when you turn it off or delete your account; your consent answers are kept until your account is deleted. Our team's access to individual profiles is logged (which profile and when, no health data) and the log is kept for one year.

## Your rights
You can access, correct, export or delete your data, withdraw consent, and complain to your data protection authority. The easiest way to delete your server data is in the app. For anything else, email support@2ndopinions.ai.

## Security
Encryption in transit and at rest, per-assistant private links that can be revoked, strict access controls, and no health data or locations in logs. Anyone who has your private link can read your data through it, so treat it like a password and disconnect the assistant if it is exposed.

## Public assistant connections
Public MCP connections use Sign in with Apple and a read-only authorization page identifying the assistant and requested permissions. Access credentials expire after 15 minutes; rotating refresh credentials keep an approved connection working for up to 30 days before you authorize it again. We store hashes of these credentials and the associated permission grant. Disconnecting an assistant invalidates its OAuth grants immediately. Deleting your account removes its grants and credentials as well as its health data.

Detailed sensitive health events and personal profile details require separate requested permissions in addition to the data groups you enabled in KROK. Exact route endpoints require a separate, unchecked-by-default consent option as well as an explicit tool request. Existing private-link connections remain supported; they do not gain the scope restrictions of OAuth, so disconnect them if you no longer use them. Deleting your server data does not delete copies already received by an assistant.

## Children
KROK is not intended for children under 16.

## Changes
We'll notify you in the app of material changes.
