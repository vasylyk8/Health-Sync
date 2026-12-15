# Apple HealthKit sharing assessment (DRAFT)

Apple's rules (App Store Review Guideline 5.1.3 and the HealthKit privacy documentation) allow HealthKit data to be used to provide health/fitness services to the user, and shared with third parties only with the user's permission, for health or fitness purposes. It may never be used for advertising or data mining, or sold.

**How KROK is designed to fit:**
- The **service** is health and fitness management. Users ask questions about their own workouts (pace, heart rate zones, routes, training load and recovery), and get answers based on their own data. The app, its screens, its listing and the review notes all describe exactly this.
- **The third party is chosen by the user**, named on a consent screen ("Anthropic processes this data under its own terms"), and only receives data when the user asks it a question.
- **No advertising, selling or data mining.** Product analytics never include health data. The one exception is optional: people who say yes to "Help us build a better KROK" share a profile with the KROK team (including the rough areas where they work out: about 5 km squares, and about 1 km squares only where at least three people work out) to improve KROK and the insights it gives them (5.1.3(i): improving health management, with permission). It is never used for advertising or marketing, is off by default, and is deleted when turned off. Feature news never uses health data to pick recipients.
- **Read-only.** Nothing is written to HealthKit. HealthKit data is not stored in iCloud. Data read directly from optional connected services (such as Polar) is stored in its own area, credited to that service, and never written to or merged with HealthKit data.
- **Scoped and opt-in.** Workouts (with routes and measurements) and daily/hourly fitness and recovery metrics are read by default. Additional groups (nutrition, cycle, profile) are separate switches that start on; Apple Health's permission sheet lists each type and the user can deny any, and each group can be switched off in the app. Each type is read only because a feature uses it (for example nutrition and recovery). Clinical records, glucose, insulin, blood pressure, heart alerts, symptoms, mood, medications, sexual-health data and questionnaires are not requested.
- **Controls:** disconnect per assistant; delete all data; automatic deletion after a year of inactivity.

- **Sensitive data:** assistants are instructed to describe the data and trends only, never to diagnose or to advise on medication or dosing, and KROK states it is not a medical device.

**Residual risk (owner-accepted):** App Review may consider a general-purpose AI assistant not to be a "health or fitness service". If rejected, the likely remedies are to (a) emphasize the health-coaching use case in the app, (b) add in-app explanations of example health questions, or (c) request a call with App Review. Only review can settle this.
