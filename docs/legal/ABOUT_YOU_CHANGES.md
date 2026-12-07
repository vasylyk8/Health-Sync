# Proposed privacy changes: "About you", device facts, telemetry (DRAFT for legal review)

Status: **not published.** The server side is built but nothing collects these fields until the iPhone release that adds the screens. Publish the updated policy and App Store privacy label together with that release, after legal review.

## Decisions for counsel
1. **Crash reports default:** opt-in (off until the user turns it on), or on with an easy switch-off in the ••• menu. The app is built so this is one setting. Google Analytics for Firebase is removed entirely.
2. **About you legal basis:** proposed GDPR Art. 6(1)(a) consent (saving the answers is the consent; removable at any time). Confirm the answers are not special-category data (sport and goal choices only, no health conditions).
3. **Device facts legal basis:** proposed Art. 6(1)(f) legitimate interest, with the balancing notes below and a way to object. Confirm whether reading the locale and iOS version on the phone needs consent under ePrivacy/PECR rules where users live.
4. **Apple:** confirm the App Store privacy label changes below.

## Proposed policy text changes (`docs/legal/PRIVACY_POLICY.md` and `firebase/hosting/privacy.html`)

**What we collect, add:**
- **About you (optional):** if you choose, your main sport and goal, picked from a fixed list. Saving them is your consent; you can change or remove them at any time in the app (••• menu → About you). They are used only to understand, in group totals, who uses KROK. They are not shared with the AI assistants you connect.
- **Device facts:** the region of your phone's language and region setting (we keep only a broad area: EU/EEA, UK, North America or other, not your country, and not your location) and your iOS version. Only the latest values are kept.

**Technical and product-usage data, replace "crash reports;" with:** "crash reports, only if you allow them (••• menu → Share crash reports);". Remove any mention of Google Analytics.

**Why we use it, add:**
- About you: your consent (GDPR Art. 6(1)(a)). Withdraw it by removing your answers in the app.
- Device facts: our legitimate interest in deciding which iOS versions and regions to support (Art. 6(1)(f)). You can object by emailing support@2ndopinions.ai.

**Who receives it, replace the last line with:** "We never sell your data or use it for advertising, and we share it with no one beyond the providers and assistants listed above."

**How long we keep it, add:** "About you answers and device facts are kept on your account until you remove them or delete your data. Monthly reports contain only group totals of at least 5 people, with smaller numbers hidden, and no account identifiers."

## DPIA additions (`docs/legal/DPIA.md`)
- **Profile answers** (sport, goal): fixed choices only, optional, consent recorded with notice version and time, removable, deleted with the account, not shared with assistants.
- **Device facts:** region bucket (4 values, country discarded on arrival) and iOS major version, latest value only.
  - Necessity: iOS version decides which versions to support and test; region decides language, support hours and pricing work.
  - Balancing: coarse, not location, no device model or identifier, no history.
- **Monthly reports:** one-way tables, counts 1–4 hidden plus a second hidden cell where one would be recoverable, tables withheld when everyone is in one group, fixed months never rewritten, sensitive-revealing tools excluded. Risk: change between months when one known person leaves; accepted as low given the coarse tables.
- **Telemetry:** Google Analytics removed; Crashlytics only per the user's choice.

## App Store privacy label (`docs/APP_STORE.md`)
- **Remove:** the rows that came from Google Analytics for Firebase (device/installation ID and coarse location from IP, if only Analytics produced them).
- **Add:** Health & Fitness → Fitness (sport and goal answers): Linked to you, purpose Analytics.
- **Coarse location:** region comes from a language and region setting, not from location. Confirm with counsel whether Apple's definition requires declaring it.
- **Crash data:** stays declared, as it is still collected when the user allows it.
