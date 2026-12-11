# Sign in with Apple drop-off: investigation (11 Dec 2026)

Question: why do 18 of the 47 installs that connected Apple Health (30 Nov – 11 Dec 2026) not link Sign in with Apple, and is another login method justified?

**Short answer: most of the 18 are not drop-offs.** At least 8, probably about 13, are people who already had a KROK account (a reinstall or a new phone). They signed in with Apple, got their old account back, and the funnel counted that install as "did not link Apple". The real number of people who saw the Apple page and left is about 5 (6 at most) out of 47, all of them installed between 30 Nov and 7 Dec on older app versions. Since 8 Dec, 19 installs reached the Apple page and all 19 either signed in (11) or got their existing account back (8). **There is no evidence for a different login method.** Don't change the page yet. Correct the count and add sign-in outcome tracking first.

All numbers are installs, UTC, from KROK Analytics (data fresh as of 11 Dec 2026 21:07 UTC), internal accounts excluded. With fewer than 50 people, every rate here is an anecdote.

## 1. Where the 18 leave

### 1a. Everyone in the 47 reached the Apple page (hypothesis 2 is wrong)

The app sends `health_connected` immediately before it slides to page 2 (`AppModel.connectHealth`: report, then `phase = .account`). For app versions before 1.1 the server counts the Health step as reached when the first batch synced, and syncing only starts on page 2. So `health_connected` (47) is the same as "reached the Apple page". Nobody in the 18 was lost on the Health sheet or before page 2. That loss is the separate 57 → 47 step.

### 1b. Restored installs are counted as Apple-page drop-offs

When someone who already has a KROK account installs again and signs in with Apple on page 2, the app reports `account_restored` from the temporary install account, deletes it and switches to the existing account (`FirebaseBackend.linkAppleAccount`). The temporary account never gets `appleLinkedAt`. In `rollup.ts` it is counted as health connected, not Apple linked, plus `restored`. The funnel shows `restored_existing_account` on a separate line, but the `apple_linked` step leaves these installs out. Each one therefore looks like a drop-off.

| First-open days (UTC) | Reached Apple page | Apple linked (new) | Restored existing account | Unexplained gap |
|---|---|---|---|---|
| 8 Dec | 6 | 3 | 3 | **0** |
| 9 Dec | 7 | 3 | 4 | **0** |
| 10–11 Dec | 6 | 5 | 1 | **0** |
| **8–11 Dec** | **19** | **11** | **8** | **0** |
| 30 Nov – 7 Dec | 28 | 18 | 0 | **10** |
| **Whole period** | **47** | **29** | **8** | **10** |

### 1c. The 10 earlier gaps are probably half restores as well

- Every install in the 30 Nov – 7 Dec gap reports app version "1.0" (29 installs; 14 of the period's installs are channel "unknown", meaning old builds). Old builds do not send `account_restored`. A restore on those builds deleted the temporary account without flagging it. The server then added its share (health connected, no Apple link, not flagged) to the numbers when it was deleted, so a restore looks exactly like a drop-off.
- Supporting evidence: the stored-data snapshot (`data_integrity`, 11 Dec) shows **only 5 non-internal accounts holding Health data that never became a person**, and that figure covers all time, not only this period. 27 of the 28 page-2 arrivals in that window synced data. An install that leaves on page 2 keeps its anonymous account and its data. Nothing deletes it before one year, and the app has no delete option before sign-in. So at least 5 of the 10 accounts no longer exist. In this app, an onboarding account is only deleted on page 2 by a restore.
- Some of those restores may be the owner's own test reinstalls. Before 8 Dec, the app had no way to tell the server which account an install restored, so the owner's reinstalls could not be excluded. That changed in 9c68266, the build after 1.2.0.

**Best estimate of real Apple-page leavers: about 5 of 47 (around 10%), at most 6, all before 8 Dec, all on old app versions. Since 8 Dec: 0 of 19.**

### 1d. Splits (groups of 5 or more only)

| App version (first reported) | Opened | Reached Apple page | Linked (new) | Gap | Note |
|---|---|---|---|---|---|
| 1.0 | 29 | 28 | 18 | 10 | All 30 Nov – 7 Dec. Old builds, restores not flagged |
| 1.1.0 | 7 | 5 | 3 | 2 | |
| 1.2.0 | 11 | 10 | 4 | 6 | All 8–11 Dec. The gap is within the 8 restores of those days |
| 1.2.2 | 8 | 4 | 4 | 0 | |
| 1.2.3 | 2 | 0 | 0 | 0 | Group under 5 |

- **Channel**: App Store 42, unknown 14 (old builds), TestFlight 1. The funnel tool can't split steps by channel. The 30 Nov – 7 Dec window holds all 14 unknowns and 17 App Store installs.
- **Region**: not available in the funnel tool (stored only as the latest device fact per account). Not split.
- Restores are not split by app version (the tool returns null for that).

### 1e. Ruled out: the "Help us build a better KROK" card over page 2

In 1.2.0 and 1.2.1 (`b9dda5a`, until `fafa7d7` on 9 Dec), the insights consent card appeared as a sheet that couldn't be swiped away, on top of the Apple page and before sign-in, once insights went live on 8 Dec. It's a plausible cause of drop-off. The data doesn't show it: on 8–9 Dec, every page-2 gap equals that day's restores. Sample size: 13 installs. It is already fixed. From 1.2.2 the card comes after sign-in.

### 1f. What the data can and can't show

- **Can show:** how many installs reached page 2, linked, or restored, by first-open day and app version. It can also show how many anonymous accounts still hold data.
- **Can't show:** whether someone tapped the Apple button, whether Apple's sheet was cancelled or failed, why, how long they stayed on page 2, or whether they came back later. `screen_viewed: sign_in` exists since 1.2.0 (26 views), but it counts views, not installs. Those events are also deleted together with a restored temporary account. So hypotheses 1 (doesn't want an account) and 3 (sheet failed or cancelled) can't be told apart for the ~5 real leavers.
- Mapping version "1.0" to "flag not sent" is inferred from the code history, not read from the data.

### 1g. Something else noticed, outside this question

- **Page 1 may now be the bigger leak.** On 10 Dec, 3 of 8 installs never tapped Connect to Apple Health (5 of 12 for 10–11 Dec, and 11 Dec is not mature yet). Earlier it was 3 of 31. This is too few installs to judge. Watch it.
- **31% of installs since 8 Dec were restores** (8 of 26). Either existing users reinstall a lot (possibly linked to the 44% sync success rate) or the owner's own App Store reinstalls are in the numbers. Not investigated further.

## 2. Walkthrough: page 1 → page 2 as a new user

Code: `ios/HealthSync/Views/OnboardingView.swift`, `AppleAccountView.swift`, `Support/AppleSignIn.swift`, `App/AppModel.swift` (`connectHealth`, `linkAppleAccount`), `Backend/FirebaseBackend.swift` (`linkAppleAccount`), `Support/Copy.swift`.

**Page 1.** "Your Apple Health, meet your AI." with scrolling example questions and a "Connect to Apple Health" button. Below it there's a small reviewer sign-in link.
1. Not tapping Connect. Nothing explains what happens next or that a sign-in follows.
2. Apple Health permission sheet. If it stalls, a hint appears. On error: a "Something went wrong" alert that includes a technical code (for example "(health-permission: com.apple.healthkit 3)").
3. Anonymous sign-in and device registration (25-second timeouts each). If offline: "You appear to be offline…". If either step fails, the person stays on page 1.

**Page 2 (sync already running behind it).** A check mark "Connected" appears. The text slides, and "Apple Health connected" shows for 3 seconds, then fades.
- Headline: **"Keep your data yours."** Body: **"An account is needed to connect with AI. You can delete it and your data anytime."**
- One button: Apple's **Sign in with Apple**. There is **no skip, no back, no menu and no help**. The page shows no sync progress either. Nothing on the page says what "connect with AI" means (ChatGPT or Claude), and nothing says KROK gets no name or email from Apple, even though that's true: the app asks Apple for no name or email, and the privacy policy says so.
4. **Leaving the app on page 2.** The app reopens on page 2. The Health data keeps uploading to an anonymous account the person can't see or delete from the app, because there's no menu before sign-in. It is deleted after one year without a sync (privacy policy). Today that affects up to 5 accounts. It's legal under the policy, but it doesn't fit the page's headline well.
5. **Cancelling Apple's sheet.** Nothing happens. The page stays as it was, with no message, and the button works again.
6. **Apple's sheet failing** (for example no Apple Account signed in on the phone, or a restricted or managed account): the app shows Apple's raw error text in a "Something went wrong" alert, with no next step. The exact message and system behaviour with no Apple Account signed in were **not tested**. iOS may first show its own "sign in to your Apple Account in Settings" prompt.
7. **The KROK server rejecting the sign-in** (network or server). The person sees a friendly message plus "(sign-in: domain code)", and the button works again.
8. **Restore** (the Apple ID already has a KROK account): the button shows "Signing in…" while the temporary account is deleted and the app switches. On success, the person lands on Home with their existing account. The sync then starts again or resumes. If it fails after the temporary account was deleted, the person sees an error and the next try starts a new anonymous account. That's rare and unmeasured.

**After sign-in:** Home, then the "Help us build a better KROK" card, then the notifications card. An assistant can only be connected after this.

## 3. Tracking gaps and the smallest fix

The privacy policy already covers this ("whether setup steps… worked… the screens you view and your answers to in-app prompts"). All proposals use fixed values and counts only: no free text, no Apple identifiers, no health data. `docs/ANALYTICS.md` and `analytics/contract.ts` would need the new enum values. No policy change is needed.

| Gap | Smallest addition | Where |
|---|---|---|
| The funnel shows restores as Apple drop-offs | Funnel step "passed the Apple page" = Apple linked **or** restored. Keep `apple_linked` as it is | Server only (`rollup.ts`, `query.ts`) |
| "Reached the Apple page" is inferred | Store the first `screen_viewed: sign_in` as an install milestone `signInViewedAt` (no new app event) | Server only |
| Tapped / cancelled / failed / why | One event `sign_in_result`: `result` ∈ {`started`, `linked`, `restored`, `cancelled`, `failed`}; with `failed`, `errorKind` ∈ {`apple_unknown`, `apple_failed`, `apple_invalid_response`, `apple_not_handled`, `apple_not_interactive`, `network`, `server`, `other`} | App (next release) + server allowlist |
| Restored installs lose their events | Report restore-related events from the restored account, or keep the restore's counts in the held share (already done for milestones) | Server |
| Left on page 2 and came back later | Covered by `signInViewedAt` plus the existing `apple_linked` time. No new event | — |

## 4. Options, effort and risk

| Option | Effort | Risk | Evidence for it |
|---|---|---|---|
| **Correct the funnel count (restored = passed)** | ~1–2 h, server only, no screen change | Very low | Strong: this is where most of the "leak" comes from |
| Sign-in outcome tracking (`sign_in_result`) | ~half a day. Goes in the next iPhone release, batched with other changes | Low. No screen change | Needed to tell "didn't want to" from "couldn't" |
| Clearer page-2 wording (why an account; "KROK gets no name or email from Apple"; "ChatGPT or Claude next") | ~1 h + one ios-ci run + owner screenshot check | Low | Weak today (about 5 leavers, cause unknown). Cheap; do it once tracking shows cancels |
| Friendly message when Apple's sheet fails (instead of raw Apple text) | ~1 h, same release | Low | No data yet. A good-hygiene fix |
| Sign in later ("try first") | Days. Home and assistant setup must handle no account. The assistant connection page and the ChatGPT/Claude authorization need Apple sign-in anyway. More anonymous accounts holding health data with no delete option in the app | Medium | **None**: 0 of 19 leave since 8 Dec |
| Reorder (Apple first, then Health) | ~1 day + screenshots | Medium: an account before the value is shown usually converts worse. Restores would be detected before uploading again (a small gain) | None |
| Another login (email or Google) | Days to weeks: app, server, the web connection page and the assistant OAuth page. Email means a new data type in the privacy policy and DPIA, plus a lawyer's review. Google login falls under App Store guideline 4.8, so Sign in with Apple stays | Medium–high | **None**: no confirmed case of someone leaving for lack of an Apple ID |
| Reminder for people who stopped on page 2 | A local notification after N hours on page 2: ~half a day. Push isn't possible: no notification permission is asked before sign-in | Low–medium | Too few cases (~5) |

**Hypothesis 4 (another login method is not justified): agreed.** Every iPhone user has an Apple Account by default. The App Store would still require Sign in with Apple next to Google, and the assistant connection page also uses Apple. The data shows no one confirmed leaving because of Apple.

**Hypothesis 5 (assistant step, Claude):** this matches the brief. 27 of 29 linked (93%) connected an assistant. All usage is ChatGPT (352 calls, 0 Claude). That's a separate question, not covered here.

**In-app chat (later question).** An in-app chat would mean KROK sends people's health data to an AI provider itself. Today the person's own ChatGPT or Claude reads it. That makes KROK responsible for a new data flow: a processor agreement, privacy policy and DPIA changes with a lawyer's review, and Apple's rule on disclosing data sent to third-party AI. KROK would also pay per question (cost unknown until tested; the current budget is 100 USD a month). It would remove the "no ChatGPT plan with connectors" barrier. Worth a separate look only if the assistant step becomes the real leak, which it isn't today.

## 5. Recommended first move

**Don't change the sign-in page or add a login method.** First correct the funnel so a restored install counts as having passed the Apple page, and add `signInViewedAt` (server only, no app release, no screen change). Then put `sign_in_result` into the next iPhone release that's going out anyway.

**Status:** the count fix is on this branch (a new funnel step, `apple_page_passed` = Apple linked + restored, computed at query time so it also covers past days). It is live only after merge and deploy. `signInViewedAt` and `sign_in_result` are not built.

## 6. Cheap ways to confirm before building anything

1. **Already done (read-only):** recounted from 8 Dec with restores treated as passed: 0 of 19 lost.
2. **Two weeks of clean numbers** after the funnel fix. Decision rule: if 3 or more of the next ~30 page-2 arrivals leave without linking or restoring, look at `sign_in_result`. Mostly `cancelled` → wording test. Mostly `failed` → a fix based on the error kind. No `started` → the page doesn't persuade them.
3. **Optional owner check:** on a spare iPhone (or a test Apple Account) with no Apple Account signed in, see what happens on page 2. Only the owner can do this, and it isn't needed now.

## What was and wasn't checked

- **Checked in production (read-only analytics):** every number above.
- **Checked by reading code and git history:** the page 2 flow, restore handling, the 1.2.0 card placement, and which builds send the restore flag.
- **Not tested:** Apple's sheet behaviour with no Apple Account or a restricted one, any real-phone behaviour, and whether the owner's own reinstalls are among the restores.
