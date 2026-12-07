import type { Firestore } from 'firebase-admin/firestore';
import type { DailyRollup } from '../analytics/rollup.js';
import { BigQueryError, type BigQueryRunner } from './bigquery.js';
import {
  AI_SPEND_STALE_DAYS, BILLING_DATASET, BUDGET_THRESHOLDS, COMPUTE_SERVICES, EXPORT_STALE_MS, FORECAST_MIN_DAYS, MONTHLY_BUDGET_USD, OVERHEAD_SERVICES,
  QUERY_FUNCTIONS, SPIKE_BASELINE_DAYS, SPIKE_FACTOR, SPIKE_MIN_EXTRA, SPIKE_SETTLE_DAYS, UPLOAD_FUNCTIONS, USER_DRIVEN_FUNCTIONS,
} from './config.js';

const DAY = 86_400_000;
export const COST_ROLLUP_VERSION = 1;
/**
 * Every run rewrites the current and the previous calendar month (at most 62 small documents): Google revises rows for
 * days, adds late credits, and fills in history over several days after the export is turned on. Reading the export
 * costs nothing measurable (a few MB, free tier).
 */
const TOP_SKUS = 15;

const dateKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (date: string) => Date.parse(`${date}T00:00:00.000Z`);
const monthStart = (ms: number) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
const daysInMonth = (ms: number) => { const d = new Date(ms); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); };
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** One aggregated row of the Cloud Billing detailed export (one day × service × SKU × resource). */
export interface BillingRow { day: string; service: string; sku: string; resource: string | null; currency: string; cost: number; credits: number; rate: number | null }
/** Estimated AI test API spend written by the weekly evals (scripts/evals). */
export interface AiSpendRow { date: string; provider: string; costUsd: number; at: number }
export interface Amount { name: string; cost: number }

export interface CostActivity {
  /** Assistant (MCP) data-tool calls by real people and by internal accounts (monitor, operator, reviewers). */
  realCalls: number; internalCalls: number;
  /** Upload files processed for real people and for internal accounts. */
  realUploads: number; internalUploads: number;
  people28d: number | null; people7d: number | null; syncing7d: number | null;
  storedPeople: number | null; storedBytes: number | null;
}

export interface CostDay {
  date: string;
  generatedAt: number;
  version: number;
  /** Billing currency, and how many units of it one US dollar is (1 for USD). */
  currency: string;
  usdRate: number;
  /** False until the billing export has rows for this day (it lags by up to a day). */
  hasBilling: boolean;
  gcp: { cost: number; credits: number; net: number; byService: Amount[]; byFunction: Amount[]; bySku: Amount[] };
  ai: { usd: number; net: number; byProvider: Amount[]; runs: number };
  /** Google Cloud plus AI, in the billing currency. */
  total: number;
  /**
   * Who caused the cost. userDriven + overhead = total. internalTesting is the part of userDriven caused by internal
   * accounts; realUsers = userDriven − internalTesting. query/upload/storedData are parts of userDriven (shared costs included).
   */
  allocation: { userDriven: number; overhead: number; internalTesting: number; realUsers: number; shared: number; query: number; upload: number; storedData: number };
  activity: CostActivity;
}

/** Cloud Run service name from a billing resource name (`ingest` or `//run.googleapis.com/.../services/ingest`). */
export function functionName(resource: string | null | undefined): string | null {
  if (!resource) return null;
  const last = resource.split('/').filter(Boolean).at(-1);
  return last ? last.toLowerCase() : null;
}

type Kind = 'compute' | 'overhead' | 'stored' | 'shared';
/** Where a billing line belongs before shared costs are split. */
export function classify(service: string, sku: string): Kind {
  if (COMPUTE_SERVICES.some((r) => r.test(service))) return 'compute';
  if (OVERHEAD_SERVICES.some((r) => r.test(service))) return 'overhead';
  // Data at rest grows with what people store; operations, network and retrieval are shared.
  if (/cloud storage/i.test(service) && /storage/i.test(sku) && !/operation|egress|network|retrieval|transfer|replication/i.test(sku)) return 'stored';
  return 'shared';
}

const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);
const amounts = (m: Map<string, number>, limit = Infinity): Amount[] => {
  const all = [...m].map(([name, cost]) => ({ name, cost: round(cost) })).sort((a, b) => b.cost - a.cost);
  if (all.length <= limit) return all;
  const rest = all.slice(limit).reduce((a, b) => a + b.cost, 0);
  return [...all.slice(0, limit), { name: 'other', cost: round(rest) }];
};

export function activityFrom(rollup: DailyRollup | undefined, stored?: DailyRollup['stored']): CostActivity {
  return {
    realCalls: rollup?.usage.calls ?? 0, internalCalls: rollup?.usage.internalCalls ?? 0,
    realUploads: rollup?.records?.batches ?? 0, internalUploads: rollup?.records?.internalBatches ?? 0,
    people28d: rollup?.people?.active28d ?? null, people7d: rollup?.people?.active7d ?? null, syncing7d: rollup?.people?.syncing7d ?? null,
    storedPeople: stored?.people ?? null, storedBytes: stored ? stored.bytes + stored.workoutRawBytes : null,
  };
}

/**
 * One day's cost and who caused it. Pure.
 *
 * Shared costs (Firestore, Storage operations, logging, network, Hosting) cannot be traced to a function in Google's
 * billing data. They are split between functions in proportion to each function's compute cost. The part caused by
 * internal accounts is estimated from their share of assistant calls (query functions) and uploads (everything else).
 */
export function computeCostDay(date: string, billing: BillingRow[], ai: AiSpendRow[], activity: CostActivity, fallback: { currency: string; usdRate: number }, generatedAt = Date.now()): CostDay {
  const currency = billing[0]?.currency ?? fallback.currency;
  const rates = billing.map((r) => r.rate).filter((r): r is number => typeof r === 'number' && r > 0);
  const usdRate = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : fallback.usdRate;
  const byService = new Map<string, number>(), byFunction = new Map<string, number>(), bySku = new Map<string, number>();
  const fnCompute = new Map<string, number>();
  let cost = 0, credits = 0, overheadDirect = 0, stored = 0, shared = 0;
  for (const r of billing) {
    const net = r.cost + r.credits;
    cost += r.cost; credits += r.credits;
    add(byService, r.service, net); add(bySku, `${r.service}: ${r.sku}`, net);
    const kind = classify(r.service, r.sku);
    if (kind === 'compute') { const fn = functionName(r.resource) ?? 'other'; add(fnCompute, fn, net); add(byFunction, fn, net); }
    else if (kind === 'overhead') overheadDirect += net;
    else if (kind === 'stored') stored += net;
    else shared += net;
  }
  const computeTotal = [...fnCompute.values()].reduce((a, b) => a + b, 0);
  // Each function carries its share of the shared costs. With no compute at all, shared costs are overhead.
  const load = computeTotal > 0 ? 1 + shared / computeTotal : 1;
  let query = 0, upload = 0, otherUser = 0, overheadCompute = 0;
  for (const [fn, c] of fnCompute) {
    if (QUERY_FUNCTIONS.has(fn)) query += c * load;
    else if (UPLOAD_FUNCTIONS.has(fn)) upload += c * load;
    else if (USER_DRIVEN_FUNCTIONS.has(fn)) otherUser += c * load;
    else overheadCompute += c * load;
  }
  const aiUsd = ai.reduce((a, r) => a + r.costUsd, 0);
  const byProvider = new Map<string, number>();
  for (const r of ai) add(byProvider, r.provider, r.costUsd * usdRate);
  const aiNet = aiUsd * usdRate;
  const gcpNet = cost + credits;
  const userDriven = query + upload + otherUser + stored;
  // AI spend is the weekly evals: overhead.
  const overhead = overheadDirect + overheadCompute + (computeTotal > 0 ? 0 : shared) + aiNet;
  const share = (internal: number, real: number) => (internal + real > 0 ? internal / (internal + real) : 0);
  const callShare = share(activity.internalCalls, activity.realCalls), uploadShare = share(activity.internalUploads, activity.realUploads);
  const internalTesting = query * callShare + (upload + otherUser + stored) * uploadShare;
  return {
    date, generatedAt, version: COST_ROLLUP_VERSION, currency, usdRate: round(usdRate), hasBilling: billing.length > 0,
    gcp: { cost: round(cost), credits: round(credits), net: round(gcpNet), byService: amounts(byService), byFunction: amounts(byFunction), bySku: amounts(bySku, TOP_SKUS) },
    ai: { usd: round(aiUsd), net: round(aiNet), byProvider: amounts(byProvider), runs: ai.length },
    total: round(gcpNet + aiNet),
    allocation: { userDriven: round(userDriven), overhead: round(overhead), internalTesting: round(internalTesting), realUsers: round(userDriven - internalTesting),
      shared: round(shared), query: round(query), upload: round(upload), storedData: round(stored) },
    activity,
  };
}

// ---- Budget, forecast and alerts -----------------------------------------------------------------

export interface MonthStatus {
  month: string;
  currency: string;
  budget: number;
  spent: number;
  gcp: number;
  ai: number;
  /** Last day of the month with billing data (the export lags), and the month-end forecast from it. */
  billedThrough: string | null;
  daysWithBilling: number;
  forecast: number | null;
  forecastReliable: boolean;
  thresholdsCrossed: number[];
}

/** Month to date for the month containing `now`, from that month's cost days. */
export function monthStatus(days: CostDay[], now: number): MonthStatus {
  const start = dateKey(monthStart(now)), month = start.slice(0, 7);
  const inMonth = days.filter((d) => d.date.startsWith(month) && d.date <= dateKey(now));
  const latest = [...inMonth].reverse().find((d) => d.hasBilling) ?? inMonth.at(-1);
  const currency = latest?.currency ?? 'USD', usdRate = latest?.usdRate ?? 1;
  const budget = round(MONTHLY_BUDGET_USD * usdRate);
  const gcp = inMonth.reduce((a, d) => a + d.gcp.net, 0), ai = inMonth.reduce((a, d) => a + d.ai.net, 0);
  const spent = gcp + ai;
  const billed = inMonth.filter((d) => d.hasBilling);
  const billedThrough = billed.at(-1)?.date ?? null;
  const elapsed = billedThrough ? new Date(dayMs(billedThrough)).getUTCDate() : 0;
  const forecast = elapsed ? spent / elapsed * daysInMonth(now) : null;
  return { month, currency, budget, spent: round(spent), gcp: round(gcp), ai: round(ai), billedThrough, daysWithBilling: billed.length,
    forecast: forecast === null ? null : round(forecast), forecastReliable: elapsed >= FORECAST_MIN_DAYS,
    thresholdsCrossed: BUDGET_THRESHOLDS.filter((t) => spent >= budget * t).map((t) => Math.round(t * 100)) };
}

const median = (xs: number[]) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };

/** Days whose cost jumped: more than SPIKE_FACTOR × the median of the previous SPIKE_BASELINE_DAYS days and SPIKE_MIN_EXTRA more. */
export function spikes(days: CostDay[]): { date: string; total: number; baseline: number }[] {
  const billed = days.filter((d) => d.hasBilling).sort((a, b) => a.date.localeCompare(b.date));
  const out: { date: string; total: number; baseline: number }[] = [];
  for (let i = 0; i < billed.length; i++) {
    const d = billed[i]!;
    const prior = billed.filter((p) => p.date < d.date && dayMs(d.date) - dayMs(p.date) <= SPIKE_BASELINE_DAYS * DAY);
    if (prior.length < 7) continue;
    const base = median(prior.map((p) => p.total));
    if (d.total > base * SPIKE_FACTOR && d.total - base > SPIKE_MIN_EXTRA) out.push({ date: d.date, total: d.total, baseline: round(base) });
  }
  return out;
}

/**
 * exportFreshAsOf is Google's newest export_time. While Google fills in history after the export is turned on, that time
 * is weeks old, so staleness is judged by exportChangedAt: our clock when exportFreshAsOf last moved.
 */
export interface CostState { exportSeenAt?: number; exportFreshAsOf?: number | null; exportChangedAt?: number; aiSpendSeenAt?: number; lastAiSpendAt?: number | null }
export interface CostProblem { check: string; key: string; date?: string }

/** Problems worth an email. Each has a key; the caller sends each key once (see costAlerts/{month}). */
export function costProblems(days: CostDay[], state: CostState, now: number): CostProblem[] {
  const out: CostProblem[] = [];
  const m = monthStatus(days, now);
  for (const t of m.thresholdsCrossed) out.push({ check: `budget_${t}`, key: `budget_${t}` });
  if (m.forecastReliable && m.forecast !== null && m.forecast > m.budget) out.push({ check: 'forecast_over_budget', key: 'forecast_over_budget' });
  const settled = dateKey(now - SPIKE_SETTLE_DAYS * DAY);
  for (const s of spikes(days)) if (s.date <= settled && dayMs(settled) - dayMs(s.date) <= 3 * DAY) out.push({ check: 'daily_spike', key: `daily_spike_${s.date}`, date: s.date });
  // Only once the export has worked: before the owner turns it on, cost-check reports "not connected" instead.
  if (state.exportSeenAt && (!state.exportChangedAt || now - state.exportChangedAt > EXPORT_STALE_MS)) out.push({ check: 'export_stale', key: `export_stale_${dateKey(now)}` });
  if (state.aiSpendSeenAt && (!state.lastAiSpendAt || now - state.lastAiSpendAt > AI_SPEND_STALE_DAYS * DAY)) out.push({ check: 'ai_spend_missing', key: `ai_spend_missing_${dateKey(monthStart(now)).slice(0, 7)}` });
  return out;
}

// ---- Reading the billing export -----------------------------------------------------------------

export const billingTableQuery = (project: string) =>
  `SELECT table_name FROM \`${project}.${BILLING_DATASET}.INFORMATION_SCHEMA.TABLES\` WHERE table_name LIKE 'gcp_billing_export_resource_v1_%' ORDER BY table_name LIMIT 1`;

/** Only this project's rows: the billing account may pay for other projects too. Days are UTC. */
export const billingRowsQuery = (project: string, table: string) => `
SELECT FORMAT_DATE('%Y-%m-%d', DATE(usage_start_time)) AS day, service.description AS service, sku.description AS sku,
  IFNULL(resource.global_name, resource.name) AS resource, currency,
  SUM(cost) AS cost, SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c), 0)) AS credits, AVG(currency_conversion_rate) AS rate
FROM \`${project}.${BILLING_DATASET}.${table}\`
WHERE project.id = @project AND DATE(usage_start_time) BETWEEN DATE(@from) AND DATE(@to)
GROUP BY day, service, sku, resource, currency`;

export const billingFreshQuery = (project: string, table: string) =>
  `SELECT MAX(export_time) AS fresh FROM \`${project}.${BILLING_DATASET}.${table}\` WHERE project.id = @project`;

export interface BillingRead { connected: boolean; reason?: string; rows: BillingRow[]; freshAsOf: number | null }

export async function readBilling(bq: BigQueryRunner, project: string, from: string, to: string): Promise<BillingRead> {
  let table: string | undefined;
  try {
    table = (await bq.query(billingTableQuery(project)))[0]?.table_name as string | undefined;
  } catch (err) {
    if (err instanceof BigQueryError && (err.status === 404 || err.status === 403)) return { connected: false, reason: err.status === 404 ? 'dataset_missing' : 'no_access', rows: [], freshAsOf: null };
    throw err;
  }
  if (!table) return { connected: false, reason: 'export_not_enabled', rows: [], freshAsOf: null };
  const params = [{ name: 'project', type: 'STRING' as const, value: project }];
  const [raw, fresh] = await Promise.all([
    bq.query(billingRowsQuery(project, table), [...params, { name: 'from', type: 'STRING', value: from }, { name: 'to', type: 'STRING', value: to }]),
    bq.query(billingFreshQuery(project, table), params),
  ]);
  const rows = raw.map((r) => ({ day: String(r.day), service: String(r.service ?? 'unknown'), sku: String(r.sku ?? 'unknown'), resource: (r.resource as string | null) ?? null,
    currency: String(r.currency ?? 'USD'), cost: Number(r.cost ?? 0), credits: Number(r.credits ?? 0), rate: r.rate === null ? null : Number(r.rate) }));
  return { connected: true, rows, freshAsOf: (fresh[0]?.fresh as number | null) ?? null };
}

// ---- Rebuild (I/O) -------------------------------------------------------------------------------

export interface CostRebuildResult {
  days: number;
  from: string;
  billing: Omit<BillingRead, 'rows'> & { rows: number };
  status: MonthStatus;
  problems: CostProblem[];
  /** Problems not emailed before (each key once). */
  newProblems: CostProblem[];
}

function windowStart(now: number): number {
  return monthStart(monthStart(now) - DAY);
}

/** Rewrites this and last month's costRollups/{date} documents and works out which alerts are due. */
export async function rebuildCostRollups(db: Firestore, bq: BigQueryRunner | null, project: string, now = Date.now()): Promise<CostRebuildResult> {
  const start = windowStart(now);
  const from = dateKey(start), to = dateKey(now);
  const [billing, aiSnap, analyticsSnap, stateSnap] = await Promise.all([
    bq ? readBilling(bq, project, from, to) : Promise.resolve<BillingRead>({ connected: false, reason: 'no_client', rows: [], freshAsOf: null }),
    db.collection('aiSpend').where('date', '>=', from).get(),
    db.collection('analyticsRollups').where('date', '>=', from).get(),
    db.collection('costState').doc('main').get(),
  ]);
  const ai = aiSnap.docs.map((d) => d.data() as AiSpendRow);
  const analytics = new Map(analyticsSnap.docs.map((d) => [d.id, d.data() as DailyRollup]));
  const latestStored = [...analytics.values()].sort((a, b) => a.date.localeCompare(b.date)).reverse().find((r) => r.stored)?.stored;
  const prevState = (stateSnap.exists ? stateSnap.data() : {}) as CostState;
  const fallback = { currency: billing.rows[0]?.currency ?? 'USD', usdRate: billing.rows.find((r) => r.rate)?.rate ?? 1 };
  const written: CostDay[] = [];
  for (let t = start; t <= dayMs(to); t += DAY) {
    const date = dateKey(t);
    const a = analytics.get(date);
    written.push(computeCostDay(date, billing.rows.filter((r) => r.day === date), ai.filter((r) => r.date === date), activityFrom(a, date === to ? latestStored : a?.stored), fallback, now));
  }
  for (let i = 0; i < written.length; i += 400) {
    const batch = db.batch();
    for (const d of written.slice(i, i + 400)) batch.set(db.collection('costRollups').doc(d.date), d);
    await batch.commit();
  }
  const lastAi = ai.reduce((a, r) => Math.max(a, r.at), 0) || null;
  const state: CostState = {
    exportSeenAt: prevState.exportSeenAt ?? (billing.rows.length ? now : undefined),
    exportFreshAsOf: billing.freshAsOf ?? prevState.exportFreshAsOf ?? null,
    exportChangedAt: billing.freshAsOf && (billing.freshAsOf !== prevState.exportFreshAsOf || !prevState.exportChangedAt) ? now : prevState.exportChangedAt,
    aiSpendSeenAt: prevState.aiSpendSeenAt ?? (lastAi ? now : undefined),
    lastAiSpendAt: Math.max(lastAi ?? 0, prevState.lastAiSpendAt ?? 0) || null,
  };
  await db.collection('costState').doc('main').set(Object.fromEntries(Object.entries(state).filter(([, v]) => v !== undefined)));
  // The month so far and the spike baseline may reach before this run's window.
  const lookFrom = dateKey(Math.min(monthStart(now), dayMs(to) - (SPIKE_BASELINE_DAYS + SPIKE_SETTLE_DAYS + 4) * DAY));
  const recent = lookFrom < from ? [...(await db.collection('costRollups').where('date', '>=', lookFrom).where('date', '<', from).get()).docs.map((d) => d.data() as CostDay), ...written] : written;
  const status = monthStatus(recent, now);
  const problems = costProblems(recent, state, now);
  const alertRef = db.collection('costAlerts').doc(status.month);
  const fired = new Set<string>(((await alertRef.get()).get('fired') as string[] | undefined) ?? []);
  const newProblems = problems.filter((p) => !fired.has(p.key));
  if (newProblems.length) await alertRef.set({ month: status.month, fired: [...fired, ...newProblems.map((p) => p.key)] });
  return { days: written.length, from, billing: { connected: billing.connected, reason: billing.reason, rows: billing.rows.length, freshAsOf: billing.freshAsOf }, status, problems, newProblems };
}

export { dateKey as costDateKey };
