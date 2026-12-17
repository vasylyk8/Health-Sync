# Provider applications (Phase 1 of `KICKOFF.md`)

Every application and access request KROK needs, ready to send. The owner sends them from support@2ndopinions.ai (or fills in the provider's form while signed in as KROK). Sessions never send or submit anything.

Routes were checked on each provider's own site on 14 Dec 2026. Where a route was not found, the section says so. When a provider answers, record the answer in its scope file's Log and move its status (README §1).

**Fill in yourself (kept out of this public repo):** contact name, job title and postal address where a form asks for them. KROK's App Store link: https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913. Never paste health data, tokens or passwords into any form.

## Checklist for the owner (most-wanted first)

| # | Provider | Where | What to do | Cost or account needed |
|---|---|---|---|---|
| 1 | Garmin (sent 14 Dec 2026) | [Starter request form](https://www.garmin.com/en-US/forms/StarterGarminConnectDeveloperAccess/) | Fill the form with §1 | None |
| 2 | WHOOP (sent 14 Dec 2026, member support ticket; support pointed to App Approval and the Developer Dashboard) | [developer-dashboard.whoop.com/support](https://developer-dashboard.whoop.com/support); if it won't let you in without a device, [WHOOP partnerships](https://www.whoop.com/us/en/whoop-partnerships/) | Send §2 | None to ask; a WHOOP device and membership before building |
| 3 | Oura (sent 14 Dec 2026; member support can't arrange the agreement and points to Contact Us on the Oura Developer Portal, 15 Dec 2026: see §3) | email api-support@ouraring.com | Send §3 | None |
| 4 | Suunto (sent 14 Dec 2026) | [Become a Suunto Partner form](https://survey.alchemer.eu/s3/90553908/PARTNER-Become-a-Suunto-Partner) | Fill the form with §4 | None |
| 5 | Intervals.icu (approved 13 Dec 2026: nothing to send) | email support@intervals.icu | Send §5 | None |
| 6 | Hevy (sent 14 Dec 2026) | email pavel@hevyapp.com, then [developers.hevy.com/apps](https://developers.hevy.com/apps) | Send §6 first; create the OAuth app after a yes | Hevy Pro on KROK's Hevy account (needed to create an app) |
| 7 | Final Surge (sent 14 Dec 2026) | email info@finalsurge.com | Send §7 | None |
| 8 | TrainingPeaks (sent 14 Dec 2026) | [API request form](https://api.trainingpeaks.com/request-access) | Fill the form with §8 (they say they are not taking new partners right now but still accept the form) | None |
| 9 | Strava (AI question sent before 14 Dec 2026) | Strava developer account | Send §9 if not sent yet; the capacity review only once about 8 athletes are connected | None |
| 10 | Amazfit (Zepp) (sent 14 Dec 2026) | email developer@zepp.com | Send §10 | None |
| 11 | Wahoo (sent 14 Dec 2026; **approved** as a Production app 14 Dec 2026) | [developers.wahooligan.com/sso_login](https://developers.wahooligan.com/sso_login) → request a Cloud API app | Fill the request with §11 | A Wahoo account |
| 12 | Ultrahuman (OAuth app created 13 Dec 2026; approval request sent 14 Dec 2026) | email support@ultrahuman.com, or the support button on the developer dashboard | Send §12 to get the written OK for AI use | None |
| 13 | Runalyze (sent 14 Dec 2026) | email api@runalyze.com | Send §13; attach the KROK icon | None |
| 14 | Concept2 | nothing to send | Reading needs no approval (see §14) | — |
| 15 | ROUVY (sent 14 Dec 2026; support redirected to api@rouvy.com 16 Dec 2026: send the §15 proposal there) | [ROUVY help desk request](https://support.rouvy.com/hc/en-us/requests/new) | Send §15 through the form | None |
| 16 | COROS (sent 14 Dec 2026) | [COROS API application form](https://coros-teams.feishu.cn/share/base/form/shrcnLqSduZsaNhbvDJTO2x0Vlf) and email api@coros.com | Fill the form and send §16 | None |
| 17 | Komoot (sent 14 Dec 2026; declined 14 Dec 2026) | [Komoot business contact form](https://support.komoot.com/hc/en-us/requests/new?ticket_form_id=1260809929829) | Send §17 | None |
| 18 | Workout destinations (sent 14 Dec 2026, except 18.11 Map My Tracks and 18.12 MapMyFitness; 18.4 Xert and 18.5 Ride with GPS need no message. Replies: AI Endurance declined for now; Nolio wants the app partner program form, see §18.9; Train xHale issued OAuth credentials 16 Dec 2026, see §18.15; ROUVY asks for a proposal to api@rouvy.com, see §15; TrainAsONE sent its API pack and wants a registration email, see §18.2) | see §18 | One message each | Some need a free account |

ChatGPT and Claude directory submissions are not in this list: they go out only when the owner names them (AGENTS.md red line).

## How these messages are written
Written to get a yes: they lead with what the provider's members gain and how carefully KROK handles the data, and they keep it short. Two limits, because breaking them could get an approval withdrawn later: each message says that members use KROK with their own AI assistant (WHOOP, Oura and Hevy restrict exactly that, so an approval that didn't know about it wouldn't count), and none promises anything KROK can't keep (for example, KROK can't control what an AI company does under the member's own account with it).

## Shared text

**About KROK** (pasted into most applications):

> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that turns a person's own health and training data into clear answers. Members connect the AI assistant they already use (Claude, ChatGPT or Gemini) and ask things like "how did my long runs change this month?" or "did I sleep worse after hard sessions?". KROK gives the assistant exact numbers, each labelled with where it came from, so the answer is grounded in the member's real data rather than guesswork.
>
> Privacy is built in: data is stored in the EU (Google Cloud, Belgium) under GDPR, access tokens are encrypted with a dedicated key, the assistant reads only what a question needs and only after the member approves it on KROK's consent screen, and KROK never trains AI models, never sells data and never shows ads. Members can disconnect at any time, which deletes everything KROK holds from that service.
>
> Website and support: https://krok-1d60a.web.app/support · Privacy policy: https://krok-1d60a.web.app/privacy · Contact: support@2ndopinions.ai

**What we commit to for your data** (add where a form asks about data handling):

> Read-only access to just the data the member chooses to share; stored separately and always labelled as yours; never sold, never used for advertising, never pooled across members for our own analytics; deleted when the member disconnects or deletes their KROK account, and immediately when access is revoked on your side.

**Sign-in return address** (for forms that ask for a redirect URI): `https://krok-1d60a.web.app/connect/<provider>/callback`, for example `https://krok-1d60a.web.app/connect/coros/callback`.

## 1. Garmin Connect

**Sent 14 Dec 2026** with the text below (kept as the record of what Garmin received).

**Where:** [Starter request form](https://www.garmin.com/en-US/forms/StarterGarminConnectDeveloperAccess/).

**Fields:**
- Company name: 2ndOp Inc · Website: https://krok-1d60a.web.app/support · Privacy policy: https://krok-1d60a.web.app/privacy · Email: support@2ndopinions.ai
- Primary business service: **Health & Activity Insights** · Industry: **Fitness & Wellness**
- APIs: **Activity API**, **Health API**, **Training API** (not Courses, not Women's Health)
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

**Where:** WHOOP handles API questions only through its developer dashboard, [developer-dashboard.whoop.com/support](https://developer-dashboard.whoop.com/support), which needs a WHOOP account, and WHOOP says every developer needs a WHOOP device. Try signing in there first: if WHOOP lets you create an account without a device, ask there. If it doesn't, send the same message as a business enquiry through [WHOOP partnerships](https://www.whoop.com/us/en/whoop-partnerships/) (mostly for team and research deals, so it may be forwarded slowly), and buy a membership only if the answer is encouraging.

**Message:**
> Hi WHOOP team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that turns a person's own health and training data into clear answers. Members connect the AI assistant they already use (Claude, ChatGPT or Gemini) and ask things like "how did my long runs change this month?" or "did I sleep worse after hard sessions?". KROK gives the assistant exact numbers, each labelled with where it came from, so the answer is grounded in the member's real data rather than guesswork.
>
> Privacy is built in: data is stored in the EU (Google Cloud, Belgium) under GDPR, access tokens are encrypted with a dedicated key, the assistant reads only what a question needs and only after the member approves it on KROK's consent screen, and KROK never trains AI models, never sells data and never shows ads. Members can disconnect at any time, which deletes everything KROK holds from that service.
>
> We'd love to add WHOOP. Members would connect through WHOOP's own OAuth page (recovery, cycles, workouts, sleep and body measurements; no profile), and could then ask their assistant how their recovery, strain and sleep relate to their training, with every number credited to WHOOP. It's read-only and member-initiated: the assistant sees WHOOP data only when the member asks a question, after an explicit opt-in that names the AI company, and KROK never uses WHOOP data to build or train any model.
>
> Since the API terms (§4.2) are careful about AI, we'd like your confirmation that this member-initiated use is welcome before we build, and we're happy to adapt the flow to your design guidelines. We'd start on the Sandbox tier.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

**If yes:** create a Team and an App in the dashboard (scopes `read:recovery read:cycles read:workout read:sleep read:body_measurement`, redirect URI per "Shared text"), and save WHOOP's answer in the scope file.

## 3. Oura

**Where:** email api-support@ouraring.com.

**Note for the owner:** Oura's agreement (8 Jun 2026) routes AI use through Oura's own MCP server and needs a separate written agreement for apps that pass data to a third party. The email asks for exactly that, framed as a partnership.

**Subject:** Partnership request: Oura data in members' own AI assistant via KROK

> Hello Oura API team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that turns a person's own health and training data into clear answers. Members connect the AI assistant they already use (Claude, ChatGPT or Gemini) and ask things like "how did my long runs change this month?" or "did I sleep worse after hard sessions?". KROK gives the assistant exact numbers, each labelled with where it came from, so the answer is grounded in the member's real data rather than guesswork.
>
> Privacy is built in: data is stored in the EU (Google Cloud, Belgium) under GDPR, access tokens are encrypted with a dedicated key, the assistant reads only what a question needs and only after the member approves it on KROK's consent screen, and KROK never trains AI models, never sells data and never shows ads. Members can disconnect at any time, which deletes everything KROK holds from that service.
>
> Oura members would love to see their readiness, sleep and activity next to their workouts. We'd like to offer an Oura connection through Oura's own OAuth page (daily, heartrate, workout, session, spo2, tag, heart_health; never email or personal), with every value credited to Oura.
>
> We've read the API and MCP Agreement and understand that AI use and passing data on are covered by section 3(d) and need a written agreement (section 2(d)). We'd like to set that up. Our commitments: member-initiated, read-only access; no training, fine-tuning or evaluation of any model on Oura data; no charge to members for Oura data; no location data; deletion on disconnect. We'd be glad to follow Oura's branding guidelines and to discuss whether part of the flow should go through your MCP server.
>
> What would you need from us to put this agreement in place?
>
> Thank you,
> KROK (2ndOp Inc) · support@2ndopinions.ai


**Follow-up (14 Dec 2026), after member support's first answer.** Reply in the same ticket:

> Thanks for your reply. The API docs cover the technical side; our question is about the API and MCP Agreement itself. Section 2(d) asks for a separate written agreement before an app passes Oura data to a third party, and section 3(d) covers AI use. Could you route this ticket to the Oura partnerships or developer-relations team who handle those agreements? We'd like to set one up before we build.

**Next step (15 Dec 2026), after member support's second answer.** Member support can't arrange the agreement and points to the Oura Developer Portal. Sign in at [developer.ouraring.com](https://developer.ouraring.com) with KROK's Oura account, open **Contact Us**, and send:

> Hello Oura developer team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada). Members connect the AI assistant they already use (Claude, ChatGPT or Gemini) and ask about their own training; KROK gives the assistant exact numbers, each credited to where it came from. Data is stored in the EU under GDPR, tokens are encrypted, and KROK never trains models, sells data or shows ads.
>
> We'd like to offer an Oura connection through Oura's own OAuth page. Oura Member Care pointed us here for the API and MCP Agreement: section 2(d) asks for a separate written agreement before an app passes Oura data to a third party, and section 3(d) covers AI use. We'd like to put that agreement in place before we build. Our commitments: member-initiated, read-only access; no training, fine-tuning or evaluation of any model on Oura data; no charge to members for Oura data; no location data; deletion on disconnect. We're happy to follow Oura's branding guidelines and to discuss routing part of the flow through your MCP server.
>
> Who should we talk to, and what would you need from us?
>
> Thank you,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 4. Suunto

**Where:** [Become a Suunto Partner form](https://survey.alchemer.eu/s3/90553908/PARTNER-Become-a-Suunto-Partner). It includes the API agreement. Suunto reviews weekly, at most two weeks. Apply as 2ndOp Inc; list only your own address as developer.

**Application text:**
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that turns a person's own health and training data into clear answers. Members connect the AI assistant they already use (Claude, ChatGPT or Gemini) and ask things like "how did my long runs change this month?" or "did I sleep worse after hard sessions?". KROK gives the assistant exact numbers, each labelled with where it came from, so the answer is grounded in the member's real data rather than guesswork.
>
> Privacy is built in: data is stored in the EU (Google Cloud, Belgium) under GDPR, access tokens are encrypted with a dedicated key, the assistant reads only what a question needs and only after the member approves it on KROK's consent screen, and KROK never trains AI models, never sells data and never shows ads. Members can disconnect at any time, which deletes everything KROK holds from that service.
>
> Suunto athletes are exactly the people who want deep answers about their training. With Suunto connected, they could ask their assistant about their Suunto workouts (FIT files with laps, heart rate and routes), sleep, recovery and daily activity, with every number credited to Suunto. Later, athletes could also choose to send workouts recorded on an Apple Watch to their Suunto account, so their training history in Suunto stays complete. Read access is member-initiated, and uploads are tagged so nothing is ever duplicated.
>
> We'd be happy to be listed as a Suunto-compatible app and to promote the connection to our members.

## 5. Intervals.icu

**Where:** email support@intervals.icu. New apps stay "Pending" until approved. Scopes are asked at each sign-in, so nothing needs changing on the registration.

**Subject:** Approval for the KROK OAuth app

> Hello,
>
> KROK's OAuth app is still pending, and the integration is built and tested, so we're ready to go as soon as it's approved. KROK is an iPhone app that lets an athlete ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. With Intervals.icu, athletes can let their assistant read their planned workouts and compare them with what they actually did, and soon upload their Apple Watch workouts to Intervals.icu (ACTIVITY:WRITE) and read wellness (WELLNESS:READ), so Apple Watch athletes get full data in Intervals.icu rather than a bare stub.
>
> We follow the API terms that apply from 31 Dec 2026, including keeping data that came from Strava or other restricted sources out of the assistant. Could you approve the app, or let us know if anything is missing?
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 6. Hevy

**Create-app form (developers.hevy.com/apps), field by field:**
- Application name: **KROK** (don't put "Hevy" in it)
- Redirect URIs: **https://krok-1d60a.web.app/connect/hevy/callback** (one is enough)
- Scopes: tick only **read-workout**, **read-exercise** and **read-body-measurement**. Leave every "modify" scope, both routine scopes and **read-profile** unticked.
- Public logo URL: **https://krok-1d60a.web.app/icon.png**
- Webhook URL: leave empty (added when the Hevy connection is built)
- "I agree to the Hevy API Developer Terms": tick (needed to create the app). This binds 2ndOp Inc to Hevy's developer terms. KROK's plan meets most of them (no AI training, no cross-user analytics, delete on revoke), but not yet the AI-reuse clause in the note below: the app stays in testing until Hevy answers it in writing.
- After **Create app**, keep the Client ID and Client Secret in your password manager. Never paste them into chat or email; the session that builds Hevy will ask you to store them as GitHub secrets.

**Where:** email pavel@hevyapp.com, then create the app at [developers.hevy.com/apps](https://developers.hevy.com/apps) (needs Hevy Pro on KROK's account; works for 10 accounts before Hevy's review).

**Open term (blocks launch):** Hevy's terms ask AI features to stop the AI company reusing the data. KROK can't control that for an assistant the member uses under their own account. The first email doesn't raise it. When Hevy replies to it, send this follow-up in the same thread, and don't launch Hevy until Hevy confirms in writing:

> Thanks, Pavel. One point we want to get right before launch: your terms ask AI features to stop AI providers reusing the data. In KROK, the AI assistant is the member's own Claude, ChatGPT or Gemini account, under that member's settings with the AI company, so KROK can't control its retention. We'd show members a clear line on the consent screen ("Your AI company's own settings decide whether it keeps your chats; you can turn that off in its settings") and send only what each question needs. Is that acceptable to Hevy, or is there something else you'd like us to do?

**Subject:** OAuth app for KROK: Hevy sets and reps in members' own AI assistant

> Hi Pavel,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that turns a person's own health and training data into clear answers. Members connect the AI assistant they already use (Claude, ChatGPT or Gemini) and ask things like "how did my long runs change this month?" or "did I sleep worse after hard sessions?". KROK gives the assistant exact numbers, each labelled with where it came from, so the answer is grounded in the member's real data rather than guesswork.
>
> Privacy is built in: data is stored in the EU (Google Cloud, Belgium) under GDPR, access tokens are encrypted with a dedicated key, the assistant reads only what a question needs and only after the member approves it on KROK's consent screen, and KROK never trains AI models, never sells data and never shows ads. Members can disconnect at any time, which deletes everything KROK holds from that service.
>
> Strength athletes log their training in Hevy, but Apple Health only receives a generic strength workout, so their assistant can't see what they actually lifted. A Hevy connection would let them ask "how has my squat progressed?" or "am I recovering between push days?", with every set credited to Hevy. KROK isn't a workout tracker and doesn't compete with Hevy: we'd read workouts, exercise templates and body measurements only (no profile scope, nothing written back, nothing posted anywhere), link each Hevy session to the matching Apple Health workout, and keep Hevy data out of any cross-user analytics.
>
> We'd like to apply for an OAuth app for this. Is this kind of member-initiated AI feature something Hevy would approve, and is there anything you'd like us to show members on the consent screen?
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 7. Final Surge

**Where:** email info@finalsurge.com.

**Subject:** Partner authorization for KROK: plans in, completed workouts out

> Hi Final Surge team,
>
> KROK is an iPhone app that keeps an athlete's Apple Watch workouts in sync and lets them ask their AI assistant (Claude, ChatGPT or Gemini) about their training. Many of our athletes follow a coach's plan on Final Surge, and we'd like to make that experience better for both athletes and coaches.
>
> We'd like to use your official partner authorization page on log.finalsurge.com, so no Final Surge password ever reaches us, with:
> 1. Read: the athlete's scheduled workouts (structured steps, targets and the coach notes they can see), so they can check how their training matched the plan.
> 2. Write: their completed Apple Watch workouts as FIT files, so coaches see every session next to the plan.
> 3. Optional: daily resting heart rate and HRV, when the athlete turns it on, so coaches can see recovery.
>
> Athletes can revoke access at any time on either side, and plan data is shown only to the athlete's own assistant when they ask, never used to train models. Could you share the partner documentation, rate limits, a test account and your partner terms?
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 8. TrainingPeaks

**Where:** [api.trainingpeaks.com/request-access](https://api.trainingpeaks.com/request-access). The page says new partners are paused but forms are kept for when they reopen.

**Fields:**
- First name, Last name: yours · Email address: **support@2ndopinions.ai**
- Company: 2ndOp Inc · Company website: https://krok-1d60a.web.app/support · Project: KROK · Project website/App Store URL: https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913
- Industry: **General Endurance Sports** · Category: **Software**
- Primary objective: **Push completed workouts to TrainingPeaks**
- Role of TrainingPeaks: **TrainingPeaks will be the main training hub**
- Role of coaches: **Coaches are central**
- Using AI: **To analyze data and surface insights**
- Application is for: **Athletes** (tick **Coaches** too)
- Integrations: tick **Upload completed workout files to an athlete's TrainingPeaks calendar**, **Upload metrics data, such as weight, HRV, steps, stress, sleep quality**, **Get planned workouts for athletes up to 7 days in the future**, **Get athlete's basic profile and zones information**.

Why these answers: they put what TrainingPeaks gains first (complete Apple Watch data in the athlete's calendar, with TrainingPeaks as the hub and coaches at the centre), which is also true of how KROK would use it.

**Tell us about your project:**
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that turns a person's own health and training data into clear answers. Members connect the AI assistant they already use (Claude, ChatGPT or Gemini) and ask things like "how did my long runs change this month?" or "did I sleep worse after hard sessions?". KROK gives the assistant exact numbers, each labelled with where it came from, so the answer is grounded in the member's real data rather than guesswork.
>
> Privacy is built in: data is stored in the EU (Google Cloud, Belgium) under GDPR, access tokens are encrypted with a dedicated key, the assistant reads only what a question needs and only after the member approves it on KROK's consent screen, and KROK never trains AI models, never sells data and never shows ads. Members can disconnect at any time, which deletes everything KROK holds from that service.

**How you would use the API:**
> KROK gets an athlete's complete Apple Watch training into TrainingPeaks, so their coach sees every session and daily recovery in one place. An athlete connects TrainingPeaks in KROK through your OAuth page; KROK then (1) uploads completed Apple Watch workouts as FIT files, (2) when the athlete turns it on, uploads daily resting heart rate, HRV and SpO2, and (3) reads the coach's planned workouts so the athlete's own assistant can help them understand and stick to the plan. TrainingPeaks stays the training hub: we never change the plan. Plan data is shown only to the athlete's assistant when they ask, and never used to train AI models. We'd like to discuss how long planned workouts may be kept, since athletes compare a few weeks of plan with what they did.

## 9. Strava

**Where:** Strava's developer contact (from the Strava account that owns KROK's API app). Send only if it hasn't gone out yet. The capacity review (form and answers in `docs/STRAVA.md`) goes later, when about 8 athletes are connected.

**Subject:** Write-only upload integration for KROK: policy questions

> Hello Strava developer team,
>
> We build KROK, an iPhone app (EU-hosted) that mirrors a person's own Apple Health workouts so they can ask an AI assistant of their choice about their training. We would like to add a write-only Strava feature: the athlete connects Strava with scope `activity:write` only, and KROK uploads FIT files built on the phone from workouts other apps wrote to Apple Health (Strava's Apple Health import skips them). We never call read endpoints, and nothing Strava returns reaches any AI. Our questions:
>
> 1. Is this write-only use allowed under API Policy §§5.2, 5.3 and 5.16, given that the rest of our app gives AI assistants access to the athlete's Apple Health data (not Strava data)?
> 2. May we keep our own delivery record (our workout id and the time we handed it to Strava) beyond 7 days? Upload ids and statuses Strava returns are deleted within 7 days.
> 3. May we report aggregate counts of upload outcomes (processed, duplicate, error) in our internal product analytics?
> 4. When the Strava app writes activities into Apple Health and the athlete shares Apple Health with KROK, is that data "Strava Data" under §5.3? We never upload it back to Strava.
> 5. Does the athlete deauthorization webhook fire for applications that hold only `activity:write`?
> 6. What is the review path to go beyond 10 athletes for an upload-only integration?
> 7. We set each uploaded activity's title (e.g. "Long Run · 22.0 km") and add one line to its description such as "🐊 Synced with KROK: Longest run since 12 Aug.", computed from the athlete's own Apple Health data (no Strava data, no links). Is this acceptable under §5.12 and your brand guidelines?
>
> Thank you,
> KROK (support@2ndopinions.ai)

## 10. Amazfit (Zepp)

**Where:** email developer@zepp.com (the only developer contact Zepp publishes; no partner page was found).

**Subject:** Partnership: Amazfit data in members' own AI assistant via KROK

> Hello Zepp team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that turns a person's own health and training data into clear answers. Members connect the AI assistant they already use (Claude, ChatGPT or Gemini) and ask things like "how did my long runs change this month?" or "did I sleep worse after hard sessions?". KROK gives the assistant exact numbers, each labelled with where it came from, so the answer is grounded in the member's real data rather than guesswork.
>
> Privacy is built in: data is stored in the EU (Google Cloud, Belgium) under GDPR, access tokens are encrypted with a dedicated key, the assistant reads only what a question needs and only after the member approves it on KROK's consent screen, and KROK never trains AI models, never sells data and never shows ads. Members can disconnect at any time, which deletes everything KROK holds from that service.
>
> We'd like to offer Amazfit owners a direct connection. With it, they could ask their assistant how their sleep, HRV, heart rate, steps and workouts relate to their training, with every value credited to Amazfit, which makes their device even more useful to them. We'd connect through Zepp's own sign-in, read-only.
>
> Is there a partner programme for cloud access to this data? If this address isn't the right place, we'd be grateful if you could forward it to the team that handles partnerships.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 11. Wahoo

**Where:** [developers.wahooligan.com/sso_login](https://developers.wahooligan.com/sso_login) → request a Cloud API app (Production; Sandbox separately only if needed). Questions: partnerships@wahoofitness.com.

**Scopes:** `user_read`, `workouts_read`, `power_zones_read`, `plans_read`, `offline_data`.

**App request, field by field** (the form needs a login, so these cover the usual fields; skip any it doesn't ask):
- App name: **KROK** · Environment: **Production**
- Company: **2ndOp Inc** · Contact email: **support@2ndopinions.ai**
- Website: **https://krok-1d60a.web.app/support** · Privacy policy: **https://krok-1d60a.web.app/privacy** · App Store: **https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913**
- Redirect URI: **https://krok-1d60a.web.app/connect/wahoo/callback**
- Scopes: tick exactly the five above; nothing ending in `_write`, not `email`
- Logo: **https://krok-1d60a.web.app/icon.png**
- Description: the text below

**Description:**
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that turns a person's own health and training data into clear answers. Members connect the AI assistant they already use (Claude, ChatGPT or Gemini) and ask things like "how did my long runs change this month?" or "did I sleep worse after hard sessions?". KROK gives the assistant exact numbers, each labelled with where it came from, so the answer is grounded in the member's real data rather than guesswork.
>
> Privacy is built in: data is stored in the EU (Google Cloud, Belgium) under GDPR, access tokens are encrypted with a dedicated key, the assistant reads only what a question needs and only after the member approves it on KROK's consent screen, and KROK never trains AI models, never sells data and never shows ads. Members can disconnect at any time, which deletes everything KROK holds from that service.
>
> With Wahoo connected, riders could ask their assistant about their rides, power and heart-rate zones and how their training matched their Wahoo plan, with every number credited to Wahoo. Read-only and rider-initiated; nothing is written to Wahoo. We'd be glad to promote the connection to our members.

## 12. Ultrahuman

The OAuth app is created (the owner, 13 Dec 2026, in the developer dashboard at vision.ultrahuman.com: Developer → OAuth Applications; scopes Ring Data, Ring Extended Data, Workout, Sleep Info; no glucose). Ultrahuman's API Agreement says "Partner shall not provide access to the API or associated data to any third party without Company's prior written approval", and a member's AI assistant is a third party, so KROK needs a written yes before launch.

**Where:** email support@ultrahuman.com (or the support button at the bottom right of the developer dashboard).

**Subject:** Written approval for KROK's OAuth app (API Agreement)

> Hello Ultrahuman team,
>
> We've just registered our OAuth app, "KROK", in the Ultrahuman developer dashboard, and we'd like to confirm one point of the API Agreement before we launch.
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that turns a person's own health and training data into clear answers. Members connect the AI assistant they already use (Claude, ChatGPT or Gemini) and ask things like "how did my training change this month?" or "did I sleep worse after hard sessions?". KROK gives the assistant exact numbers, each labelled with where it came from, so the answer is grounded in the member's real data rather than guesswork.
>
> Privacy is built in: data is stored in the EU (Google Cloud, Belgium) under GDPR, access tokens are encrypted with a dedicated key, the assistant reads only what a question needs and only after the member approves it on KROK's consent screen, and KROK never trains AI models, never sells data and never shows ads. Members can disconnect at any time, which deletes everything KROK holds from Ultrahuman.
>
> Ring wearers love asking how sleep and recovery affect their training. With Ultrahuman, a member could let their own assistant read their sleep, HRV, resting heart rate, recovery, skin temperature and movement, always credited to Ultrahuman. We don't request glucose data.
>
> The API Agreement asks for your written approval before API data reaches a third party. In KROK, the only recipient is the AI assistant the member chose and connected themselves, answering that member's own questions. Could you confirm in writing that this use is approved? We're happy to share screenshots of the consent and connection screens, and to follow any attribution guidelines you have.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 13. Runalyze

**Where:** email api@runalyze.com with the callback URL and the KROK icon attached.

**Subject:** API credentials for KROK

> Hello Runalyze team,
>
> KROK is an iPhone app that lets runners ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. We'd like OAuth credentials so runners can (1) send their Apple Watch workouts and daily resting heart rate to Runalyze automatically, and (2) let their assistant read their Runalyze activities, sleep, HRV, resting heart rate and weight, credited to Runalyze. Callback URL: https://krok-1d60a.web.app/connect/runalyze/callback. Logo attached.
>
> Do partner apps get read as well as write access?
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 14. Concept2 Logbook

No application. Concept2's documentation says read-only apps can use the live Logbook API directly; approval is only for writing. At build time, register a client in Concept2's API Key portal with a Concept2 Logbook account (scopes `user:read,results:read`). Questions: ranking@concept2.com.

## 15. ROUVY

**Where:** [ROUVY help desk request](https://support.rouvy.com/hc/en-us/requests/new) (no partner or developer page was found; the form couldn't be read from here). Your email: **support@2ndopinions.ai** · Subject: **Partner API access for KROK** · Category (if asked): partnerships, business or other · Description: the message below.

> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that turns a person's own health and training data into clear answers. Members connect the AI assistant they already use (Claude, ChatGPT or Gemini) and ask things like "how did my long runs change this month?" or "did I sleep worse after hard sessions?". KROK gives the assistant exact numbers, each labelled with where it came from, so the answer is grounded in the member's real data rather than guesswork.
>
> Privacy is built in: data is stored in the EU (Google Cloud, Belgium) under GDPR, access tokens are encrypted with a dedicated key, the assistant reads only what a question needs and only after the member approves it on KROK's consent screen, and KROK never trains AI models, never sells data and never shows ads. Members can disconnect at any time, which deletes everything KROK holds from that service.
>
> We'd like partner API access so ROUVY riders can connect their account in KROK (ROUVY's own consent page; read profile and activities only) and ask their assistant about their indoor rides and FTP, credited to ROUVY. Who should we talk to about partner access?
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

**Reply (16 Dec 2026):** ROUVY support says integration and API access requests go to its integrations team. Email the proposal to **api@rouvy.com**, subject **Partner API proposal: ROUVY rides in KROK**:

> Hello ROUVY integrations team,
>
> ROUVY support suggested we send our proposal here.
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that turns a person's own health and training data into clear answers. Members connect the AI assistant they already use (Claude, ChatGPT or Gemini) and ask things like "how did my rides change this month?". KROK gives the assistant exact numbers, each labelled with where it came from.
>
> Privacy is built in: data is stored in the EU (Google Cloud, Belgium) under GDPR, access tokens are encrypted with a dedicated key, the assistant reads only what a question needs and only after the member approves it on KROK's consent screen, and KROK never trains AI models, never sells data and never shows ads. Disconnecting deletes everything KROK holds from that service.
>
> Proposal: ROUVY riders connect their account in KROK through ROUVY's own consent page. KROK reads only their profile and completed activities (with FIT files where available), and every value is credited to ROUVY. Riders can then ask their assistant about their indoor rides and FTP progress next to the rest of their training.
>
> What we'd need: partner API documentation, OAuth credentials (redirect URI https://krok-1d60a.web.app/connect/rouvy/callback), and your confirmation that riders may use their own ROUVY data this way with their own AI assistant. We'd be glad to follow ROUVY's branding guidelines and to promote the connection to our members.
>
> Thank you,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 16. COROS

**Where:** fill the [COROS API application form](https://coros-teams.feishu.cn/share/base/form/shrcnLqSduZsaNhbvDJTO2x0Vlf), then email api@coros.com.

**Form, field by field:**
1. Platform / Application Name: **KROK**
2. Company Name: **2ndOp Inc**
3. Primary Contact Email: **support@2ndopinions.ai**
4. Secondary Contact Email: a second address of yours
5. Privacy Officer Email: **support@2ndopinions.ai**
6. Company Owner Name and Title: yours
7. Platform / Application URL: **https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913**
8. Description (100 characters): **Ask Claude, ChatGPT or Gemini about your training, with your real workout data.**
9. Total Active Users: **0-150**
10. Primary Region: **Global**
11. API functions: tick only **Activity / Workout Data Sync (two ways, COROS to your platform AND your platform to COROS)**: it's the only option that covers sending workouts to COROS.
12. Authorized Callback Domain: **https://krok-1d60a.web.app**
13. Workout data receiving endpoint: **N/A**
14. Service status check URL: **N/A**
15. Bluetooth or ANT+ protocol: **N/A**
Any later fields: company or contact details as above; "N/A" where something doesn't apply.

**Email (api@coros.com), subject:** Partner API application: KROK

> Hello COROS team,
>
> We've just submitted the API application form. KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps an athlete's Apple Health workouts in sync and lets them ask their own AI assistant about their training. With COROS, athletes who also train with an Apple Watch or other apps could send those workouts to their COROS account as FIT files, so their COROS training load and history stay complete. Uploads are tagged so nothing is ever duplicated.
>
> Company: 2ndOp Inc · Technical contact: support@2ndopinions.ai · Redirect URI: https://krok-1d60a.web.app/connect/coros/callback · Privacy policy: https://krok-1d60a.web.app/privacy
>
> Thanks,
> KROK

## 17. Komoot

**Where:** [Komoot business contact form](https://support.komoot.com/hc/en-us/requests/new?ticket_form_id=1260809929829).

**Form, field by field:**
- What can we help you with?: **Partnerships**
- Your email address: **support@2ndopinions.ai** · Full name: yours · Organisation name: **2ndOp Inc**
- Link to website: **https://krok-1d60a.web.app/support**
- Email address for your komoot account, Username: leave empty if optional; otherwise those of a Komoot account you create for KROK
- komoot Academy: leave unticked · How many licenses: **0** if required
- Subject: **Partner access for KROK: upload Apple Watch hikes and rides**
- Description: the message below
- Attachments: none

> KROK is an iPhone app by 2ndOp Inc that keeps an athlete's Apple Health workouts in sync and lets them ask their own AI assistant about their training. Members who hike and ride with an Apple Watch would love to see those adventures in Komoot too. We'd like partner access to upload their completed hikes and rides to their Komoot account (tour-upload scope only, with their consent), with Komoot credited as the home of their adventures. Is this possible?
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

## 18. Workout destinations (step 4)

Step 4 ("later"): send these after rows 1–17, or wait for user demand. Each message is complete; copy it as it is.

### 18.1 Smashrun

**Where:** Self-serve: log in at [api.smashrun.com](https://api.smashrun.com) with a Smashrun account to get API access. Send the message only if you'd like to introduce KROK; questions to hi@smashrun.com.

**Subject:** API access for KROK: send Apple Watch workouts to Smashrun

> Hello Smashrun team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with Smashrun, and we'd love to help them keep their Smashrun history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913

### 18.2 TrainAsONE

**Where:** trainasone.com contact page (no public API page found; the site blocks automated reading).

**Subject:** API access for KROK: send Apple Watch workouts to TrainAsONE

> Hello TrainAsONE team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with TrainAsONE, and we'd love to help them keep their TrainAsONE history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913

**Reply (17 Dec 2026):** TrainAsONE is interested and sent its partner API pack (kept privately, not in this repo). Apps are registered by email. Reply in the same thread and add **api@trainasone.com** in Cc:

> Thank you, the API pack is exactly what we need. Here are our registration details:
>
> - client_id: (a short name of your choice: letters, digits and hyphens, up to 32 characters)
> - client_name: KROK
> - redirect_uri: https://krok-1d60a.web.app/connect/trainasone/callback
> - Scopes: SYNCHRONIZE_ACTIVITIES METRICS
> - info_url: https://krok-1d60a.web.app
> - app_url: https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913
> - description: KROK keeps your Apple Watch workouts in sync. Link TrainAsONE and every run you record on your Apple Watch, plus your daily resting heart rate, arrives in TrainAsONE automatically, so your plan always reflects your real training.
>
> Two quick questions: what is the production base URL (the pack lists only the beta environment), and how does an activity upload behave if the same workout is sent twice? We keep our own record so we never re-send, but we'd like to match your behaviour.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

Keep the client secret they send in the password manager; never paste it into the repo or chat.

### 18.3 AI Endurance

**Where:** [aiendurance.com/en/contact](https://aiendurance.com/en/contact) (their Partner API page says to contact them to register an app).

**Subject:** API access for KROK: send Apple Watch workouts to AI Endurance

> Hello AI Endurance team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with AI Endurance, and we'd love to help them keep their AI Endurance history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913

### 18.4 Xert

**Where:** Self-serve: in a free Xert account, Integrations → Partner Apps. No message needed.

### 18.5 Ride with GPS

**Where:** Self-serve: [ridewithgps.com/api/api_clients](https://ridewithgps.com/api/api_clients) with a Ride with GPS account. No message needed.

### 18.6 Cycling Analytics

**Where:** [cyclinganalytics.com/contact](https://www.cyclinganalytics.com/contact).

**Subject:** API access for KROK: send Apple Watch workouts to Cycling Analytics

> Hello Cycling Analytics team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with Cycling Analytics, and we'd love to help them keep their Cycling Analytics history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913

### 18.7 Selfloops

**Where:** [selfloops.com/contact.html](https://www.selfloops.com/contact.html).

**Subject:** API access for KROK: send Apple Watch workouts to Selfloops

> Hello Selfloops team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with Selfloops, and we'd love to help them keep their Selfloops history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913

### 18.8 2PEAK

**Where:** [2peak.com contact](https://2peak.com/2peak/contact.php).

**Subject:** API access for KROK: send Apple Watch workouts to 2PEAK

> Hello 2PEAK team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with 2PEAK, and we'd love to help them keep their 2PEAK history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913

### 18.9 Nolio

**Where:** [nolio.io/contact](https://www.nolio.io/contact/).

**Subject:** API access for KROK: send Apple Watch workouts to Nolio

> Hello Nolio team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with Nolio, and we'd love to help them keep their Nolio history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913


**Reply (14 Dec 2026):** Nolio asks for a Nolio account and an application through its app partner program: https://www.nolio.io/customize/?show=27 . Paste the message above into that form.

### 18.10 Tredict

**Where:** email info@tredict.com.

**Subject:** API access for KROK: send Apple Watch workouts to Tredict

> Hello Tredict team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with Tredict, and we'd love to help them keep their Tredict history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913

### 18.11 Map My Tracks

**Where:** [mapmytracks.com/contact](https://www.mapmytracks.com/contact) or email `support@mapmytracks.com`. Redirect URI to register: `https://krok-1d60a.web.app/connect/mapmytracks/callback`.

**Subject:** API access for KROK: send Apple Watch workouts to Map My Tracks

> Hello Map My Tracks team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with Map My Tracks, and we'd love to help them keep their Map My Tracks history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913

### 18.12 MapMyFitness

**Where:** [developer.mapmyfitness.com/requestkey](https://developer.mapmyfitness.com/requestkey) (a Google Form; licensing questions to partner-support@mapmyfitness.com). Field by field: Email, Primary Contact Email **support@2ndopinions.ai** · Organization **2ndOp Inc** · App Name **KROK** · Primary Contact Name yours · Features/endpoints: **Workout upload (create workouts from FIT files) for the authorizing user only** · Security and privacy: **Tokens encrypted with a dedicated Cloud KMS key in the EU; only the authorizing user's own workouts are sent; access revoked and tokens deleted on disconnect** · Requests per day: **Less than 1,000** · User base: **Less than 1,000 users** · Revenue: **My app or integration won't generate revenue** · Other services: **Apple Health on the user's iPhone (source of the workouts)** · Objectives: the message below · Partnership interest: **Maybe, I'd like to learn more** · App URL: **https://krok-1d60a.web.app** (write it down: MapMyFitness needs this exact value to give you the keys) · Callback URL: **https://krok-1d60a.web.app/connect/mapmyfitness/callback** · Terms: tick after reading.

**Subject:** API access for KROK: send Apple Watch workouts to MapMyFitness

> Hello MapMyFitness team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with MapMyFitness, and we'd love to help them keep their MapMyFitness history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913

### 18.13 SportTracks

**Where:** email api@sporttracks.mobi (their developer page says to email for client credentials).

**Subject:** API access for KROK: send Apple Watch workouts to SportTracks

> Hello SportTracks team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with SportTracks, and we'd love to help them keep their SportTracks history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913

### 18.14 DC Rainmaker Analyzer

**Where:** [dcrainmaker.com/contact](https://www.dcrainmaker.com/contact).

**Subject:** API access for KROK: send Apple Watch workouts to DC Rainmaker Analyzer

> Hello DC Rainmaker Analyzer team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with DC Rainmaker Analyzer, and we'd love to help them keep their DC Rainmaker Analyzer history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913

### 18.15 Train xHale

**Where:** email support@trainxhale.com.

**Subject:** API access for KROK: send Apple Watch workouts to Train xHale

> Hello Train xHale team,
>
> KROK is an iPhone app by 2ndOp Inc (Toronto, Canada) that keeps a person's Apple Health workouts in sync on a private EU server and lets them ask their own AI assistant (Claude, ChatGPT or Gemini) about their training. Some of our members train with Train xHale, and we'd love to help them keep their Train xHale history complete by sending their Apple Watch workouts there automatically as FIT files, through your own sign-in page and with their consent. Uploads are tagged so nothing is ever duplicated.
>
> Could we get API access for this? We'd be happy to promote the connection to our members.
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai · https://apps.apple.com/us/app/krok-fitness-mcp-for-ai/id6817135913

**Reply (15 Dec 2026):** Train xHale can set up access and asks which OAuth redirect URL to whitelist. Reply in the same thread:

> Thank you! Please whitelist this redirect URL: https://krok-1d60a.web.app/connect/xhale/callback
>
> Could you also point us to your API docs for uploading FIT files (and how you handle duplicates), and tell us how we'll receive the client ID and secret?
>
> Thanks,
> KROK (2ndOp Inc) · support@2ndopinions.ai

Keep the client ID and secret in the password manager; never paste them into the repo or chat.

**Reply (16 Dec 2026):** the owner sent the redirect URL; Train xHale whitelisted it and sent the client ID and a one-time link to the client secret (opens once, expires after 7 days), plus https://trainxhale.com/api/docs/. Next steps are in `LAUNCH_CHECKLIST.md` (Train xHale).
