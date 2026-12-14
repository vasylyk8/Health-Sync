# Provider applications (Phase 1 of `KICKOFF.md`)

Every application and access request KROK needs, ready to send. The owner sends them from support@2ndopinions.ai (or fills in the provider's form while signed in as KROK). Claude sessions never send or submit anything.

Routes were checked on each provider's own site on 14 Dec 2026. Where a route was not found, the section says so. When a provider answers, record the answer in its scope file's Log and move its status (README §1).

**Fill in yourself (kept out of this public repo):** contact name, job title, postal address, and KROK's App Store link where a form asks for it. Never paste health data, tokens or passwords into any form.

## Checklist for the owner (most-wanted first)

| # | Provider | Where | What to do | Cost or account needed |
|---|---|---|---|---|
| 1 | Garmin (sent 14 Dec 2026) | [Starter request form](https://www.garmin.com/en-US/forms/StarterGarminConnectDeveloperAccess/) | Fill the form with §1 | None |
| 2 | WHOOP | [developer-dashboard.whoop.com/support](https://developer-dashboard.whoop.com/support) (sign in with a WHOOP account) | Ask the §2 question first; create the app only after a yes | A WHOOP device and membership (WHOOP requires one for every developer) |
| 3 | Oura | email api-support@ouraring.com | Send §3 | None |
| 4 | Suunto | [Become a Suunto Partner form](https://survey.alchemer.eu/s3/90553908/PARTNER-Become-a-Suunto-Partner) | Fill the form with §4 | None |
| 5 | Intervals.icu | email support@intervals.icu | Send §5 | None |
| 6 | Hevy | email pavel@hevyapp.com, then [developers.hevy.com/apps](https://developers.hevy.com/apps) | Send §6 first; create the OAuth app after a yes | Hevy Pro on KROK's Hevy account (needed to create an app) |
| 7 | Final Surge | email info@finalsurge.com | Send §7 | None |
| 8 | TrainingPeaks | [API request form](https://api.trainingpeaks.com/request-access) | Fill the form with §8 (they say they are not taking new partners right now but still accept the form) | None |
| 9 | Strava | Strava developer account | Send the question in `docs/STRAVA.md` if not sent yet; the capacity review only once about 8 athletes are connected | None |
| 10 | Amazfit (Zepp) | email developer@zepp.com | Send §10 | None |
| 11 | Wahoo | [developers.wahooligan.com/sso_login](https://developers.wahooligan.com/sso_login) → request a Cloud API app | Fill the request with §11 | A Wahoo account |
| 12 | Ultrahuman | [ultrahuman.com/partners](https://www.ultrahuman.com/partners) | Send §12 through the form | None |
| 13 | Runalyze | email api@runalyze.com | Send §13; attach the KROK icon | None |
| 14 | Concept2 | nothing to send | Reading needs no approval (see §14) | — |
| 15 | ROUVY | [ROUVY help desk request](https://support.rouvy.com/hc/en-us/requests/new) | Send §15 through the form | None |
| 16 | COROS | [COROS API application form](https://coros-teams.feishu.cn/share/base/form/shrcnLqSduZsaNhbvDJTO2x0Vlf) and email api@coros.com | Fill the form and send §16 | None |
| 17 | Komoot | [Komoot business contact form](https://support.komoot.com/hc/en-us/requests/new?ticket_form_id=1260809929829) | Send §17 | None |
| 18 | Workout destinations | see §18 | One message each | Some need a free account |

ChatGPT and Claude directory submissions are not in this list: they go out only when the owner names them (AGENTS.md red line).

## Shared text

**About KROK** (pasted into most applications):

> KROK is a free iPhone app made by 2ndOp Inc (Toronto, Canada). It keeps a private copy of a person's own Apple Health workouts and daily health summaries on our server in the EU (Google Cloud, Belgium), so that the AI assistant the person chooses (Anthropic's Claude, OpenAI's ChatGPT or Google's Gemini) can answer questions about their own training, such as "how did my long runs change this month?" or "did I sleep worse after hard sessions?".
>
> How the AI part works: the person connects their own assistant to KROK through KROK's consent screen, which names the AI company and lists the data. When they ask a question, the assistant asks KROK for the records it needs and KROK returns only those, labelled with their source. KROK does not train AI models and does not use anyone's data to train them. What the assistant receives is handled by that AI company under the person's own account with it; depending on the person's settings there, the company may use conversations to improve its models. KROK cannot control that, and our privacy policy says so plainly.
>
> What we promise for data from your service: read only what the person allows; store it separately from Apple Health data, labelled as yours, never merged into other totals; never sell it, never use it for advertising, never combine it across users for our own analytics or research; encrypt access tokens with a dedicated key in the EU; delete everything from your service when the person disconnects or deletes their KROK account, and stop at once when they revoke access on your side.
>
> Website and support: https://krok-1d60a.web.app/support · Privacy policy: https://krok-1d60a.web.app/privacy · Contact: support@2ndopinions.ai

**Sign-in return address** (for forms that ask for a redirect URI): `https://krok-1d60a.web.app/connect/<provider>/callback`, for example `https://krok-1d60a.web.app/connect/coros/callback`.

## 1. Garmin Connect

**Where:** [Starter request form](https://www.garmin.com/en-US/forms/StarterGarminConnectDeveloperAccess/). Starter is free: push delivery only, no historical data, limited users. Enterprise (history, unlimited users) is requested later through the developer portal, so the price question goes in the overview below.

**Fields:**
- Company name: 2ndOp Inc · Website: https://krok-1d60a.web.app/support · Privacy policy: https://krok-1d60a.web.app/privacy · Email: support@2ndopinions.ai
- Contact name, job title, address: fill in yourself.
- Primary business service: **Health & Activity Insights** · Industry: **Fitness & Wellness**
- APIs: tick **Activity API**, **Health API**, **Training API**. Leave Courses and Women's Health unticked (KROK's privacy policy rules out reproductive-health data).
- Connected users in 12 months: **0-100** · Contact with Garmin before: **No**

**Overview of your application:**
> KROK is a free iPhone app that lets a person ask the AI assistant they choose (Claude, ChatGPT or Gemini) about their own training. Today it mirrors the person's Apple Health data to our EU server. With Garmin Connect, a Garmin user would connect their account in KROK through Garmin's own OAuth consent page and choose what to share. We would receive activities (summaries and FIT files) and daily health data (sleep, HRV, stress, Body Battery, respiration, pulse oximetry, body composition) by push, store them separately and labelled as Garmin data, and let the person's own assistant read them when the person asks a question. With the Training API, the person could ask KROK to put a planned workout on their Garmin device. We do not request Women's Health data. The AI use is the core of the product, so we want to state it clearly and would welcome Garmin's written confirmation that it is acceptable. We would also like to know what Enterprise access (about a month of history) costs and what it requires.

**Business model:**
> KROK is free for users today, with no advertising and no sale of data. We may add an optional paid plan later; Garmin data would never be sold or used for advertising under any plan.

**Third parties that would process Garmin data:**
> 1. Google Cloud / Firebase (EU, Belgium): hosting, database and encryption keys (Cloud KMS). Our processor under its data processing terms.
> 2. The AI assistant the user connects: Anthropic (Claude), OpenAI (ChatGPT) or Google (Gemini). It receives only the records needed to answer that user's question, and only after the user connects it on KROK's consent screen. Each acts under its own agreement with the user, not as our processor.
> No other contractor, analytics or AI provider receives Garmin data. KROK does not train AI models, and Garmin data is excluded from our product analytics.

## 2. WHOOP

**Where:** WHOOP allows contact only through its Developer Dashboard and the Support page on developer.whoop.com (contacting staff any other way can get an app disabled). Every developer must own a WHOOP device with a membership, so ask the question first and buy only if the answer is yes.

**Why ask first:** WHOOP's API terms (effective 6 Oct 2026) bar using WHOOP data to create or improve any AI "model, application, or system", and bar exposing WHOOP data to third parties without the member's explicit opt-in. KROK's whole purpose is relaying data to the member's own assistant.

**Question (Support page):**
> Before we build: may a WHOOP member send their own WHOOP data to the AI assistant they choose through our app?
>
> [About KROK]
>
> With WHOOP, a member would connect through WHOOP's OAuth page (scopes read:recovery, read:cycles, read:workout, read:sleep, read:body_measurement; no profile). Their assistant would read recovery, sleep, strain and workouts only when the member asks a question, after an explicit opt-in on our consent screen that names the AI company. We never train or improve any model with WHOOP data. Is this allowed under §4.2 of the API terms? If it needs a written exception, what do you need from us? We'd start on the Sandbox tier.

**If yes:** create a Team and an App in the Dashboard (scopes above, redirect URI per "Shared text"), then save WHOOP's answer in the scope file.

## 3. Oura

**Where:** email api-support@ouraring.com (the contact in Oura's API and MCP Agreement).

**Why ask:** the agreement (effective 8 Jun 2026) says data used with a large language model may go only through Oura's own MCP server, and the API may not provide data to any AI model or platform. An app that passes data on to a third party is an "Aggregator" and needs a separate written agreement. KROK needs that written agreement or must not build.

**Subject:** Written permission for a user's own AI assistant to read their Oura data through KROK

> Hello Oura API team,
>
> [About KROK]
>
> We would like Oura members to connect Oura to KROK through Oura's OAuth page (scopes daily, heartrate, workout, session, spo2, tag, heart_health; no email or personal), so that the assistant the member chose can answer questions about their own sleep, readiness and activity alongside the workouts in Apple Health.
>
> We have read the API and MCP Agreement (8 Jun 2026). Section 3(d) routes large-language-model use through Oura's MCP server, and section 2(d) requires a separate written agreement for aggregators. Could Oura agree in writing that KROK may store a member's Oura data (as described above) and let that member's own assistant read it on their request? We would never train, fine-tune or evaluate any model with Oura data, never charge members for Oura access, keep no location data, and delete everything on disconnect. If the answer is no, we'd rather know now; members can still use Oura's own MCP server.
>
> Thank you,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 4. Suunto

**Where:** the [Become a Suunto Partner form](https://survey.alchemer.eu/s3/90553908/PARTNER-Become-a-Suunto-Partner) (linked as "Apply now" from Suunto's partner page); the form includes the API agreement. Reviews are weekly, at most two weeks. Companies only (apply as 2ndOp Inc). The form's fields could not be read from here (the page blocks automated browsers): use the text below where it fits.

**Application text:**
> [About KROK]
>
> With Suunto, a Suunto user would connect their account in KROK through Suunto's OAuth page. KROK would read their workouts (FIT files with laps, heart rate, routes), sleep, recovery and daily activity, so their own AI assistant can answer questions about them. Later, the user could also choose to send workouts recorded on an Apple Watch to Suunto, tagged so they never come back as duplicates. Because the AI assistant is the core of the product, please tell us if this use needs anything beyond the standard API agreement. No marketing or commercial collaboration needed for now.

Developers to list on the form: the owner's address only, unless the owner adds others.

## 5. Intervals.icu

**Where:** email support@intervals.icu. New OAuth apps stay "Pending" until Intervals.icu approves them; scopes are asked in each sign-in, not set on the app, so adding `ACTIVITY:WRITE` and `WELLNESS:READ` later needs no change to the registration.

**Subject:** Approval for the KROK OAuth app (pending)

> Hello,
>
> KROK's OAuth app is still pending. KROK is a free iPhone app that lets an athlete ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. With Intervals.icu the athlete would let KROK read their planned workouts (CALENDAR:READ), and, at launch or soon after, upload completed Apple Watch workouts (ACTIVITY:WRITE) and read wellness (WELLNESS:READ). We have read the API terms that apply from 31 Dec 2026, including the clause on data that came from other services: anything that reached Intervals.icu from Strava or another restricted source stays out of KROK's AI tools.
>
> Could you approve the app, or tell us what's missing? The connection is built and tested and waits only for approval.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 6. Hevy

**Where:** email pavel@hevyapp.com (the contact on Hevy's developer site), then create an OAuth app at developers.hevy.com → OAuth apps. Creating an app requires Hevy Pro on KROK's Hevy account; an app works for 10 accounts until Hevy reviews it.

**Why ask first:** Hevy's developer terms say continuous sync that mirrors Hevy workouts is "generally less likely" to be approved, and an approved AI feature must use Hevy data only for the answer the user asks for, name the AI providers, state retention, and prevent providers from reusing the data. KROK cannot control what Claude or ChatGPT do under the user's own account, so we say that openly.

**Subject:** OAuth app for KROK: strength sets for the user's own AI assistant

> Hi Pavel,
>
> [About KROK]
>
> Apple Health only receives a generic strength workout from Hevy, so our users' assistants can't see sets, reps or weights. We'd like a Hevy OAuth app (read workouts, exercise templates and body measurements; no profile scope) so a user can let their own assistant answer strength questions. KROK is not a tracker and doesn't replace Hevy: we would keep each Hevy workout linked to the matching Apple Health session, show nothing on a feed, and never write back.
>
> Two questions before we apply formally:
> 1. Is continuous read access of this kind something Hevy would approve?
> 2. Your terms ask apps to prevent AI providers from reusing data. The assistant is the user's own account with Anthropic, OpenAI or Google; we name the company on our consent screen and pass only what the question needs, but we can't change that company's terms. Is that acceptable, and what wording would you want us to show users?
>
> We'd exclude Hevy data from any analytics across users, and delete it on disconnect or when access is revoked in Hevy.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 7. Final Surge

**Where:** email info@finalsurge.com (Final Surge's address for partnerships). This replaces the draft in `docs/FINAL_SURGE.md` (same asks, KROK's own wording).

**Subject:** Partner authorization for KROK (read plans, send completed workouts)

> Hi Final Surge team,
>
> KROK is a free iPhone app that keeps an athlete's Apple Watch workouts in sync and lets them ask Claude or ChatGPT about their training. Many of our athletes follow a coach's plan on Final Surge.
>
> We'd like to use your official partner authorization page on log.finalsurge.com, so that no Final Surge password ever reaches us, with:
> 1. Read: the athlete's scheduled workouts (date, structured steps and targets, coach notes the athlete can see) and changes to them, so the athlete can compare plan and actual.
> 2. Write: their completed Apple Watch workouts as FIT files, so the coach sees them next to the plan.
> 3. Optional: daily resting heart rate and HRV from Apple Health, only when the athlete turns it on.
>
> The athlete can revoke access at any time on either side. Please note the AI part: an athlete's plan is shown to the AI assistant that athlete connected, only when they ask, and KROK never uses it to train models. Could you share the documentation, rate limits, a test account and your partner terms?
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 8. TrainingPeaks

**Where:** [api.trainingpeaks.com/request-access](https://api.trainingpeaks.com/request-access). The page says TrainingPeaks is not taking new API partners for now but will follow up on forms sent. Read their partner wiki first (linked on the form).

**Fields:**
- Company: 2ndOp Inc · Company website: https://krok-1d60a.web.app/support · Project: KROK · Project website/App Store URL: KROK's App Store link
- Industry: **General Endurance Sports** · Category: **Software**
- Primary objective: **Pull planned workouts from TrainingPeaks**
- Role of TrainingPeaks: **Athletes will use TrainingPeaks and our product for different aspects**
- Role of coaches: **Coaches are optional**
- Using AI: **To analyze data and surface insights**
- Application is for: **Athletes**
- Integrations: tick **Get athlete's basic profile and zones information**, **Get planned workouts for athletes up to 7 days in the future**, **Upload completed workout files to an athlete's TrainingPeaks calendar**, **Upload metrics data, such as weight, HRV, steps, stress, sleep quality**.

**Tell us about your project:**
> [About KROK, first two paragraphs]

**How you would use the API:**
> An athlete connects TrainingPeaks in KROK through your OAuth page. KROK would (1) read the workouts their coach planned (structure and description), so the athlete's own assistant can compare plan and actual; (2) upload their completed Apple Watch workouts as FIT files, so the coach sees them; and (3) only if the athlete turns it on, upload daily resting heart rate, HRV and SpO2. The plan is shown only to the assistant the athlete connected, on their request, and KROK never uses it to train AI models. Tokens are encrypted; everything is deleted on disconnect or account deletion. Comparing plans over several weeks would need written exceptions to the 7-day storage limit and the 7-day planned-workout window; we'd like to discuss them. We expect up to a few hundred athletes in the first year.

## 9. Strava

Nothing new to write: `docs/STRAVA.md` holds the question to Strava (AI wording, write-only use, deauthorization webhook) and the capacity-review answers. Send the question now if it hasn't gone out; send the capacity review only when about 8 athletes are connected (Strava reviews only apps near their cap).

## 10. Amazfit (Zepp)

**Where:** no public partner programme or application page was found on Zepp's sites. The only developer contact published is developer@zepp.com (Zepp OS developers). Send there and ask to be forwarded.

**Subject:** Partner access to Zepp health data for KROK

> Hello Zepp team,
>
> [About KROK]
>
> We'd like Amazfit users to connect their Zepp account to KROK through Zepp's own sign-in, so their assistant can read their sleep, HRV, heart rate, steps, workouts (with FIT files) and body composition. Is there a partner programme for cloud access to this data, and does it allow the user's own AI assistant to read it as described? If this address is the wrong place, could you forward it to the right team?
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 11. Wahoo

**Where:** [developers.wahooligan.com](https://developers.wahooligan.com) → Log in → request a Cloud API app. Requests show as pending until Wahoo approves. Sandbox and Production are separate apps: request **Production** (and Sandbox only if the build needs it). Questions: partnerships@wahoofitness.com.

**Scopes:** `user_read`, `workouts_read`, `power_zones_read`, `plans_read`, `offline_data`. Not `email`, not any write scope.

**Description:**
> [About KROK]
>
> With Wahoo, a rider connects their Wahoo account in KROK through Wahoo's OAuth page. KROK reads their workouts (with FIT files), power and heart-rate zones and planned workouts, so their own AI assistant can answer questions and compare plan with ride. Read-only; nothing is written to Wahoo. Please tell us if the AI use needs anything beyond the Public API Agreement.

## 12. Ultrahuman

**Where:** [ultrahuman.com/partners](https://www.ultrahuman.com/partners). Ultrahuman's developer docs describe an OAuth sign-in for partners, but not how a partner registers; ask here.

> [About KROK]
>
> We'd like an OAuth client for the UltraSignal API so Ultrahuman ring users can let their own assistant read their sleep, HRV, resting heart rate, recovery, skin temperature and movement. We would not request or store glucose or blood test data (our privacy policy rules them out). How do we register as a partner, and does the AI use described above fit your API agreement?

## 13. Runalyze

**Where:** email api@runalyze.com with one or two sentences about the app, the callback URL and the KROK icon (their instructions).

**Subject:** API credentials for KROK

> Hello Runalyze team,
>
> KROK is a free iPhone app that lets runners ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. We'd like OAuth credentials so a runner can (1) let their assistant read their Runalyze activities, sleep, HRV, resting heart rate and weight, and (2) optionally send their Apple Watch workouts and daily resting heart rate to Runalyze. Callback URL: https://krok-1d60a.web.app/connect/runalyze/callback. Logo attached.
>
> Can partner apps read as well as write, and is the AI use above fine with you? Data is shown only to the runner's own assistant, on request, and KROK never uses it to train models.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

**Attach:** the KROK app icon.

## 14. Concept2 Logbook

No application. Concept2's documentation says apps that only read can use the live Logbook API directly; approval is needed only for writing. At build time the owner registers a client in Concept2's API Key portal with a Concept2 Logbook account (scopes `user:read,results:read`). Questions: ranking@concept2.com.

## 15. ROUVY

**Where:** no developer or partner API page was found. Use [rouvy.com/contact-us](https://rouvy.com/contact-us).

> [About KROK]
>
> We'd like partner API access so a ROUVY rider can connect their account in KROK (ROUVY's own consent page, read profile and activities only) and let their assistant read their indoor rides and FTP. Is there a partner API we can apply for, and does it allow the AI use described above?

## 16. COROS

**Where:** COROS's [Submit an API Application](https://support.coros.com/hc/en-us/articles/17085887816340-Submit-an-API-Application) page: fill the linked form, and email api@coros.com with company details, technical contact and redirect URI. COROS says the Partner API is for platforms with an established user base; KROK is small, so expect a possible no.

**Email (api@coros.com), subject:** Partner API application: KROK

> Hello COROS team,
>
> We've just submitted the API application form. KROK is a free iPhone app by 2ndOp Inc (Toronto, Canada) that keeps an athlete's Apple Health workouts in sync and lets them ask their own AI assistant about their training. With COROS, an athlete could choose to send workouts recorded on an Apple Watch or by other apps to their COROS account as FIT files, so their COROS training load stays complete. Uploads are tagged so nothing is ever sent twice.
>
> Company: 2ndOp Inc · Technical contact: support@2ndopinions.ai · Redirect URI: https://krok-1d60a.web.app/connect/coros/callback · Privacy policy: https://krok-1d60a.web.app/privacy
>
> Thanks,
> KROK

## 17. Komoot

**Where:** Komoot's API is partner-only; the partner contact is on [komoot.business](https://komoot.business/en). Komoot rarely grants this to software-only apps.

> KROK is a free iPhone app by 2ndOp Inc that keeps an athlete's Apple Health workouts in sync and lets them ask their own AI assistant about them. Many of our users hike and ride with an Apple Watch. We'd like partner access to upload their completed hikes and rides to their Komoot account as FIT or GPX files, with their consent and the tour-upload scope only. KROK would not read Komoot data. Is this possible?

## 18. Workout destinations (step 4)

One short message each. Most of these only receive workouts, so the AI question matters less, but the message still says what KROK is. Template (replace `<Service>`):

> Hello `<Service>` team,
>
> KROK is a free iPhone app by 2ndOp Inc (Toronto, Canada). It keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our users train with `<Service>`. We'd like to let them send their completed Apple Watch workouts to their `<Service>` account as FIT files, through your own sign-in page and only with their consent. Uploads are tagged so nothing is sent twice. Could we get API access for this, and is there documentation and terms we should read?
>
> Thanks,
> KROK · support@2ndopinions.ai

| Service | Where | Note |
|---|---|---|
| Smashrun | [api.smashrun.com](https://api.smashrun.com) → log in to get API access | Self-serve with a Smashrun account; questions to hi@smashrun.com |
| TrainAsONE | trainasone.com contact page | No public API page found; the site blocked automated reading |
| AI Endurance | [aiendurance.com/en/contact](https://aiendurance.com/en/contact) | Their Partner API page says to contact them to register an app |
| Xert | Xert account → Integrations → Partner Apps | Self-serve with a free Xert account (per their API docs) |
| Ride with GPS | [ridewithgps.com/api/api_clients](https://ridewithgps.com/api/api_clients) | Self-serve API client with a Ride with GPS account |
| Cycling Analytics | [cyclinganalytics.com/contact](https://www.cyclinganalytics.com/contact) | No developer page found |
| Selfloops | [selfloops.com/contact.html](https://www.selfloops.com/contact.html) | No developer page found |
| 2PEAK | [2peak.com contact](https://2peak.com/2peak/contact.php) | No developer page found |
| Nolio | [nolio.io/contact](https://www.nolio.io/contact/) | Has a developer page (French); ask for API access |
| Tredict | info@tredict.com | API page needs a login |
| Map My Tracks | [mapmytracks.com/contact](https://www.mapmytracks.com/contact) | API page needs a login |
| MapMyFitness | [developer.mapmyfitness.com/requestkey](https://developer.mapmyfitness.com/requestkey) | Key request form; licensing questions to partner-support@mapmyfitness.com |
| SportTracks | api@sporttracks.mobi | Their developer page says to email for client credentials |
| DC Rainmaker Analyzer | [dcrainmaker.com/contact](https://www.dcrainmaker.com/contact) | No developer page found |
| Train xHale | support@trainxhale.com | No developer page found |

These are step 4 ("later"): send them after rows 1–17, or not at all if the owner prefers to wait for user demand.
