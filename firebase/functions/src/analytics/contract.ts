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
] as const;

export type ProductEventName = (typeof PRODUCT_EVENTS)[number];
export type SyncOutcome = 'success' | 'error' | 'offline';
export const CHANNELS = ['appstore', 'testflight', 'debug'] as const;
export type Channel = (typeof CHANNELS)[number];

export interface ProductEvent {
  name: ProductEventName;
  at: number;
  uid: string;
  appVersion?: string;
  channel?: Channel;
  outcome?: SyncOutcome;
  /** Coarse wall time only; never a Health-data time or date. */
  durationMs?: number;
  /** Upload files the phone sent during this sync, and files still waiting on the phone after it (counts only). */
  uploadedBatches?: number;
  pendingBatches?: number;
  expireAt?: Date;
}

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
  first_sync_ready: 'Installs (by first-open day) whose first Health data became queryable by an assistant.',
  assistant_connected: 'Installs (by first-open day) whose Claude or ChatGPT connection was first authorized or used.',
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
  stored_data: 'Snapshot of what the server holds for real people: bytes stored, records received, how many accounts are fully synced, still catching up or not syncing, and accounts past the one-year deletion date.',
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
Spending (cost_overview, cost_trend): state the currency, the period and that Google's billing data lags by up to a day. Say that AI test spend, internal testing and cost per person are estimates. With fewer than 50 active people, say that per-person figures and projections are rough because fixed costs dominate. Lead with month to date against the budget and the forecast.`;
