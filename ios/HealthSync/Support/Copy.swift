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
        static let recentReady = "Your recent workouts are ready. You can already ask Claude or ChatGPT about them."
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
        static let homeLink = "Questions or ideas? Message us"
        static let welcomeLink = "Questions? Message us"
        static let title = "Message us"
        static let body = "Questions, problems or ideas? Tell us."
        static let placeholder = "Your message"
        static let topTitle = "You are a top KROK user"
        static let topBody = "Thank you for using KROK so much. What feature should we build next?"
        static let topPlaceholder = "Your idea"
        static let emailToggle = "Email me about this"
        static let emailPlaceholder = "Your email"
        static let noHealthDetails = "Please don't write health details."
        static let send = "Send"
        static let notNow = "Not now"
        static let cancel = "Cancel"
        static let thanks = "Thank you! We read every message."
        static let done = "Done"
        static let failed = "Could not send. Check your connection and try again."
        static let badEmail = "Please check your email address."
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
        static let intro = "Connect Final Surge so your AI can see the workouts your coach planned, with their notes, and compare them with what you actually did."
        static let email = "Email"
        static let password = "Password"
        static let connect = "Connect"
        static let connecting = "Connecting…"
        static let loginFooter = "Use the email and password you sign in to Final Surge with. KROK keeps them encrypted on its EU server, uses them only to read your plan, and deletes them when you disconnect. KROK never changes anything in Final Surge."
        static let forgot = "Forgot your Final Surge password?"
        static let notOfficial = "Final Surge hasn’t built this connection with KROK. If Final Surge changes its website, reading your plan may stop working for a while."
        static let disconnect = "Disconnect Final Surge"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "KROK deletes your Final Surge login and every planned workout it stored. Nothing changes in Final Surge."
        static let reconnectNeeded = "Final Surge no longer accepts the saved password. Sign in again to keep your plan up to date."
        static let syncing = "Reading your plan from Final Surge…"
        static let problem = "Couldn’t read Final Surge just now. KROK will try again automatically."
        static func planned(_ n: Int) -> String { n == 1 ? "1 planned workout" : "\(n) planned workouts" }
        static func updated(_ ago: String) -> String { "Updated \(ago)" }
        static let done = "Done"
    }

    enum Strava {
        static let name = "Strava"
        static let connectRow = "Send workouts to Strava"
        static let pendingRow = "Strava: a workout needs your answer"
        static let reconnectRow = "Strava: connect again"
        static let title = "Strava"
        static let intro = "KROK can send your new workouts from Apple Health to Strava automatically, including workouts recorded by other apps, which Strava doesn’t pick up from Apple Health on its own."
        static let compatible = "Compatible with Strava"
        static let connect = "Connect with Strava"
        static let connecting = "Connecting…"
        static let consentTitle = "Before you connect"
        static let consentWhat = "What is sent: for each new workout, its type, times, GPS route, heart rate, power, cadence, distance, elevation and calories."
        static let consentWho = "Who gets it: Strava, Inc. in the United States. Strava decides how it uses your workouts under its own privacy policy."
        static let consentAuto = "When: automatically, a few minutes after each new workout. Workouts from before you connect are never sent."
        static let consentVisibility = "Who sees them on Strava: your Strava default. Check it in Strava under Settings › Privacy Controls › Activities before you connect."
        static let consentStop = "How to stop: disconnect here at any time. Workouts already on Strava stay there; delete them in Strava."
        static let consentFooter = "By connecting, you agree that KROK sends these health and location details to Strava."
        static let sendTitle = "What KROK sends"
        static let allWorkouts = "All workouts"
        static let chooseTypes = "Choose workout types"
        static let typesFooter = "Your own workout types, most frequent first. When you record a new type, KROK asks before sending it."
        static let noTypes = "Your workout types appear here once KROK has read your workouts."
        static let skipApple = "Skip Apple workouts that Strava can import"
        static let skipAppleOnFooter = "Strava already imports workouts recorded by Apple’s Workout app and Fitness+ from Apple Health."
        static let skipAppleOffFooter = "Turn off Strava’s own Apple Health upload in the Strava app, or you may get duplicate workouts or lose Fitness+ details."
        static let waitingTitle = "Needs your answer"
        static func askType(_ type: String) -> String { "Send \(type) workouts to Strava?" }
        static let askFooter = "If you don’t answer within 7 days, KROK doesn’t send it."
        static let yes = "Send"
        static let no = "Don’t send"
        static let recentTitle = "Recent workouts"
        static let noRecent = "New workouts appear here once KROK sends them."
        static let editsFooter = "Changes you make in Apple Health after a workout was sent don’t reach Strava."
        static let disconnect = "Disconnect Strava"
        static let disconnectConfirm = "Disconnect"
        static let disconnectMessage = "KROK stops sending workouts and removes its access to your Strava account. Workouts already on Strava stay there."
        static let reconnectNeeded = "Strava no longer accepts KROK’s access. Connect again to keep sending workouts."
        static let connected = "Connected. New workouts are sent automatically."
        static let capacityFull = "Sending to Strava is in a small test and is full right now. Please try again later."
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

        /// One line per workout in the recent list (KROK's own record, never Strava's data).
        static func state(_ state: String, reason: String?) -> String {
            switch state {
            case "processed": return "On Strava"
            case "duplicate": return "Already on Strava"
            case "claimed", "posted": return "Sending…"
            case "delivery_unknown": return "Check Strava: KROK isn’t sure it arrived"
            case "failed": return "Strava couldn’t take this workout"
            default: return "Sending…"
            }
        }

        /// Why a workout is waiting or was not sent (the phone's own reasons).
        static func local(_ reason: String?) -> String {
            switch reason {
            case "new_type": return "Waiting for your answer"
            case "unknown_source": return "Not sent: KROK can’t tell which app recorded it yet"
            case "unsupported_type": return "Not sent: this workout type isn’t supported yet"
            case "strava_origin": return "Not sent: it came from Strava"
            case "manual_entry": return "Not sent: entered by hand"
            case "apple_native", "apple_native_skipped": return "Skipped: Strava imports Apple workouts itself"
            case "type_not_selected": return "Skipped: type not chosen"
            case "no_answer": return "Skipped: no answer within 7 days"
            case "waiting_route": return "Waiting for the GPS route"
            case "not_synced_yet": return "Waiting for KROK’s sync"
            case "not_synced": return "Not sent: it never reached KROK’s server"
            case "file_rejected": return "Not sent: KROK couldn’t build a correct file"
            case "not_found": return "Not sent: no longer in Apple Health"
            case "before_connect": return "Not sent: recorded before you connected"
            case "overlaps_strava_copy", "overlaps_apple_workout": return "Skipped: already on Strava"
            default: return "Waiting to send"
            }
        }

        static func notificationTitle(_ type: String) -> String { askType(type) }
        static let notificationBody = "It’s a new workout type for KROK. Tap to choose."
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
        static let done = "Done"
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
        static let message = "Your data and your Claude and ChatGPT connections stay as they are. Sign in with the same Apple Account to come back."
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
        static let copyLink = "Copy link"
        static let copied = "Copied"
        static func openSite(_ site: String) -> String { "Open \(site)" }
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
        static let oauthCopyTitle = "Copy your KROK link"
        static let oauthOpenTitle = "Open Claude’s connectors"
        static let oauthOpenDetail = "At the top right, tap “+ Add”, then choose:"
        static let oauthChoice = "Add custom connector"
        static let oauthFormTitle = "Fill in the form"
        static let oauthFormDetail = "Then tap Add."
        static let oauthName = "Name"
        static let oauthAppName = "KROK"
        static let oauthLinkField = "Connection"
        static let oauthYourLink = "Your KROK link"
        static let oauthSignInTitle = "Sign in with Apple"
        static let oauthSignInDetail = "Use the same Apple Account, then tap Allow access."
        static let pluginSignInTitle = "Sign in with Apple first"
        static func pluginSignInBody(_ name: String) -> String {
            "\(name) finds your data through your Apple Account. Sign in here, then use the same Apple Account in \(name)."
        }
        static func pluginOpenTitle(_ name: String) -> String { "Open KROK in \(name)" }
        static func pluginOpenButton(_ name: String) -> String { "Open in \(name)" }
        static let pluginConnectTitle = "Tap Connect"
        static let pluginConnectDetail = "On the KROK page, tap Connect."
        static let copy = "Copy"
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

