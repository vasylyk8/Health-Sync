/**
 * Spending tracker settings (see docs/COSTS.md "How spending is tracked").
 * Amounts are US dollars; when the billing account uses another currency they are converted with the
 * rate Google writes into the billing export.
 */

/** Everything KROK may spend in a calendar month: Google Cloud plus the AI test APIs. */
export const MONTHLY_BUDGET_USD = 100;
/** Share of the budget spent so far that sends one alert email per month each. */
export const BUDGET_THRESHOLDS = [0.5, 0.8, 1] as const;
/** The month-end forecast is only trusted (and alerted on) after this many days of the month have billing data. */
export const FORECAST_MIN_DAYS = 5;
/** A day costs this many times the median of the previous 14 days... */
export const SPIKE_FACTOR = 2;
/** ...and at least this much more (in the billing currency), so a few cents never count as a spike. */
export const SPIKE_MIN_EXTRA = 1;
export const SPIKE_BASELINE_DAYS = 14;
/** Google writes a day's billing rows over about a day; the spike rule looks at the last day this old or older. */
export const SPIKE_SETTLE_DAYS = 2;
/** The billing export normally gets new rows several times a day. No new rows for longer (by our clock) means the tracker is blind. */
export const EXPORT_STALE_MS = 48 * 3_600_000;
/** The evals run weekly; no metered AI spend for longer means metering (or the evals) stopped. */
export const AI_SPEND_STALE_DAYS = 9;
/** Target for the variable cost of one active person per month (docs/COSTS.md estimate). Reported, never alerted on. */
export const TARGET_VARIABLE_PER_PERSON_USD = 0.1;
/** Below this many people, per-person figures describe a handful of individuals. */
export const SMALL_SAMPLE = 50;

/** BigQuery dataset the owner points the Cloud Billing "Detailed usage cost" export at. */
export const BILLING_DATASET = 'billing_export';

/**
 * Cloud Run service names of functions whose work grows with real use (uploads, assistant questions, account
 * actions). Everything else that runs on a schedule or for the operator is overhead. Names are lowercase because
 * Cloud Run lowercases function names.
 */
export const USER_DRIVEN_FUNCTIONS = new Set([
  'ingest', 'compactfragmented', 'mcp', 'authorization', 'registerdevice', 'recordproductevent', 'createconnectorlink',
  'getstatus', 'setcategories', 'setracegoal', 'setinsightsconsent', 'setpushsettings', 'batchexists', 'disconnectprovider', 'deletealldata', 'purgeusertask',
]);
/** Functions whose cost is split by assistant calls (the rest of the user-driven ones are split by uploads). */
export const QUERY_FUNCTIONS = new Set(['mcp', 'authorization']);
export const UPLOAD_FUNCTIONS = new Set(['ingest', 'compactfragmented']);

/** Services that only exist to build, deploy, schedule or watch KROK: overhead whatever the traffic. */
export const OVERHEAD_SERVICES = [/cloud build/i, /artifact registry/i, /cloud scheduler/i, /secret manager/i, /cloud monitoring/i, /bigquery/i, /pub\/sub/i, /eventarc/i, /cloud tasks/i];
/** Cloud Run / Cloud Functions compute: attributed per function. */
export const COMPUTE_SERVICES = [/^cloud run/i, /^cloud functions/i];
