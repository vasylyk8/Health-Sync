import Foundation

/// Every line of text on the redesigned screens, in one place (mirrors the copy deck in the design file).
enum Copy {
    enum Welcome {
        static let tagline = "Your Apple Health, meet your AI."
        static let subtitle = "Every workout, heartbeat and night of sleep from all your sources, ready for your AI."
        static let connectButton = "Connect to Apple Health"
        static let connectedButton = "Connected"
        /// Examples of what KROK can answer, scrolling slowly behind the tagline.
        static let questions = [
            "What are my fastest 5K and 10K efforts?",
            "Did my heart rate drift during yesterday’s long run?",
            "How has my training load changed over six weeks?",
            "Is my sleep and recovery better or worse than my usual?",
            "How long did I spend in each heart rate zone this week?",
            "What were my km splits on Sunday’s run?",
            "How much climbing was in my last long ride?",
            "How does my resting heart rate compare to last month?",
        ]
    }

    enum Account {
        static let headline = "Keep your data yours."
        static let body = "An account is needed to connect with AI. You can delete it and your data anytime."
        static let signIn = "Sign in with Apple"
        static let connected = "Apple Health connected"
        static let signingIn = "Signing in…"
    }

    enum Home {
        static let moreLabel = "More"
        static let estimating = "Estimating time left…"
        /// The time left as the top of a step (see `SyncEstimator.steps`): 30-second steps up to 3 minutes, then minutes, then ranges.
        static func timeLeft(seconds: Int) -> String {
            if seconds <= 60 { return "Less than a minute left" }
            if seconds <= 180 {
                let halves = (seconds + 29) / 30
                return halves % 2 == 0 ? "About \(halves / 2) min left" : "About \(halves / 2)½ min left"
            }
            let minutes = seconds / 60
            if seconds <= 600 { return "About \(minutes) min left" }
            let width = seconds <= 1_800 ? 5 : 10
            return "About \(minutes - width)–\(minutes) min left"
        }
        static let almostDone = "Almost done"
        static let overAnHour = "More than an hour left"
        static let keepOpen = "Keep the app open."
        static let upToDate = "Up to date"
        static let checkingForNewData = "Checking for new data…"
        static let checking = "Checking…"
        static let waitingToSync = "Waiting to sync"
        static let notCheckedYet = "Not checked yet"
        static let justNow = "just now"
        static func checked(_ ago: String) -> String { "Checked \(ago)" }
        static func lastChecked(_ ago: String) -> String { "Last checked \(ago)" }
        static let askYourAI = "ASK YOUR AI"
        static let copied = "COPIED"
        static let gettingReady = "Getting ready…"
        static let recentReady = "Your recent workouts are ready. You can already ask your AI about them."
        static let noData = "No readable Health data found"
        static let noDataDetail = "Check Settings › Health › Data Access & Devices › KROK and turn on Workouts, Workout Routes and the other categories you want to share."
        static func connect(_ name: String) -> String { "Connect \(name)" }
        static let connected = "Connected"

        /// The four lines under the big number while the first sync runs, and the sentence under them.
        enum Line {
            static let indexing = "Indexing"
            static let everyDay = "Every day"
            static let everyHour = "Every hour"
            static let everyWorkout = "Every workout"
            static let reading = "Reading…"
            static let waiting = "Waiting"
            static let gettingReady = "Getting your workouts ready…"
            static let finishingUp = "Finishing up…"
            static func workouts(_ n: Int) -> String { n == 1 ? "1 workout" : "\(n.formatted()) workouts" }
            static func days(_ n: Int) -> String { n == 1 ? "1 day" : "\(n.formatted()) days" }
            static func hours(_ n: Int) -> String { n == 1 ? "1 hour" : "\(n.formatted()) hours" }
            static func progress(_ done: Int, of total: Int) -> String { "\(done.formatted()) / \(total.formatted())" }
            static func indexingEvery(_ noun: String, since: String) -> String { "Indexing every \(noun)\(since)…" }
            static func finishingEvery(_ noun: String, since: String) -> String { "Finishing every \(noun)\(since)" }
            static func since(_ year: Int) -> String { " since \(year)" }
            static let doneAccessibility = "done"
            static let runningAccessibility = "in progress"
            static let waitingAccessibility = "waiting"
        }
    }

    enum Review {
        static let link = "App Review sign-in"
        static let title = "App Review"
        static let body = "Reviewers can explore KROK with a test account that already holds sample data. No Apple Health data is read or uploaded in this mode."
        static let email = "Email"
        static let password = "Password"
        static let signIn = "Sign in"
        static let exit = "Exit review mode"
        static let oauthDetail = "Reviewers: on the page that opens, use the test account at the bottom instead of Apple, then tap Allow access."
    }

    /// "Help us build a better KROK" (wording approved for the 2026-12 notice; changing it needs a new notice version).
    enum Insights {
        static let title = "Help us build a better KROK"
        static let body = "Share your Apple Health data with our team to help us improve the insights KROK gives you. Turn it off anytime."
        static let whatsIncluded = "What's included ›"
        static let yes = "Sure, count me in"
        static let notNow = "Not now"
        static let detailsTitle = "What's included"
        static let included = [
            "Age, sex, height, weight and body measurements",
            "Your sports and training volume",
            "Sleep, heart rate, HRV, VO2 max, steps",
            "Apps and devices connected to Apple Health",
            "How you use KROK, including the topics you ask about (never your questions)",
            "Rough areas where you work out, never your exact routes or where they start and end",
            "Not your cycle data",
            "Kept while this is on; deleted when you turn it off",
        ]
        static let privacy = "Privacy Policy"
        static let done = "Done"
    }

    /// "Message us" and the top-user card. Short, plain words: many people read them in a second language.
    enum Feedback {
        static let menu = "Message us"
        static let title = "Message us"
        static let body = "Questions, problems or ideas? Tell us."
        static let placeholder = "Your message"
        static let topTitle = "You are a top KROK user"
        static let topBody = "What should we build next?"
        static let topPlaceholder = "Which feature or integration would you like us to add?"
        static let send = "Send"
        static let notNow = "Not now"
        static let cancel = "Cancel"
        static let thanks = "Thank you! We read every message."
        static let emailAsk = "Want a reply? Add your email."
        static let emailPlaceholder = "Your email"
        static let sendEmail = "Send email"
        static let emailSaved = "Thanks! We'll reply by email."
        static let done = "Done"
        static let failed = "Could not send. Check your connection and try again."
        static let badEmail = "Please check your email address."
    }

    /// iOS 27 lets people share only the past 30 days of Apple Health; KROK needs all of it.
    enum History {
        /// Under "Connect to Apple Health" on iOS 27, before Apple's sheet asks.
        static let beforeSheet = "When Apple asks how much data to share, choose All Recorded Data."
        /// The line on Home while only recent data is shared (it opens the explanation).
        static func homeLine(_ date: String) -> String { "KROK can only see your Health data from \(date)." }
        static let homeAction = "Share all of it"
        static let title = "Share your full history"
        static func body(_ date: String) -> String {
            "You chose to share only the past 30 days with KROK. Your AI can't see anything before \(date), so it can't judge your training load or race readiness."
        }
        static let stepsTitle = "To share everything:"
        static let steps = ["Open the Settings app.", "Tap Health, then Data Access & Devices.", "Tap KROK.", "Choose All Recorded Data."]
        static let after = "Then open KROK again. Your older data is sent automatically."
        static let done = "Got it"

        /// "Nov 11", or "Nov 11, 2025" in another year.
        static func date(_ d: Date, now: Date = Date()) -> String {
            let sameYear = Calendar.current.component(.year, from: d) == Calendar.current.component(.year, from: now)
            return sameYear ? d.formatted(.dateTime.month(.abbreviated).day()) : d.formatted(.dateTime.month(.abbreviated).day().year())
        }
    }

    enum Notifications {
        static let title = "Get a nudge from KROK"
        static let body = "We'll let you know when a workout is ready to ask your AI about, if syncing stops, and when we add something new."
        static let allow = "Turn on notifications"
        static let notNow = "Not now"
    }

    /// Final Surge training plan (sheet from the Home row).
    enum FinalSurge {
        static let name = "Final Surge"
        static let connectRow = "Connect Final Surge"
        static let reconnectRow = "Final Surge: sign in again"
        static let title = "Training plan"
        static let intro = "See your coach’s plan in KROK, so your AI can compare it with what you did."
        static let email = "Email"
        static let password = "Password"
        static let connect = "Connect"
        static let connecting = "Connecting…"
        static let loginFooter = "Your Final Surge login. KROK stores it encrypted in the EU, only reads your plan, and deletes it when you disconnect."
        static let notOfficial = "Not an official Final Surge connection. It may pause if their site changes."
        static let disconnect = "Disconnect Final Surge"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "Deletes your Final Surge login and plan from KROK. Nothing changes in Final Surge."
        static let reconnectNeeded = "Final Surge rejected the saved password. Sign in again."
        static let connected = "Connected"
        static let syncing = "Reading your plan…"
        static let problem = "Couldn’t reach Final Surge. KROK will try again."
        static func planned(_ n: Int) -> String { n == 1 ? "1 planned workout" : "\(n) planned workouts" }
        static func updated(_ ago: String) -> String { "updated \(ago)" }
        static let done = "Done"
    }
    /// Intervals.icu: the coach's plan in, workouts out (sheet from the Home chip and both Connections rows). Official
    /// OAuth: sign-in on Intervals.icu's own page. Never says or implies Intervals.icu endorses KROK (API terms cl. 13).
    enum Intervals {
        static let name = "Intervals.icu"
        static let connectRow = "Connect Intervals.icu"
        static let reconnectRow = "Intervals.icu: connect again"
        static let title = "Intervals.icu"
        static let intro = "Bring your coach’s plan from Intervals.icu into KROK, and send your workouts to Intervals.icu automatically."
        static let consentTitle = "Before you connect"
        static let pointSignIn = "You sign in on Intervals.icu’s own page. KROK never sees your password."
        static let pointRead = "KROK reads your calendar (planned workouts and races) so your AI can compare plan and actual."
        static let pointSend = "New workouts go to Intervals.icu Ltd in the UK, with their route, heart rate and stats."
        static let pointStored = "Stored encrypted in the EU, deleted when you disconnect. Workouts already sent stay on Intervals.icu."
        static let consentFooter = "By connecting, you agree that KROK sends this health and location data to Intervals.icu."
        static let connect = "Connect Intervals.icu"
        static let reconnect = "Connect again"
        static let connecting = "Connecting…"
        static let official = "Connected through Intervals.icu’s official sign-in. KROK reads your calendar and adds your workouts; you can also remove it in Intervals.icu under Settings."

        /// The footer says only what the person allowed on Intervals.icu's page.
        static func connectedFooter(readsPlan: Bool, sends: Bool, sendsWellness: Bool = false) -> String {
            var parts: [String] = []
            if readsPlan { parts.append("reads your calendar") }
            if sends { parts.append("adds your workouts") }
            if sendsWellness { parts.append("sends daily wellness") }
            let what: String
            switch parts.count {
            case 0: what = "is connected"
            case 1: what = parts[0]
            case 2: what = "\(parts[0]) and \(parts[1])"
            default: what = "\(parts[0]), \(parts[1]) and \(parts[2])"
            }
            return "Connected through Intervals.icu’s official sign-in. KROK \(what); you can also remove it in Intervals.icu under Settings."
        }
        static let disconnect = "Disconnect Intervals.icu"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "Deletes your Intervals.icu plan from KROK and ends KROK’s access. Workouts already sent stay on Intervals.icu."
        static let reconnectNeeded = "Intervals.icu ended KROK’s access. Connect again to keep your plan and workouts in sync."
        static let connected = "Connected"
        static let syncing = "Reading your plan…"
        static let problem = "Couldn’t reach Intervals.icu. KROK will try again."
        static func planned(_ n: Int) -> String { n == 1 ? "1 planned workout" : "\(n) planned workouts" }
        static func updated(_ ago: String) -> String { "updated \(ago)" }
        /// Shown when the person unticked one half on Intervals.icu's page.
        static let sendOff = "Sending is off: you didn’t allow it on Intervals.icu."
        static let planOff = "Your plan isn’t read: you didn’t allow it on Intervals.icu."
        static let wellnessTitle = "Daily wellness"
        static let wellnessOff = "Daily wellness is off: you didn’t allow wellness access on Intervals.icu."
        static let wellnessRestingHr = "Resting heart rate"
        static let wellnessHrv = "HRV (SDNN)"
        static let wellnessSpo2 = "Blood oxygen (SpO2)"
        static let wellnessFooter = "Sent once a day from Apple Health to Intervals.icu. All metrics start off until you turn them on."
        static let skipLine = "Workouts Intervals.icu already has (from your watch, Strava or another app) are skipped."
        static let alreadyThere = "Already on Intervals.icu"
        static let skipped = "Skipped"
        static let check = "Check Intervals.icu"
        static let syncAgainMessage = "If you deleted this workout on Intervals.icu, you can sync it again. If it’s still there, nothing changes."
        static let checkAgainMessage = "KROK couldn’t confirm Intervals.icu got this workout. Syncing again checks Intervals.icu first, so it’s never added twice."
        static let failedAgainMessage = "Intervals.icu didn’t accept this workout. You can try sending it again."

        static func againMessage(_ status: StravaRowStatus) -> String {
            switch status {
            case .check: checkAgainMessage
            case .failed: failedAgainMessage
            default: syncAgainMessage
            }
        }
        static let done = "Done"

        /// How the sign-in page ended, in plain words (nil for success and for a cancel).
        static func connectMessage(_ result: String) -> String? {
            switch result {
            case "ok", "cancelled": return nil
            case "denied": return "You didn’t allow KROK on Intervals.icu, so nothing was connected."
            case "expired", "pending": return "That took too long. Please try connecting again."
            default: return "Couldn’t connect to Intervals.icu. Please try again."
            }
        }
    }

    /// Polar AccessLink data-in (two authorizations: Full history v4 + Live sync v3).
    enum Polar {
        static let name = "Polar"
        static let title = "Polar"
        static let intro = "Bring your Polar workouts, sleep, Nightly Recharge and Cardio Load into KROK so your AI can read them alongside Apple Health."
        static let pointSignIn = "Uses two quick Polar sign-ins in a row: Full history (past workouts and sleep) and Live sync (automatic updates, Cardio Load and SleepWise). KROK never sees your password."
        static let pointRead = "Reads workouts, sleep, Nightly Recharge, daily steps, body stats and temperature. Never reads ECG or your email."
        static let pointStored = "Stored encrypted in the EU, labelled as Polar, and deleted when you disconnect."
        static let connect = "Connect Polar"
        static let connecting = "Connecting…"
        static let reconnect = "Sign in again"
        static let connectStep = "Connect"
        static let historyTitle = "Full history"
        static let historySubtitle = "Up to 1 year of workouts, sleep and recovery"
        static let liveTitle = "Live sync"
        static let liveSubtitle = "Automatic updates, Cardio Load and SleepWise"
        static let on = "On"
        static let off = "Not connected"
        static let connected = "Connected"
        static let partiallyConnected = "Partially connected"
        static let syncing = "Syncing your Polar data…"
        static let problem = "Couldn’t reach Polar. KROK will try again."
        static let reconnectNeeded = "Polar ended KROK’s access. Sign in again to keep syncing."
        static let partialHint = "Connect both for full history and live updates."
        static let official = "Official Polar AccessLink connection. Read-only; you can also remove KROK at account.polar.com."
        static let disconnect = "Disconnect Polar"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "Deletes your Polar data from KROK and ends KROK’s access. Nothing changes in Polar Flow."
        static let done = "Done"
        static func workouts(_ n: Int) -> String { n == 1 ? "1 workout" : "\(n) workouts" }
        static func updated(_ ago: String) -> String { "Updated \(ago)" }
        static func connectMessage(_ result: String) -> String? {
            switch result {
            case "ok", "cancelled": return nil
            case "denied": return "You didn’t allow KROK on Polar, so nothing was connected."
            case "expired", "pending": return "That took too long. Please try connecting again."
            default: return "Couldn’t connect to Polar. Please try again."
            }
        }
    }

    enum Concept2 {
        static let name = "Concept2"
        static let title = "Concept2 Logbook"
        static let intro = "Connect your Concept2 Online Logbook so your AI can see your RowErg, SkiErg and BikeErg workouts with splits, pace and stroke rate."
        static let pointSignIn = "Opens Concept2’s own sign-in page. KROK never sees your password."
        static let pointRead = "Read-only access to your Logbook results (no profile or contact details). KROK never changes anything."
        static let pointSync = "Syncs workouts already in your Online Logbook (via ErgData or Concept2 Utility). Summaries and splits, not stroke-by-stroke."
        static let connect = "Connect Concept2"
        static let reconnect = "Connect again"
        static let connecting = "Connecting…"
        static let official = "Official Concept2 connection. KROK is not affiliated with Concept2; you can also remove it in Concept2 Logbook under Edit Profile → Applications."
        static let disconnect = "Disconnect Concept2"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "Deletes all imported Concept2 workouts from KROK immediately. Nothing changes in your Concept2 Logbook."
        static let reconnectNeeded = "Concept2 ended KROK’s access. Connect again to keep your workouts up to date."
        static let connected = "Connected"
        static let syncing = "Importing your workouts…"
        static let problem = "Couldn’t reach Concept2. KROK will try again."
        static func workouts(_ n: Int) -> String { n == 1 ? "1 workout" : "\(n) workouts" }
        static func updated(_ ago: String) -> String { "updated \(ago)" }
        static let done = "Done"

        static func connectMessage(_ result: String) -> String? {
            switch result {
            case "ok", "cancelled": return nil
            case "denied": return "You didn’t allow KROK on Concept2, so nothing was connected."
            case "expired", "pending": return "That took too long. Please try connecting again."
            default: return "Couldn’t connect to Concept2. Please try again."
            }
        }
    }
    /// Lyfta: strength workouts, sets, reps and weights (docs/integrations/plans/lyfta.md). Official OAuth (training:read).
    enum Lyfta {
        static let name = "Lyfta"
        static let title = "Lyfta"
        static let intro = "Bring your strength workouts, sets, reps and weights from Lyfta into KROK so your AI can answer questions Apple Health alone can’t."
        static let pointSignIn = "Opens Lyfta’s own sign-in page — KROK never sees your password."
        static let pointRead = "Read-only access to your completed workouts and sets (no profile or contact details)."
        static let pointSync = "Links with Apple Watch strength workouts so nothing is double-counted."
        static let connect = "Connect Lyfta"
        static let reconnect = "Connect Lyfta again"
        static let connecting = "Connecting…"
        static let connected = "Connected"
        static let disconnect = "Disconnect Lyfta"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "KROK deletes all imported Lyfta workouts immediately and stops syncing. Your workouts stay in Lyfta."
        static let reconnectNeeded = "Lyfta access ended. Connect again to keep syncing."
        static let syncing = "Importing your workouts…"
        static let problem = "Couldn’t reach Lyfta. KROK will try again."
        static let official = "Official Lyfta connection. KROK is not affiliated with Lyfta."
        static func workouts(_ n: Int) -> String { n == 1 ? "1 workout" : "\(n) workouts" }
        static func updated(_ ago: String) -> String { "updated \(ago)" }
        static let done = "Done"

        static func connectMessage(_ result: String) -> String? {
            switch result {
            case "ok", "cancelled": return nil
            case "denied": return "You didn’t allow KROK on Lyfta, so nothing was connected."
            case "expired", "pending": return "That took too long. Please try connecting again."
            default: return "Couldn’t connect to Lyfta. Please try again."
            }
        }
    }
    enum Withings {
        static let name = "Withings"
        static let title = "Withings"
        static let intro = "Connect Withings so your AI can see your body composition, sleep, daily activity and workouts. Blood pressure and ECG are not read."
        static let pointSignIn = "Opens Withings’ own sign-in page. KROK never sees your password."
        static let pointRead = "Read-only access to body, sleep, activity and workouts (no profile or contact details). KROK never changes anything."
        static let pointSharedScale = "On shared scales, only measurements assigned to your Withings person profile sync."
        static let connect = "Connect Withings"
        static let reconnect = "Connect again"
        static let connecting = "Connecting…"
        static let official = "Official Withings connection. KROK is not affiliated with Withings."
        static let disconnect = "Disconnect Withings"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "Ends KROK’s access at Withings and deletes all imported Withings data from KROK immediately. Nothing changes in your Withings account."
        static let reconnectNeeded = "Withings ended KROK’s access. Connect again to keep your data up to date."
        static let connected = "Connected"
        static let syncing = "Importing your data…"
        static let problem = "Couldn’t reach Withings. KROK will try again."
        static func summary(days: Int, workouts: Int) -> String {
            let d = days == 1 ? "1 day" : "\(days) days"
            if workouts == 0 { return d }
            let w = workouts == 1 ? "1 workout" : "\(workouts) workouts"
            return "\(d), \(w)"
        }
        static func updated(_ ago: String) -> String { "updated \(ago)" }
        static let done = "Done"

        static func connectMessage(_ result: String) -> String? {
            switch result {
            case "ok", "cancelled": return nil
            case "denied": return "You didn’t allow KROK on Withings, so nothing was connected."
            case "expired", "pending": return "That took too long. Please try connecting again."
            default: return "Couldn’t connect to Withings. Please try again."
            }
        }
    }
    /// The Apple Watch screen (Connections, Data out): how to ask an AI for a workout and the one-time Apple permission.
    enum Watch {
        static let title = "Apple Watch"
        static let done = "Done"
        static let intro = "Ask your AI to design a workout and it shows up in the Workout app on your Apple Watch, with every step and target ready."
        static let tryAsking = "Try asking your AI"
        static let copy = "Copy"
        static let copied = "Copied"
        static let promptRun = "Design me a 45-minute run: 10 minutes easy, 5 × 4 minutes at threshold with 2 minutes jogging, then a cool-down. Put it on my Watch for tomorrow at 7."
        static let promptRunNote = "Your AI shows it first, then sends"
        static let promptBike = "Make a 60-minute bike workout with three 10-minute efforts at 250 watts and put it on my Watch."
        static let promptSwap = "Swap tomorrow’s Watch workout for an easier version."
        static let oneTime = "One-time step"
        static let oneTimeBody = "Apple asks you once to let KROK add workouts to your Watch. Allow it now so the first workout doesn’t have to wait."
        static let allow = "Allow on this iPhone"
        static let allowed = "Allowed"
        static let denied = "Workouts for your Watch are switched off for KROK. Turn them on in iOS Settings, under KROK."
        static let openSettings = "Open iOS Settings"
        static let unsupported = "This iPhone can’t put workouts on an Apple Watch."
        static let notice = "Your AI always shows you the workout and asks before sending. Runs, rides, walks and hikes at first. Workouts arrive when you open KROK."
        static func waiting(_ n: Int) -> String {
            n == 1 ? "1 workout waiting for your iPhone. It lands on your Watch while KROK is open."
                   : "\(n) workouts waiting for your iPhone. They land on your Watch while KROK is open."
        }
    }

    enum Airthings {
        static let name = "Airthings"
        static let title = "Airthings"
        static let intro = "Connect your Airthings monitors so your AI can see radon, CO₂, temperature, humidity and air quality in each room next to your sleep and training."
        static let stepsTitle = "Get your Client ID and Secret"
        static let step1 = "1. Open dashboard.airthings.com and sign in."
        static let step2 = "2. Go to Integrations, then API Integrations, and create a new API client."
        static let step3 = "3. Tick “Read current values” (the read-only box), save, then copy the Client ID and Client Secret here."
        static let clientId = "Client ID"
        static let clientSecret = "Client Secret"
        static let loginFooter = "KROK only reads. The secret is checked once, then stored encrypted on KROK’s EU server. It is never kept on your phone. Airthings offers this key for personal use only."
        static let connect = "Connect Airthings"
        static let connecting = "Connecting…"
        static let official = "KROK is not affiliated with Airthings. You can also delete the API client in your Airthings dashboard."
        static let disconnect = "Disconnect Airthings"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "Deletes your stored Airthings key and all imported Airthings readings from KROK immediately. To end access fully, delete the API client in your Airthings dashboard."
        static let reconnectNeeded = "Airthings no longer accepts your key. Enter a new Client ID and Secret to keep your readings up to date."
        static let connected = "Connected"
        static let syncing = "Importing your readings…"
        static let problem = "Couldn’t reach Airthings. KROK will try again."
        static let done = "Done"
        static func summary(rooms: Int, days: Int) -> String {
            let r = rooms == 1 ? "1 room" : "\(rooms) rooms"
            let d = days == 1 ? "1 day" : "\(days) days"
            return r + ", " + d
        }
        static func updated(_ ago: String) -> String { "updated \(ago)" }
    }
    enum GoogleHealth {
        static let name = "Google Health"
        static let title = "Google Health"
        static let intro = "Connect Google Health so your AI can see your Fitbit or Pixel Watch workouts, sleep, resting heart rate, HRV, SpO2, weight and steps."
        static let pointSignIn = "Opens Google’s own sign-in page. KROK never sees your password."
        static let pointRead = "Read-only: activity, sleep and health measurements. KROK never changes anything in your Google account."
        static let pointBoxes = "On Google’s page, leave all three boxes ticked so KROK can read everything listed above."
        static let connect = "Connect Google Health"
        static let reconnect = "Connect again"
        static let connecting = "Connecting…"
        static let official = "Official Google Health connection. KROK is not affiliated with Google."
        static let disconnect = "Disconnect Google Health"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "Ends KROK’s access at Google and deletes all imported Google Health data from KROK immediately. Nothing changes in your Google account."
        static let reconnectNeeded = "Google ended KROK’s access. Connect again to keep your data up to date."
        static let partial = "You allowed only some of your data. Connect again and tick every box to share the rest."
        static let connected = "Connected"
        static let syncing = "Importing your data…"
        static let problem = "Couldn’t reach Google Health. KROK will try again."
        static func summary(days: Int, workouts: Int) -> String {
            let d = days == 1 ? "1 day" : "\(days) days"
            if workouts == 0 { return d }
            let w = workouts == 1 ? "1 workout" : "\(workouts) workouts"
            return "\(d), \(w)"
        }
        static func updated(_ ago: String) -> String { "updated \(ago)" }
        static let done = "Done"

        static func connectMessage(_ result: String, reason: String?) -> String? {
            switch result {
            case "ok", "cancelled": return nil
            case "denied": return "You didn’t allow KROK at Google, so nothing was connected."
            case "expired", "pending": return "That took too long. Please try connecting again."
            default:
                switch reason {
                case "not_linked": return "This Google account has no Google Health data yet. Set up the Google Health or Fitbit app first, then try again."
                case "no_scope": return "You didn’t allow KROK to read any Google Health data, so nothing was connected."
                default: return "Couldn’t connect to Google Health. Please try again."
                }
            }
        }
    }
    enum Xert {
        static let title = "Xert"
        static let name = "Xert"
        static let done = "Done"
        static let intro = "Automatically send completed Apple Health workouts to your Xert account as FIT files."
        static let pointSignIn = "Sign in on Xert's own page. KROK never sees your Xert password."
        static let pointSend = "Sends completed workouts (power, heart rate, cadence, distance and route) as FIT files."
        static let pointPushOnly = "Send-only: KROK never reads your Xert data or sends it to AI assistants."
        static let connect = "Connect Xert"
        static let connecting = "Connecting…"
        static let reconnect = "Sign in to Xert again"
        static let connected = "Connected to Xert"
        static let connectedLine = "New workouts are sent automatically as FIT files."
        static let reconnectNeeded = "Sign in again to keep sending workouts (requires an active Xert subscription or trial)."
        static let whatToSend = "What to send"
        static let allWorkouts = "All workouts"
        static let someWorkouts = "Only selected types"
        static let selectTypesFooter = "Choose whether every completed workout or only selected sports (such as Cycling) are sent to Xert."
        static let disconnect = "Disconnect Xert"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "KROK will revoke its Xert access immediately. Workouts already sent stay in Xert."
        static let official = "Connected using Xert's official sign-in. KROK is not affiliated with Baron Biosystems / Xert."
        static let denied = "Sign-in was cancelled on Xert."
        static let expired = "That sign-in took too long. Try again."
        static let failed = "Couldn't finish connecting to Xert. Try again."
    }

    enum RideWithGPS {
        static let title = "Ride with GPS"
        static let name = "Ride with GPS"
        static let done = "Done"
        static let intro = "Automatically send completed Apple Health workouts to your Ride with GPS account as FIT files."
        static let pointSignIn = "Sign in on Ride with GPS's own page. KROK never sees your Ride with GPS password."
        static let pointSend = "Sends completed workouts (GPS route, heart rate, power, cadence and distance) as FIT files."
        static let pointPushOnly = "Send-only: KROK never reads your Ride with GPS data or sends it to AI assistants."
        static let connect = "Connect Ride with GPS"
        static let connecting = "Connecting…"
        static let reconnect = "Sign in to Ride with GPS again"
        static let connected = "Connected to Ride with GPS"
        static let connectedLine = "New workouts are sent automatically as FIT files."
        static let reconnectNeeded = "Sign in again to keep sending workouts to Ride with GPS."
        static let whatToSend = "What to send"
        static let allWorkouts = "All workouts"
        static let someWorkouts = "Only selected types"
        static let selectTypesFooter = "Choose whether every completed workout or only selected sports (such as Cycling) are sent to Ride with GPS."
        static let disconnect = "Disconnect Ride with GPS"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "KROK will revoke its Ride with GPS access immediately. Rides already sent stay in Ride with GPS."
        static let official = "Connected using Ride with GPS's official sign-in. KROK is not affiliated with Ride with GPS."
        static let denied = "Sign-in was cancelled on Ride with GPS."
        static let expired = "That sign-in took too long. Try again."
        static let failed = "Couldn't finish connecting to Ride with GPS. Try again."
    }

    enum Nolio {
        static let title = "Nolio"
        static let name = "Nolio"
        static let done = "Done"
        static let intro = "Automatically send completed Apple Health workouts to your Nolio account as FIT files."
        static let pointSignIn = "Sign in on Nolio's own page and allow read & upload access. KROK never sees your Nolio password."
        static let pointSend = "Sends completed workouts (GPS route, heart rate, power, cadence and distance) as FIT files."
        static let pointPushOnly = "Checks recent Nolio sessions only to skip duplicates. Never imports Nolio data or sends it to AI assistants."
        static let connect = "Connect Nolio"
        static let connecting = "Connecting…"
        static let reconnect = "Sign in to Nolio again"
        static let connected = "Connected to Nolio"
        static let connectedLine = "New workouts are sent automatically as FIT files."
        static let reconnectNeeded = "Sign in again to keep sending workouts to Nolio."
        static let whatToSend = "What to send"
        static let allWorkouts = "All workouts"
        static let someWorkouts = "Only selected types"
        static let selectTypesFooter = "Choose whether every completed workout or only selected sports (such as Running or Cycling) are sent to Nolio."
        static let disconnect = "Disconnect Nolio"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "KROK will revoke its Nolio access immediately. Workouts already sent stay in Nolio."
        static let official = "Compatible with Nolio. Connected using Nolio's official sign-in; KROK is not affiliated with Nolio."
        static let denied = "Sign-in was cancelled on Nolio."
        static let missingScope = "Please allow both reading realized workouts and uploading workouts on Nolio so KROK can skip duplicates."
        static let expired = "That sign-in took too long. Try again."
        static let failed = "Couldn't finish connecting to Nolio. Try again."
    }

    enum TrainXhale {
        static let title = "Train xHale"
        static let name = "Train xHale"
        static let done = "Done"
        static let intro = "Automatically send completed Apple Health workouts to your Train xHale diary as FIT files."
        static let pointSignIn = "Sign in on Train xHale's own page and allow upload access. KROK never sees your Train xHale password."
        static let pointSend = "Sends completed workouts (GPS route, heart rate, power, cadence and distance) as FIT files."
        static let pointPushOnly = "Send-only connection: KROK never reads from Train xHale and never shares Train xHale data with AI assistants."
        static let connect = "Connect Train xHale"
        static let connecting = "Connecting…"
        static let reconnect = "Sign in to Train xHale again"
        static let connected = "Connected to Train xHale"
        static let connectedLine = "New workouts are sent automatically as FIT files."
        static let reconnectNeeded = "Sign in again to keep sending workouts to Train xHale."
        static let whatToSend = "What to send"
        static let allWorkouts = "All workouts"
        static let someWorkouts = "Only selected types"
        static let selectTypesFooter = "Choose whether every completed workout or only selected sports (such as Running or Cycling) are sent to Train xHale."
        static let disconnect = "Disconnect Train xHale"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "KROK will revoke its Train xHale access immediately. Workouts already sent stay in Train xHale."
        static let official = "Compatible with Train xHale. Connected using Train xHale's official sign-in; KROK is not affiliated with Train xHale."
        static let denied = "Sign-in was cancelled on Train xHale."
        static let missingScope = "Please allow both write and upload access on Train xHale so KROK can send workouts."
        static let expired = "That sign-in took too long. Try again."
        static let failed = "Couldn't finish connecting to Train xHale. Try again."
    }

    enum Wahoo {
        static let name = "Wahoo"
        static let title = "Wahoo"
        static let intro = "Connect Wahoo so your AI can see your rides, power, Normalized Power, TSS, cadence and power zones."
        static let pointSignIn = "Opens Wahoo’s own sign-in page. KROK never sees your password."
        static let pointRead = "Read-only access to your Wahoo workouts and power zones. KROK never changes anything in Wahoo."
        static let pointCloudOnly = "Reads Wahoo Cloud summaries and zones only — no GPS tracks and no direct KICKR or sensor connection."
        static let connect = "Connect Wahoo"
        static let reconnect = "Connect again"
        static let connecting = "Connecting…"
        static let official = "Official Wahoo Cloud connection. KROK is not affiliated with Wahoo."
        static let disconnect = "Disconnect Wahoo"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "Ends KROK’s access at Wahoo and deletes all imported Wahoo data from KROK immediately. Nothing changes in your Wahoo account."
        static let reconnectNeeded = "Wahoo ended KROK’s access. Connect again to keep your rides up to date."
        static let connected = "Connected"
        static let syncing = "Importing your rides…"
        static let problem = "Couldn’t reach Wahoo. KROK will try again."
        static func summary(workouts: Int, days: Int) -> String {
            let w = workouts == 1 ? "1 workout" : "\(workouts) workouts"
            if days == 0 { return w }
            return "\(w), power zones"
        }
        static func updated(_ ago: String) -> String { "updated \(ago)" }
        static let done = "Done"

        static func connectMessage(_ result: String) -> String? {
            switch result {
            case "ok", "cancelled": return nil
            case "denied": return "You didn’t allow KROK on Wahoo, so nothing was connected."
            case "expired", "pending": return "That took too long. Please try connecting again."
            default: return "Couldn’t connect to Wahoo. Please try again."
            }
        }
    }

    enum Suunto {
        static let name = "Suunto"
        static let title = "Suunto"
        static let intro = "Connect Suunto so your AI can see your Suunto workouts, FIT laps, sleep, recovery and daily activity."
        static let pointSignIn = "Opens Suunto’s own sign-in page. KROK never sees your password."
        static let pointRead = "Read-only access to workouts, FIT laps, sleep, recovery and daily steps. KROK never changes anything in Suunto."
        static let pointCloudOnly = "GPS routes and excluded health categories are never imported or stored."
        static let connect = "Connect Suunto"
        static let reconnect = "Connect again"
        static let connecting = "Connecting…"
        static let official = "Uses Suunto Cloud API OAuth sign-in. KROK is not affiliated with Suunto."
        static let disconnect = "Disconnect Suunto"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "Ends KROK’s access at Suunto and deletes all imported Suunto data from KROK immediately. Nothing changes in your Suunto account."
        static let reconnectNeeded = "Suunto ended KROK’s access. Connect again to keep your workouts and recovery up to date."
        static let connected = "Connected"
        static let syncing = "Syncing your Suunto data…"
        static let problem = "Couldn’t reach Suunto. KROK will try again."
        static func summary(workouts: Int, days: Int) -> String {
            let w = workouts == 1 ? "1 workout" : "\(workouts) workouts"
            let d = days == 1 ? "1 day" : "\(days) days"
            return days == 0 ? w : "\(w), \(d)"
        }
        static func updated(_ ago: String) -> String { "updated \(ago)" }
        static let done = "Done"

        static func connectMessage(_ result: String) -> String? {
            switch result {
            case "ok", "cancelled": return nil
            case "denied": return "You didn’t allow KROK on Suunto, so nothing was connected."
            case "expired", "pending": return "That took too long. Please try connecting again."
            default: return "Couldn’t connect to Suunto. Please try again."
            }
        }
    }

    enum MapMyTracks {
        static let name = "Map My Tracks"
        static let title = "Map My Tracks"
        static let intro = "Send your completed workouts from Apple Health to Map My Tracks as FIT files automatically."
        static let official = "Compatible with Map My Tracks."
        static let connect = "Connect Map My Tracks"
        static let connecting = "Connecting…"
        static let reconnect = "Connect again"
        static let disconnect = "Disconnect Map My Tracks"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "Ends KROK’s access at Map My Tracks. Workouts already on Map My Tracks stay there."
        static let reconnectNeeded = "Map My Tracks ended KROK’s access. Connect again to resume sending workouts."
        static let connected = "Connected"
        static let connectedLine = "Sending completed workouts to your private Map My Tracks feed."
        static let whatToSend = "What to send"
        static let allWorkouts = "All workouts"
        static let someWorkouts = "Some workouts"
        static let selectTypesFooter = "Sent automatically after each workout finishes with its GPS route, heart rate and stats as a private Map My Tracks activity."
        static let pointSignIn = "You sign in directly on Map My Tracks. KROK never sees your Map My Tracks password."
        static let pointSend = "Each completed workout goes to Tinderhouse Ltd (Map My Tracks, UK) as a private FIT file."
        static let pointPushOnly = "KROK only sends workouts — it never reads your Map My Tracks data or shares it with AI assistants."
        static let denied = "You didn’t allow KROK on Map My Tracks, so nothing was connected."
        static let expired = "That took too long. Please try connecting again."
        static let failed = "Couldn’t connect to Map My Tracks. Please try again."
        static let done = "Done"
    }

    enum MapMyFitness {
        static let name = "MapMyFitness"
        static let title = "MapMyFitness"
        static let intro = "Send your completed workouts from Apple Health to MapMyFitness automatically."
        static let official = "Compatible with MapMyFitness."
        static let connect = "Connect MapMyFitness"
        static let connecting = "Connecting…"
        static let reconnect = "Connect again"
        static let disconnect = "Disconnect MapMyFitness"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "Ends KROK’s access at MapMyFitness. Workouts already on MapMyFitness stay there."
        static let reconnectNeeded = "MapMyFitness ended KROK’s access. Connect again to resume sending workouts."
        static let connected = "Connected"
        static let connectedLine = "Sending completed workouts to your private MapMyFitness log."
        static let whatToSend = "What to send"
        static let allWorkouts = "All workouts"
        static let someWorkouts = "Some workouts"
        static let selectTypesFooter = "Sent automatically after each workout finishes with its GPS route, heart rate and stats as a private MapMyFitness workout."
        static let pointSignIn = "You sign in directly on MapMyFitness. KROK never sees your MapMyFitness password."
        static let pointSend = "With your explicit consent (GDPR Art. 9(2)(a) & 49(1)(a)), completed workouts go to Outside Interactive, Inc. (MapMyFitness, US), which may not offer EU-level data protection, as private workouts."
        static let pointPushOnly = "KROK only checks recent MapMyFitness workout times in memory to avoid duplicates — it never stores MapMyFitness data or shares it with AI assistants."
        static let denied = "You didn’t allow KROK on MapMyFitness, so nothing was connected."
        static let expired = "That took too long. Please try connecting again."
        static let failed = "Couldn’t connect to MapMyFitness. Please try again."
        static let done = "Done"
    }

    enum Garmin {
        static let name = "Garmin Connect"
        static let title = "Garmin Connect"
        static let intro = "Import your Garmin Connect account export ZIP on your iPhone so your AI can read your Garmin history."
        static let pointOnDevice = "Processed directly on your iPhone — KROK never uploads your raw ZIP, GPS routes or email."
        static let pointExcluded = "Excludes ECG, blood pressure, cycle tracking, glucose and medications automatically."
        static let pointHow = "Request your export at garmin.com/account/datamanagement, download the ZIP on this iPhone, then pick it below."
        static let importZip = "Import Garmin export ZIP"
        static let importNewer = "Import newer export"
        static let importing = "Reading & importing export…"
        static let remove = "Remove Garmin data"
        static let removeConfirm = "Remove data"
        static let removeMessage = "Deletes all imported Garmin Connect workouts and daily data from KROK immediately. Nothing changes in your Garmin account."
        static let connected = "Imported"
        static let syncing = "Importing your export…"
        static let problem = "Couldn’t finish reading that export. Try again."
        static let official = "On-device export importer. Not affiliated with Garmin."
        static let unreadableFile = "Couldn’t open that ZIP file from Files. Check that it is downloaded locally and try again."
        static let notAGarminExport = "That ZIP didn’t look like a Garmin Connect data export (missing DI_CONNECT files)."
        static let emptyExport = "No Garmin workouts or daily records were found inside that export."
        static let corruptArchive = "Couldn’t read that ZIP archive. Make sure the download completed before importing."
        static func summary(workouts: Int, days: Int, skippedFiles: Int) -> String {
            let w = workouts == 1 ? "1 workout" : "\(workouts) workouts"
            let d = days == 1 ? "1 day" : "\(days) days"
            var parts = [w, d]
            if skippedFiles > 0 {
                parts.append(skippedFiles == 1 ? "1 excluded file skipped" : "\(skippedFiles) excluded files skipped")
            }
            return parts.joined(separator: ", ")
        }
        static func updated(_ ago: String) -> String { "imported \(ago)" }
        static let done = "Done"
    }

    enum Strava {
        static let name = "Strava"
        /// Spoken on Home; the link itself just says "Strava".
        static let connectRow = "Sync workouts to Strava"
        static let pendingRow = "Strava: a workout type needs your answer"
        static let reconnectRow = "Strava: connect again"
        static let title = "Strava"
        static let intro = "Sync your workouts to Strava automatically."
        static let compatible = "Compatible with Strava"
        static let connect = "Connect with Strava"
        static let connecting = "Connecting…"
        static let consentTitle = "Before you connect"
        static let consentWhat = "Each workout goes to Strava, Inc. in the US, with its route, heart rate and stats."
        static let consentVisibility = "Your Strava privacy settings decide who sees it."
        static let consentStop = "Disconnect any time. Synced workouts stay on Strava."
        static let consentFooter = "By connecting, you agree that KROK sends this health and location data to Strava."
        static let sendTitle = "Automatically sync"
        static let allWorkouts = "All workouts"
        static let chooseTypes = "Some workouts"
        static let loadingTypes = "Loading your workout types…"
        static let noTypes = "No workouts yet."
        static let waitingTitle = "Needs your answer"
        static func askType(_ type: String) -> String { "Sync \(type) workouts to Strava?" }
        static let askFooter = "Skipped if you don’t answer within 7 days."
        static let yes = "Sync"
        static let no = "Don’t sync"
        static let recentRow = "Recent workouts"
        static let recentTitle = "Recent workouts"
        /// "past year", "past 2 years", or "last 90 days" (the server sets how far back).
        static func recentSpan(_ days: Int) -> String {
            if days % 365 == 0 { let years = days / 365; return years == 1 ? "past year" : "past \(years) years" }
            return days == 1 ? "last day" : "last \(days) days"
        }
        static func recentFooter(days: Int, max: Int) -> String { "The \(recentSpan(days)), up to \(max) workouts." }
        static func recentEmpty(days: Int) -> String { "No workouts in the \(recentSpan(days))." }
        static let recentLoading = "Loading workouts…"
        static let sync = "Sync"
        static let syncingNow = "Syncing…"
        static let synced = "Synced"
        static let failed = "Failed"
        static let check = "Check Strava"
        static let cantSync = "Can’t sync"
        static let already = "Already on Strava"
        static let syncAgain = "Sync again"
        static let syncAgainMessage = "If you deleted this workout on Strava, you can sync it again. If it’s still there, nothing changes."
        static let syncedAgain = "Synced to Strava again"
        static let save = "Save"
        static let cancel = "Cancel"
        static let discardTitle = "Discard your changes?"
        static let discard = "Discard changes"
        static let keepEditing = "Keep editing"
        static let disconnect = "Disconnect Strava"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "KROK stops syncing. Synced workouts stay on Strava."
        static let reconnectNeeded = "Strava access ended. Connect again to keep syncing."
        static let connected = "Connected"
        static let capacityFull = "Strava sync is in a small test that’s full right now. Please try again later."
        static let done = "Done"

        /// The connect page's answer, in plain words (nil for success and for a cancel).
        static func connectMessage(_ result: String) -> String? {
            switch result {
            case "ok", "cancelled": return nil
            case "expired": return "That took too long. Please try connecting again."
            case "missing_write_scope": return "Strava didn’t give KROK permission to upload workouts. Connect again and leave “Upload your activities” ticked."
            case "capacity_full": return capacityFull
            default: return "Couldn’t connect to Strava. Please try again."
            }
        }

        /// The words on the right of a row in "Recent workouts".
        static func status(_ status: StravaRowStatus) -> String {
            switch status {
            case .sync: return sync
            case .syncing: return syncingNow
            case .synced: return synced
            case .already: return already
            case .failed: return failed
            case .check: return check
            case .cantSync: return cantSync
            case .alreadyThere: return Intervals.skipped
            }
        }

        /// Why a workout can't sync, under its date (short; the phone's own reasons).
        static func cantSyncReason(_ reason: String) -> String {
            switch reason {
            case "strava_origin": return "Recorded by Strava"
            case "manual_entry": return "Entered by hand"
            case "unknown_source": return "App not recognised yet"
            case "unsupported_type": return "Type not supported yet"
            case "new_type": return "Waiting for your answer"
            case "not_found": return "No longer in Apple Health"
            default: return "Not synced"
            }
        }

        static func notificationTitle(_ type: String) -> String { askType(type) }
        static let notificationBody = "A new workout type. Tap to choose."
    }

    /// The Connections screen and new home (docs/integrations/connections-hub.md). Each line fits on one line.
    enum Connections {
        static let title = "Connections"
        static let done = "Done"
        static let assistants = "AI assistants"
        static let dataIn = "Data in"
        static let dataOut = "Data out"
        static let appleHealth = "Apple Health"
        static let on = "On"
        static let connect = "Connect"
        static let request = "Request"
        static let requested = "Requested"
        static let syncing = "Importing your plan"
        static let syncingData = "Syncing your data"
        static let syncingWorkouts = "Importing your workouts"
        static let sending = "Sending your workouts"
        static let bringsPlan = "Brings in your planned workouts"
        static let bringsPolar = "Workouts, sleep and recovery"
        static let polarLimitation = "Two quick sign-ins"
        static let bringsErgs = "Brings in your erg workouts"
        static let concept2Limit = "Reads workouts in your Online Logbook"
        static let bringsStrengthSets = "Brings in your strength sets"
        static let lyftaLimit = "Reads completed workouts and sets"
        static let bringsWithings = "Brings in body, sleep & workouts"
        static let withingsLimit = "Only measurements assigned to your profile"
        static let bringsGoogleHealth = "Brings in Fitbit sleep, HRV & workouts"
        static let googleHealthLimit = "Needs the Google Health or Fitbit app set up"
        static let bringsAirthings = "Brings in radon, CO₂ & room climate"
        static let airthingsLimit = "Needs an Airthings monitor and your own API key"
        static let bringsWahoo = "Brings in rides, power & zones"
        static let wahooLimit = "Cloud workouts and zones only — no direct sensors"
        static let bringsSuunto = "Brings in workouts, sleep & recovery"
        static let suuntoLimit = "Reads Suunto Cloud workouts, laps, sleep & recovery — no GPS routes"
        static let bringsGarmin = "Brings in your Garmin history via export ZIP"
        static let garminLimitation = "Requires downloading your ZIP export from garmin.com"
        static let sendsWorkouts = "Sends your finished workouts"
        static let watchRole = "Your AI builds workouts for it"
        static let setUp = "Set up"
        /// Intervals.icu (data out): Apple Health has no sets or reps, so a strength workout goes as time and heart rate only.
        static let noStrengthSets = "Strength sets aren’t sent"
        static let signInAgain = "Sign in again"
        static let questionWaiting = "A question is waiting"
        static let assistantRole = "Can read your data when you ask"
        static func onCount(_ n: Int) -> String { "\(n) on" }
        static func needYou(_ n: Int) -> String { "\(n) needs you" }
        static let requestFoot = "Tap Request on a service you want. We build the most requested first."
        // Spoken by VoiceOver.
        static func spokenRow(_ name: String, _ state: String) -> String { "\(name), \(state)" }
        static let spokenNotYet = "not in KROK yet"
        static let spokenRequested = "requested"
        static let spokenNotConnected = "not connected"

        // Home
        static let connectYourAI = "Connect your AI"
    }

    /// Home's question (the questions themselves are in shared/try-asking.json).
    enum TryAsking {
        static let header = "TRY ASKING"
        static let headerNone = "SOON YOU CAN ASK YOUR AI"
        static let copy = "Copy prompt"
        /// Said by VoiceOver only; on screen the copy button turns into the Open links.
        static let copied = "Copied"
        static let openWord = "Open"
        static let swipeHint = "Swipe left or right for another question"
        static func open(_ ai: String) -> String { "Open \(ai)" }
    }

    /// The status line under the KROK logo on the new Home.
    enum StatusLine {
        static func tapForDetails(_ s: String) -> String { "\(s) · tap for details" }
        static func limited(_ date: String) -> String { "KROK sees your data from \(date) · tap to fix" }
        static func needsYou(_ name: String) -> String { "\(name) needs you · tap to fix" }
        static let recentReady = "Recent workouts are ready to ask about"
        static let checking = "Checking for new data…"
    }

    enum Settings {
        static let title = "Settings"
        static let insightsToggle = "Help us build a better KROK"
        static let notifications = "Notifications"
        static let notificationsFooter = "Workout nudges, sync alerts and news about new features."
        static let notificationsOff = "Notifications are off for KROK in iPhone Settings."
        static let openSettings = "Open iPhone Settings"
        static let crash = "Share crash reports"
        static let crashFooter = "Helps us fix crashes. Never contains your health data."
        static let exportButton = "Export workouts"
        static let exportFooter = "Save a workout as FIT, GPX or CSV, or add it to your iOS Calendar."
        static let done = "Done"
    }

    enum Export {
        static let title = "Export workouts"
        static let done = "Done"
        static let workoutSection = "Recent workouts"
        static let emptyWorkouts = "No workouts found in the last 30 days."
        static let optionsSection = "File export"
        static let formatLabel = "Format"
        static let trimLabel = "Trim start & end"
        static let trimFooter = "Trims GPS points near the start and end of a route so shared files don't reveal your home address."
        static let shareButton = "Share file"
        static let shareFooter = "Built on your iPhone and shared only where you choose. Never saved to iCloud Drive."
        static let calendarSection = "iOS Calendar"
        static let calendarButton = "Add to Calendar"
        static let calendarFooter = "Uses write-only calendar access so KROK can add this workout without reading your existing events."
        static let calendarSaved = "Added to your iOS Calendar."
        static let calendarDenied = "Calendar access is off. Allow \"Add Events Only\" for KROK in iPhone Settings."
        static let calendarUnavailable = "No default calendar is set on this iPhone."
    }

    enum Menu {
        static let settings = "Settings"
        static let help = "Help & Support"
        static let privacy = "Privacy Policy"
        static let logOut = "Log out"
        static let deleteAll = "Delete All My Data"
        static let speedTest = "Run speed test (pauses sync)"
        static let signIn = "Sign in with Apple"
    }

    enum LogOut {
        static let title = "Log out of KROK?"
        static let message = "Your data and your AI connections stay as they are. Sign in with the same Apple Account to come back."
        static let confirm = "Log out"
    }

    enum Delete {
        static let title = "Delete all your data from KROK?"
        static let message = "Connected assistants lose access immediately and your copy on our servers is erased. Apple Health itself is not changed."
        static let confirm = "Delete All My Data"
    }

    enum Sheet {
        static let close = "Close"
        static func connectTitle(_ name: String) -> String { "Connect \(name)" }
        static func consentTitle(_ name: String) -> String { "Share your data with \(name)?" }
        static func consentLead(_ name: String, _ company: String) -> String {
            "If you allow it, \(company)’s \(name) can read this data from KROK whenever you ask it a question:"
        }
        static let consentItems = [
            "Workouts: type, time, distance, energy, heart rate and other measurements",
            "GPS routes of outdoor workouts (the first and last 300 m are hidden)",
            "Daily and hourly summaries: sleep, heart rate, heart rate variability, steps and activity",
            "Nutrition, cycle tracking and profile (age, sex), if you allowed them in Apple Health",
            "Race goals you entered in KROK",
        ]
        static func consentRecipient(_ name: String, _ company: String) -> String {
            "Who receives it: \(company), the company that runs \(name). \(company) handles it under its own privacy policy."
        }
        static let consentControl = "Nothing is shared until you tap Allow. You can disconnect at any time to stop access."
        static func companyPrivacy(_ company: String) -> String { "\(company) privacy policy" }
        static let krokPrivacy = "KROK privacy policy"
        static let allow = "Allow"
        static let dontAllow = "Don’t Allow"
        static let continueButton = "Continue"
        static func waiting(_ name: String) -> String { "Waiting for \(name) to connect…" }
        static func isSetUp(_ name: String) -> String { "\(name) is set up" }
        static func connectedBody(_ name: String) -> String {
            "Ask \(name) about your runs, rides, heart rate zones, pace and recovery. It reads your workout data only when you ask."
        }
        static func disconnect(_ name: String) -> String { "Disconnect \(name)" }
        static func disconnectTitle(_ name: String) -> String { "Disconnect \(name)?" }
        static let disconnectConfirm = "Disconnect"
        static func disconnectMessage(_ name: String) -> String {
            "\(name) will immediately lose access. You can also remove the KROK connector in \(name)’s settings."
        }
        static func authorizeTitle(_ name: String) -> String { "Authorize KROK in \(name)" }
        static let oauthSignInTitle = "Sign in with Apple"
        static let oauthSignInDetail = "Use the same Apple Account, then tap Allow access."
        static func pluginOpenTitle(_ name: String) -> String { "Open KROK in \(name)" }
        static func pluginOpenButton(_ name: String) -> String { "Open in \(name)" }
        static let pluginConnectTitle = "Tap Connect"
        static let pluginConnectDetail = "On the KROK page, tap Connect."
        // Assistants that add KROK only on a computer (Gemini).
        static let computerNoteTitle = "Do this on a computer"
        static func computerNoteDetail(_ name: String) -> String {
            "\(name) only lets you add KROK in a web browser on a computer. After that, KROK also works in the \(name) app on your phone."
        }
        static let computerOpenTitle = "Open this link on your computer"
        static let copyLink = "Copy link"
        static let linkCopied = "Link copied"
        static let sendLink = "Send link"
        static func computerAddTitle(_ name: String) -> String { "Add KROK in \(name)" }
        static let computerAddDetail = "Sign in to Google. KROK is already filled in, so just confirm."
        static let computerSignInDetail = "Use the same Apple Account, then click Allow access."
        static let computerAccountNote = "Needs a personal Google account (not a work or school one)."
        static func connectedTitle(_ name: String) -> String { "\(name) is connected" }
        static func connectedLead(_ name: String) -> String { "\(name) can read the Apple Health data you chose to share." }
        static let askYourAI = "ASK YOUR AI"
        static let exampleQuestions = [
            "How did my last long run go?",
            "Is my sleep better or worse than usual?",
            "What were my km splits on Sunday’s run?",
        ]
        static let genericError = "Something went wrong. Please try again."
    }

    enum Metric {
        static let heartRateLabel = "heart rate readings"
        static let heartRateCaption = "From every time you wore your watch."
        static let workoutsLabel = "workouts"
        static let workoutsCaption = "From your first to your latest."
        static let stepsLabel = "steps"
        static func stepsCaption(_ marathons: String) -> String { "≈ \(marathons) marathons on foot" }
        static let stepsFallback = "Every step counts."
        static let walkRunLabel = "km walked and run"
        static func walkRunCaption(_ percent: String) -> String { "\(percent)% of the way around Earth" }
        static let walkRunFallback = "Every kilometre counts."
        static let sleepLabel = "hours of sleep tracked"
        static func sleepCaption(_ years: String) -> String { "≈ \(years) years asleep" }
        static let sleepFallback = "Night after night."
        static let caloriesLabel = "active calories burned"
        static func caloriesCaption(_ slices: String) -> String { "≈ \(slices) slices of pizza" }
        static let caloriesFallback = "Every bit of effort."
        static let trainingLabel = "hours of training"
        static func trainingCaption(_ days: String) -> String { "≈ \(days) days non-stop" }
        static let trainingFallback = "Hours well spent."
        static let historyLabel = "days of history"
        static func historyCaption(_ since: String) -> String { "Back to \(since)." }
        static let gpsLabel = "GPS points"
        static let gpsCaption = "Mapping all your workout routes."
        static let climbedLabel = "metres climbed"
        static func climbedCaption(_ everests: String) -> String { "≈ \(everests)× Mount Everest" }
        static let climbedFallback = "Every metre uphill."
        static let heartbeatsLabel = "workout heartbeats"
        static let heartbeatsCaption = "That’s a lot of extra beats!"
        static let hrvLabel = "days of HRV tracked"
        static let hrvCaption = "Your recovery is just as important."
        static let cycledLabel = "km cycled"
        static func cycledCaption(_ tours: String) -> String { "≈ \(tours) Tours de France" }
        static let cycledFallback = "Every ride adds up."
        static let swumLabel = "km swum"
        static func swumCaption(_ lengths: String) -> String { "≈ \(lengths) Olympic pool lengths" }
        static let swumFallback = "Lap by lap."
        static let activeDaysLabel = "days with a workout"
        static let activeDaysCaption = "Showing up, day after day."
        static let typesLabel = "workout types"
        static let typesCaption = "Tracking everything that you’re into."
    }
}

