/**
 * KROK product analytics contract.
 *
 * This module is intentionally boring: every accepted event and property is enumerated here.
 * Analytics must never receive Health values, routes, workout metadata, free text, connector
 * secrets, email addresses, or Apple identifiers.
 */

export const PRODUCT_EVENTS = [
  'app_opened',
  'health_connect_started',
  'health_connected',
  'apple_linked',
  'sync_finished',
  /** Sent by the throwaway install account right before the app switches to the account the Apple ID already owns. */
  'account_restored',
  /** Latest coarse device facts (iOS major version, region bucket). Overwrites the previous values; never stored as an event row. */
  'device_reported',
  /** A screen was shown (screen: SCREENS). */
  'screen_viewed',
  /** Answer on the "Help us build a better KROK" screen (answer: INSIGHTS_ANSWERS); the consent itself is recorded by setInsightsConsent. */
  'insights_answered',
  /** Answer to the notification pre-prompt and Apple's prompt (answer: NOTIFICATION_ANSWERS). */
  'notifications_answered',
  /** A KROK notification was tapped (type: NOTIFICATION_TYPES). */
  'notification_opened',
  /** Optional reason picked after disconnecting or deleting (reason: EXIT_REASONS); never free text. */
  'exit_reason',
  // Strava push pilot (docs/STRAVA.md). KROK's own actions and choices only: nothing Strava returned.
  /** The user tapped Connect with Strava. */
  'strava_connect_started',
  /** How connecting ended (answer: STRAVA_CONNECT_RESULTS). */
  'strava_connect_result',
  /** The user changed what is pushed (stravaMode, typesBucket). skipAppleNative: old rows from app 1.2.3 only. */
  'strava_settings_changed',
  /** Answer to "Send <type> workouts to Strava?" (answer: STRAVA_PROMPT_ANSWERS). */
  'strava_new_type_prompt',
  /** What the phone decided for one new workout (decision: STRAVA_DECISIONS; category only for "Help us build a better KROK"). */
  'strava_push_decision',
  /** Strava was disconnected (reason: STRAVA_DISCONNECT_REASONS). */
  'strava_disconnected',
  /** Server only: KROK handed a workout file to Strava (latency: STRAVA_LATENCY). */
  'strava_handed_over',
  /** Server only: KROK could not hand a file over yet and the phone will retry (reason: STRAVA_PRE_SUBMIT_REASONS). */
  'strava_pre_submit_failed',
  /** A button or switch was used (action: ACTIONS). Which control only; never what was typed or any Health value. */
  'action_tapped',
  /** The app went to the background (length: SESSION_LENGTHS, how long it was open, in coarse buckets). */
  'app_backgrounded',
  /** Server only: "Not now" on the top-user card ("What should we build next?"). Name and time only. */
  'top_user_card_dismissed',
] as const;

export const STRAVA_CONNECT_RESULTS = ['ok', 'cancelled', 'expired', 'missing_write_scope', 'capacity_full', 'error'] as const;
export const STRAVA_PROMPT_ANSWERS = ['yes', 'no', 'timeout'] as const;
/** removed_on_strava: server only, the athlete removed KROK in Strava's own settings (strava/deauth.ts). */
export const STRAVA_DISCONNECT_REASONS = ['user', 'reconnect_needed', 'removed_on_strava'] as const;
export const STRAVA_DECISIONS = ['queued', 'skipped_type', 'skipped_apple_native', 'held_new_type', 'held_unknown_source', 'held_unsupported', 'blocked_strava_origin', 'blocked_manual'] as const;
export const STRAVA_MODES = ['all', 'types'] as const;
export const STRAVA_TYPE_BUCKETS = ['0', '1', '2-3', '4+'] as const;
/** Coarse sport groups; recorded only for people who said yes to "Help us build a better KROK". */
export const STRAVA_CATEGORIES = ['run', 'ride', 'walk_hike', 'swim', 'strength', 'other'] as const;
export const STRAVA_LATENCY = ['under_5m', 'under_1h', 'under_1d', 'over_1d'] as const;
export const STRAVA_PRE_SUBMIT_REASONS = ['network', 'server', 'rate_limited', 'token'] as const;
/** Events only the server writes; the app may not send them. */
export const SERVER_ONLY_EVENTS: ReadonlySet<string> = new Set(['strava_handed_over', 'strava_pre_submit_failed', 'top_user_card_dismissed']);
/** Strava events with more than one property, kept as an event stream. */
export const STRAVA_STREAM_EVENTS: ReadonlySet<string> = new Set(['strava_connect_started', 'strava_settings_changed', 'strava_push_decision', 'strava_handed_over', 'strava_pre_submit_failed']);

/** Coarse sport group of an Apple activity name. */
export function stravaCategory(actName: string): (typeof STRAVA_CATEGORIES)[number] {
  const a = actName.toLowerCase();
  if (/run/.test(a)) return 'run';
  if (/cycl|bik|ride/.test(a)) return 'ride';
  if (/walk|hik/.test(a)) return 'walk_hike';
  if (/swim/.test(a)) return 'swim';
  if (/strength|functional|core|weight|crosstraining|cross training/.test(a)) return 'strength';
  return 'other';
}

/** The single enum property each of these events carries, and its allowed values. */
export const SCREENS = ['welcome', 'health_permission', 'insights', 'sign_in', 'home', 'setup_consent', 'setup_steps', 'setup_connected', 'notifications', 'settings', 'export', 'calendar', 'training_plan', 'apple_watch', 'strava', 'garmin', 'polar', 'suunto', 'concept2', 'lyfta', 'withings', 'google_health', 'airthings', 'wahoo', 'xert', 'ride_with_gps', 'nolio', 'train_xhale', 'map_my_tracks', 'mapmyfitness', 'message_us', 'top_user', 'history_limited', 'connections', 'your_ai'] as const;
export const INSIGHTS_ANSWERS = ['yes', 'not_now', 'what_included'] as const;
export const NOTIFICATION_ANSWERS = ['allowed', 'allowed_with_news', 'denied', 'skipped'] as const;
export const NOTIFICATION_TYPES = ['sync', 'workout', 'news', 'strava'] as const;
export const EXIT_REASONS = ['not_useful', 'privacy', 'too_hard', 'sync_problems', 'switching_app', 'other', 'skipped'] as const;
const ASSISTANTS = ['claude', 'chatgpt', 'gemini', 'antigravity', 'muse', 'perplexity', 'grok', 'manus', 'notion', 'codex', 'claudecode', 'cursor', 'geminicli', 'openclaw', 'hermes', 'devagent'] as const;
const perAssistant = (prefix: string) => ASSISTANTS.map((a) => `${prefix}_${a}`);
/**
 * Buttons and switches the app reports with action_tapped. Fixed names only (which control), so nothing typed and no
 * Health value can be sent. Assistant setup steps carry the assistant in the name.
 */
/**
 * Every service row on the Connections screen except the assistants (docs/integrations/connections-hub.md). Must match the
 * app's ServiceCatalog ids. A row is either a built service (tap: connection_<id>) or not in KROK yet (tap: request_<id>,
 * the owner's "which service next" signal; a built service whose switch is off for the account shows as not yet).
 * Data-out rows of a service that also has a data-in row end in _out.
 */
export const SERVICES = [
  // Data in
  'apple_watch', 'garmin', 'oura', 'whoop', 'polar', 'suunto', 'hevy', 'ultrahuman', 'concept2', 'final_surge', 'intervals', 'trainingpeaks',
  'wahoo', 'amazfit', 'runalyze', 'rouvy', 'lyfta', 'withings', 'google_health', 'airthings',
  // Data out
  'strava', 'final_surge_out', 'trainingpeaks_out', 'intervals_out', 'suunto_out', 'coros', 'runalyze_out', 'smashrun', 'trainasone',
  'ai_endurance', 'xert', 'ride_with_gps', 'cycling_analytics', 'selfloops', 'two_peak', 'nolio', 'tredict', 'map_my_tracks',
  'mapmyfitness', 'sporttracks', 'dcr_analyzer', 'train_xhale',
] as const;
/** The Try asking question ids (shared/try-asking.json): which question was copied (ask_<id>), never its text or any data. */
export const TRY_ASKING = [
  'recent_workout', 'race_track', 'plan_week', 'plan_next', 'load_trend', 'recovery_week', 'last_run', 'best_efforts', 'easy_hr',
  'run_volume', 'ride_trend', 'swim_trend', 'sleep_trend', 'hrv_trend', 'sleep_workouts', 'week_vs_usual', 'activity_month',
] as const;
/** Services KROK can connect today (each opens its own sheet from the Connections screen). */
export const BUILT_SERVICES = ['apple_watch', 'strava', 'garmin', 'final_surge', 'intervals', 'intervals_out', 'polar', 'suunto', 'concept2', 'lyfta', 'withings', 'google_health', 'airthings', 'wahoo', 'xert', 'ride_with_gps', 'nolio', 'train_xhale', 'map_my_tracks', 'mapmyfitness'] as const;
export const ACTIONS = [
  // Home
  'message_us', 'settings', 'help', 'privacy', 'sign_in_menu', 'log_out_menu', 'delete_menu', 'medal',
  'final_surge_chip', 'intervals_chip',
  // Connecting an assistant (the activation funnel)
  ...perAssistant('assistant'), ...perAssistant('setup_allow'), ...perAssistant('setup_decline'), ...perAssistant('setup_open_listing'),
  ...perAssistant('setup_copy_link'), ...perAssistant('setup_share_link'), ...perAssistant('setup_disconnect'),
  // Settings
  'insights_on', 'insights_off', 'notifications_on', 'notifications_off', 'crash_reports_on', 'crash_reports_off', 'open_ios_settings',
  'open_export', 'open_calendar', 'watch_copy', 'export_fit', 'export_gpx', 'export_csv', 'export_calendar',
  // Training-plan and data-in apps
  'garmin_connect', 'garmin_disconnect', 'final_surge_connect', 'final_surge_disconnect', 'intervals_connect', 'intervals_disconnect', 'polar_connect', 'polar_disconnect', 'suunto_connect', 'suunto_disconnect', 'concept2_connect', 'concept2_disconnect', 'lyfta_connect', 'lyfta_disconnect', 'withings_connect', 'withings_disconnect', 'google_health_connect', 'google_health_disconnect', 'airthings_connect', 'airthings_disconnect', 'wahoo_connect', 'wahoo_disconnect', 'xert_connect', 'xert_disconnect', 'ride_with_gps_connect', 'ride_with_gps_disconnect', 'nolio_connect', 'nolio_disconnect', 'train_xhale_connect', 'train_xhale_disconnect', 'map_my_tracks_connect', 'map_my_tracks_disconnect', 'mapmyfitness_connect', 'mapmyfitness_disconnect',
  // Home and the Connections screen (docs/integrations/connections-hub.md). your_ai_open: app versions before 14 Dec 2026.
  'connect_your_ai', 'connections_open', 'your_ai_open', 'try_asking_copy', 'sync_state', ...perAssistant('open_ai'),
  ...TRY_ASKING.map((q) => `ask_${q}`), ...BUILT_SERVICES.map((s) => `connection_${s}`), ...SERVICES.map((s) => `request_${s}`),
  // The connecting funnel, the same for every built service and every AI: tapped (connection_<id> / assistant_<id>),
  // started_<id> (sign-in page opened, login sent, or Allow tapped), connected_<id> (the app first saw it connected).
  ...[...BUILT_SERVICES, ...ASSISTANTS].flatMap((id) => [`started_${id}`, `connected_${id}`]),
] as const;
/** How long the app was open before going to the background. */
export const SESSION_LENGTHS = ['under_10s', '10s_1m', '1m_5m', '5m_plus'] as const;
/** What started a sync (sync_finished, optional): opening or returning to the app, pull to refresh, iOS background time, a Health type switched on. */
export const SYNC_TRIGGERS = ['open', 'pull', 'background', 'category', 'other'] as const;
export const ENUM_FIELDS = ['screen', 'answer', 'type', 'reason', 'action', 'length'] as const;
export type EnumField = (typeof ENUM_FIELDS)[number];
export const ENUM_EVENTS: Partial<Record<ProductEventName, { field: EnumField; values: readonly string[] }>> = {
  screen_viewed: { field: 'screen', values: SCREENS },
  insights_answered: { field: 'answer', values: INSIGHTS_ANSWERS },
  notifications_answered: { field: 'answer', values: NOTIFICATION_ANSWERS },
  notification_opened: { field: 'type', values: NOTIFICATION_TYPES },
  exit_reason: { field: 'reason', values: EXIT_REASONS },
  strava_connect_result: { field: 'answer', values: STRAVA_CONNECT_RESULTS },
  strava_new_type_prompt: { field: 'answer', values: STRAVA_PROMPT_ANSWERS },
  strava_disconnected: { field: 'reason', values: STRAVA_DISCONNECT_REASONS },
  action_tapped: { field: 'action', values: ACTIONS },
  app_backgrounded: { field: 'length', values: SESSION_LENGTHS },
};

export type ProductEventName = (typeof PRODUCT_EVENTS)[number];
export type SyncOutcome = 'success' | 'error' | 'offline';
/** Why a sync ended in error (sync_finished with outcome error only); a fixed list, never the error text. */
export const SYNC_ERROR_KINDS = ['health_locked', 'health_denied', 'network', 'auth', 'server', 'upload', 'other'] as const;
export type SyncErrorKind = (typeof SYNC_ERROR_KINDS)[number];
export const CHANNELS = ['appstore', 'testflight', 'debug'] as const;
export type Channel = (typeof CHANNELS)[number];

export interface ProductEvent {
  name: ProductEventName;
  at: number;
  uid: string;
  appVersion?: string;
  channel?: Channel;
  outcome?: SyncOutcome;
  errorKind?: SyncErrorKind;
  /** Coarse wall time only; never a Health-data time or date. */
  durationMs?: number;
  /** Upload files the phone sent during this sync, and files still waiting on the phone after it (counts only). */
  uploadedBatches?: number;
  pendingBatches?: number;
  /** The one enum property of screen_viewed, insights_answered, notifications_answered, notification_opened, exit_reason. */
  screen?: string;
  answer?: string;
  type?: string;
  reason?: string;
  action?: string;
  length?: string;
  /** sync_finished only: what started the sync (SYNC_TRIGGERS). */
  trigger?: string;
  /** Strava push events (docs/STRAVA.md): enums and a boolean only. */
  stravaMode?: string;
  typesBucket?: string;
  skipAppleNative?: boolean;
  decision?: string;
  category?: string;
  latency?: string;
  expireAt?: Date;
}

/** Coarse region buckets. The phone sends its locale's country code; only the bucket is ever stored. */
export const REGION_BUCKETS = ['eu_eea', 'uk', 'north_america', 'other'] as const;
export type RegionBucket = (typeof REGION_BUCKETS)[number];
const EU_EEA = new Set(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO']);
export function regionBucket(country: string): RegionBucket {
  if (EU_EEA.has(country)) return 'eu_eea';
  if (country === 'GB') return 'uk';
  if (country === 'US' || country === 'CA') return 'north_america';
  return 'other';
}

/**
 * Versions of the "Help us build a better KROK" notice the server accepts a yes for (the newest first).
 * 2026-12-09 adds "rough areas where you work out" (never exact routes, starts or finishes).
 */
export const INSIGHTS_NOTICE_VERSIONS = ['2026-12-09', '2026-12'] as const;
export const INSIGHTS_CURRENT_NOTICE = INSIGHTS_NOTICE_VERSIONS[0];
/** Notices whose yes covers rough workout areas. A yes to an older notice never adds location. */
export const INSIGHTS_AREA_NOTICES: ReadonlySet<string> = new Set(['2026-12-09']);
/**
 * When the screen is shown to someone who has not said yes: at sign-up, then (after each "Not now") on the first open
 * from day 7, 14 and 30 after sign-up, never twice within a week, never after the fourth "Not now" or after turning it off.
 */
export const INSIGHTS_ASK_DAYS = [0, 7, 14, 30] as const;
export const INSIGHTS_MIN_GAP_MS = 7 * 86_400_000;

export const MILESTONE_FIELD: Partial<Record<ProductEventName, string>> = {
  app_opened: 'firstOpenedAt',
  health_connect_started: 'healthConnectStartedAt',
  health_connected: 'healthConnectedAt',
  apple_linked: 'appleLinkedAt',
  account_restored: 'restoredAt',
};

/** Uids of the dedicated monitoring account(s); never a person. */
export const SYNTHETIC_UID_RE = /^synthetic-/;

export const METRIC_DEFINITIONS = {
  installs: 'App installs that reported their first open. Every install (including a reinstall or a new phone) gets its own temporary account until it signs in, so this counts installs, not people.',
  first_opened: 'Same as installs: the funnel starts at the first open of an install.',
  restored_existing_account: 'Installs that signed in with an Apple ID which already owned a KROK account and switched to it. They are installs, not new people.',
  health_connect_started: 'Installs (by first-open day) that tapped Connect to Apple Health.',
  health_connected: 'Installs (by first-open day) for which Apple Health authorization and KROK registration completed.',
  apple_linked: 'Installs (by first-open day) whose account is linked to Sign in with Apple (recorded by the server whenever the app calls it signed in with Apple).',
  apple_page_passed: 'Installs (by first-open day) that got past the Sign in with Apple page: apple_linked plus restored_existing_account (an install whose Apple ID already owned a KROK account signs in and switches to it, so its own account is never linked). The right numerator for the Apple-page drop-off. Not available per app version.',
  first_sync_ready: 'Installs (by first-open day) whose first Health data became queryable by an assistant.',
  assistant_connected: 'Installs (by first-open day) whose Claude, ChatGPT, Gemini or other supported assistant connection was first authorized or used.',
  activated: 'Installs (by first-open day) with a successful KROK data tool call: the observable proxy for a first AI question answered.',
  people: 'A person is an account linked to Sign in with Apple or that has used an AI assistant. Reinstalls and new phones that restore the same Apple ID stay one person. Internal accounts (the operator, App Review, directory reviewers, the synthetic monitor, development builds) are never counted.',
  new_people: 'People whose account first became a person (Apple link or first assistant use) in the period.',
  active_people_7d: 'Distinct people with at least one successful KROK data tool call in the 7 days ending on the date.',
  active_people_28d: 'Distinct people with at least one successful KROK data tool call in the 28 days ending on the date.',
  syncing_people_7d: 'Distinct people whose phone finished at least one successful sync in the 7 days ending on the date.',
  deleted_people: 'People whose account deletion began in the period (their earlier activity stays in the numbers, without identifiers).',
  query_active_user: 'Same as active_people_7d / active_people_28d: a distinct person with at least one successful KROK data tool call in the window.',
  questions: 'Estimated AI questions: one person\'s tool calls with less than 3 minutes between them count as one question. An estimate, because KROK never sees the question itself.',
  complete_answer_rate: 'Successful data tool calls whose result said the data for the request was complete, divided by all successful data tool calls that reported completeness. A call can succeed with incomplete data (history still syncing).',
  w1_retention: 'Activated installs with a successful data tool call 7–13 days after activation, divided by cohorts old enough to observe the full window.',
  w4_retention: 'Activated installs with a successful data tool call 28–34 days after activation, divided by cohorts old enough to observe the full window.',
  mcp_success_rate: 'Successful KROK MCP data-tool calls divided by all KROK MCP data-tool calls in the period (real people only).',
  sync_success_rate: 'Successful app sync attempts divided by all reported sync attempts in the period. Attempts made offline are queued on the phone and counted once it is back online.',
  records_check: 'For every upload file the server processed: records the phone sent compared with records the server stored. Any difference (records skipped as invalid, files rejected) is data that did not reach the AI.',
  uploads_check: 'Upload files the phones say they sent compared with upload files the server processed for the same people and days.',
  stored_data: 'Snapshot of what the server holds for real people: bytes stored, records received, how many accounts are synced (core data checked in the last 24 hours), behind (checked longer ago) or not syncing for 7 days, and accounts past the one-year deletion date.',
  spend: 'What KROK paid: Google Cloud (from the Cloud Billing detailed export, net of credits, this project only) plus the AI test APIs (Claude and OpenAI used by the weekly evals, estimated from tokens at list price). In the billing currency, by UTC day. The export lags by up to a day.',
  monthly_budget: 'The most KROK should spend in a calendar month on Google Cloud plus the AI test APIs: 100 USD (converted to the billing currency at Google\'s rate). Alert emails go out once a month each at 50%, 80% and 100% of it, and when the month-end forecast is over it.',
  forecast_month_end: 'Month-to-date spend divided by the days of the month that have Google billing data, times the days in the month. Shown as reliable after 5 such days.',
  cost_per_person_all_in: 'All spending in the period, scaled to a 30.4-day month, divided by people active in the last 28 days (as of the period end). Includes fixed costs and internal testing, so it falls as people are added.',
  cost_per_person_variable: 'The cost caused by real people (user-driven cost minus internal testing), scaled to a month, divided by people active in the last 28 days. The figure to keep low: it is what each extra person adds.',
  user_driven_cost: 'Cost of the functions that work for people (uploads and their compaction, assistant calls, account actions) plus data at rest, each carrying its share of shared costs (Firestore, Storage operations, logging, network, Hosting) in proportion to compute cost.',
  internal_testing_cost: 'The part of user-driven cost caused by internal accounts (synthetic monitor, the operator\'s own phone, reviewers), split by their share of assistant calls (query functions) and uploads (everything else). An estimate.',
  overhead_cost: 'Cost that does not depend on people: scheduled jobs (analytics, cleanup, the cost job), the analytics connector, deploys and builds, scheduling, secrets, monitoring and the AI test APIs.',
  unit_costs: 'Cost per 1,000 assistant data calls (query functions), per 1,000 upload files (ingest and compaction), and per GB of stored data per month, each including its share of shared costs. Internal traffic is included: it uses the same machinery.',
  cost_projection: 'Today\'s fixed monthly cost (overhead plus internal testing) plus today\'s variable cost per person times 100, 1,000 or 10,000. Straight-line; free tiers ending and jobs that read every account are not modelled.',
  cost_spike: 'A day costing more than twice the median of the previous 14 days and at least 1 more (billing currency). Emailed once, two days after the day so the billing rows are complete.',
} as const;

export type MetricName = keyof typeof METRIC_DEFINITIONS;

export const ANALYTICS_INSTRUCTIONS = `KROK Analytics contains aggregate product-usage, reliability, data-integrity and spending metrics only; it never contains Apple Health values or individual-user journeys.
Installs and people are different: an install is one app install (reinstalls and new phones are new installs); a person is an account linked to Sign in with Apple or that used an assistant. Say which one you report.
Internal accounts (the operator, App Review and directory reviewers, the synthetic monitor, development builds) are excluded from every number; internal traffic is shown separately only as a call count.
Use metric_definition when a term or denominator may be ambiguous.
Always state the selected period, UTC timezone, data freshness, and denominator. Distinguish counts from rates.
Activation means the first successful non-setup KROK data tool call, the closest observable proxy for a first AI question answered.
Do not make causal claims from comparisons. With fewer than 50 people, say that rates are anecdotal. Breakdowns of people into groups smaller than 5 are withheld.
Days computed before the accuracy upgrade (see data_notes) used per-install counting and included test traffic; say so if a period includes them.
Never claim that these tools can identify, inspect, or contact an individual user.
feedback shows messages people chose to send from the app. They may contain health details: summarize them for the owner, never copy them elsewhere. A reply email is present only when the sender asked for a reply; it may be used only to answer that message. Never link a message to anyone in the opted-in tools.
Spending (cost_overview, cost_trend): state the currency, the period and that Google's billing data lags by up to a day. Say that AI test spend, internal testing and cost per person are estimates. With fewer than 50 active people, say that per-person figures and projections are rough because fixed costs dominate. Lead with month to date against the budget and the forecast.`;

/** Instructions while "Help us build a better KROK" is switched on: the same rules, plus the opted-in tools. */
export const INSIGHTS_INSTRUCTIONS = ANALYTICS_INSTRUCTIONS
  .replace('it never contains Apple Health values or individual-user journeys.', 'it contains no Apple Health values except in the opted-in tools below.')
  .replace('Never claim that these tools can identify, inspect, or contact an individual user.', `Never claim that these tools can identify or contact an individual user.
Opted-in tools (audience_overview, user_list, user_detail) cover only people who said yes to "Help us build a better KROK". People are shown by a random label, never a name, email or account ID; do not try to work out who someone is. Use these records only to improve KROK's insights, never for marketing or to contact anyone. Every user_list and user_detail call is recorded. A null value means nothing was recorded, not zero.`);
