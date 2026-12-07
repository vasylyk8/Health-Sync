import type { Firestore } from 'firebase-admin/firestore';
import { AnalyticsQueryError } from '../analytics/query.js';
import { MONTHLY_BUDGET_USD, SMALL_SAMPLE, TARGET_VARIABLE_PER_PERSON_USD } from './config.js';
import { costDateKey, monthStatus, spikes, type Amount, type CostDay, type CostState } from './rollup.js';

const DAY = 86_400_000;
const MAX_DAYS = 400;
const MONTH_DAYS = 30.4;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const r2 = (n: number) => Math.round(n * 100) / 100;
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

function range(startDate: string, endDate: string) {
  if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) throw new AnalyticsQueryError('bad_request', 'Dates must use YYYY-MM-DD.');
  const start = Date.parse(`${startDate}T00:00:00Z`), end = Date.parse(`${endDate}T00:00:00Z`);
  const days = Math.floor((end - start) / DAY) + 1;
  if (!Number.isFinite(days) || days < 1 || days > MAX_DAYS) throw new AnalyticsQueryError('bad_request', `Choose a range from 1 to ${MAX_DAYS} days.`);
  return { start, end, days };
}

async function load(db: Firestore, from: string, to: string): Promise<CostDay[]> {
  const snap = await db.collection('costRollups').where('date', '>=', from).where('date', '<=', to).orderBy('date').get();
  return snap.docs.map((d) => d.data() as CostDay);
}

const merge = (rows: Amount[][], limit: number): Amount[] => {
  const m = new Map<string, number>();
  for (const list of rows) for (const a of list) m.set(a.name, (m.get(a.name) ?? 0) + a.cost);
  return [...m].map(([name, cost]) => ({ name, cost: r2(cost) })).filter((a) => a.cost !== 0).sort((a, b) => b.cost - a.cost).slice(0, limit);
};

async function state(db: Firestore): Promise<CostState> {
  const snap = await db.collection('costState').doc('main').get();
  return (snap.exists ? snap.data() : {}) as CostState;
}

function notes(rows: CostDay[], people: number | null): string[] {
  const out: string[] = [];
  const missing = rows.filter((r) => !r.hasBilling);
  if (missing.length) out.push(`Google Cloud spend is missing for ${missing.length} of ${rows.length} days (${missing[0]!.date}${missing.length > 1 ? ` to ${missing.at(-1)!.date}` : ''}): the billing export lags by up to a day, or was not connected yet. Those days count only AI test spend.`);
  if (people === null || people < SMALL_SAMPLE) out.push(`Small sample: ${people ?? 0} active people. Per-person figures and projections describe a few individuals and fixed costs dominate; treat them as rough.`);
  return out;
}

const METHOD = [
  'Amounts are in the billing currency, net of Google credits. Days are UTC, so a month can differ slightly from the Google invoice (Pacific time).',
  'AI test spend is estimated from the tokens the weekly evals used, at list prices. Users\' own Claude/ChatGPT use costs KROK nothing.',
  'Firestore, Storage operations, logging, network and Hosting cannot be traced to one function in Google\'s billing data; they are split between functions in proportion to compute cost.',
  'internal_testing: the part of user-driven cost caused by internal accounts (synthetic monitor, operator, reviewers), split by their share of assistant calls and uploads.',
  'Monthly figures scale the period\'s daily average to 30.4 days, using only days that have Google billing data.',
];

export async function costOverview(db: Firestore, startDate: string, endDate: string, now = Date.now()) {
  const r = range(startDate, endDate);
  const monthFrom = costDateKey(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1));
  const today = costDateKey(now);
  const all = await load(db, startDate < monthFrom ? startDate : monthFrom, endDate > today ? endDate : today);
  const rows = all.filter((d) => d.date >= startDate && d.date <= endDate);
  if (!rows.length) throw new AnalyticsQueryError('no_data', 'No cost data exists for that period yet. The cost job runs every 6 hours; Google Cloud spend appears once the billing export is connected (docs/COSTS.md).');
  const st = await state(db);
  const last = rows.at(-1)!;
  const currency = [...rows].reverse().find((d) => d.hasBilling)?.currency ?? last.currency;
  const billedDays = rows.filter((d) => d.hasBilling).length || rows.length;
  const monthly = (x: number) => x / billedDays * MONTH_DAYS;
  const total = sum(rows.map((d) => d.total)), gcp = sum(rows.map((d) => d.gcp.net)), ai = sum(rows.map((d) => d.ai.net));
  const a = (k: keyof CostDay['allocation']) => sum(rows.map((d) => d.allocation[k]));
  const act = (k: 'realCalls' | 'internalCalls' | 'realUploads' | 'internalUploads') => sum(rows.map((d) => d.activity[k]));
  const people = [...rows].reverse().find((d) => d.activity.people28d !== null)?.activity.people28d ?? null;
  const storedBytes = [...rows].reverse().find((d) => d.activity.storedBytes !== null)?.activity.storedBytes ?? null;
  const calls = act('realCalls') + act('internalCalls'), uploads = act('realUploads') + act('internalUploads');
  const usdRate = last.usdRate || 1;
  const variablePerPerson = people ? monthly(a('realUsers')) / people : null;
  const fixedMonthly = monthly(a('overhead') + a('internalTesting'));
  const target = TARGET_VARIABLE_PER_PERSON_USD * usdRate;
  const m = monthStatus(all, now);
  return {
    period: { start_date: startDate, end_date: endDate, days: r.days, days_with_google_billing: rows.filter((d) => d.hasBilling).length, timezone: 'UTC' },
    currency,
    spend: { total: r2(total), google_cloud: r2(gcp), ai_test_apis: r2(ai), google_credits: r2(sum(rows.map((d) => d.gcp.credits))), monthly_rate: r2(monthly(total)) },
    month_to_date: { month: m.month, spent: r2(m.spent), google_cloud: r2(m.gcp), ai_test_apis: r2(m.ai), budget: r2(m.budget), budget_used_rate: m.budget ? r4(m.spent / m.budget) : null,
      google_billed_through: m.billedThrough, forecast_month_end: m.forecast === null ? null : r2(m.forecast), forecast_reliable: m.forecastReliable,
      on_track: m.forecast === null ? null : m.forecast <= m.budget, thresholds_crossed_percent: m.thresholdsCrossed,
      budget_note: `Budget is ${MONTHLY_BUDGET_USD} USD a month for Google Cloud plus AI test APIs${currency !== 'USD' ? `, converted to ${currency} at Google's rate` : ''}.` },
    by_service: merge(rows.map((d) => d.gcp.byService), 10),
    by_function: merge(rows.map((d) => d.gcp.byFunction), 12),
    top_google_skus: merge(rows.map((d) => d.gcp.bySku), 10),
    ai_by_provider: merge(rows.map((d) => d.ai.byProvider), 5),
    who_caused_it: { real_people: r2(a('realUsers')), internal_testing: r2(a('internalTesting')), overhead: r2(a('overhead')), shared_costs_spread_into_these: r2(a('shared')) },
    per_person: {
      denominator: 'people active in the last 28 days (successful assistant data call), as of the period end; internal accounts excluded',
      active_people_28d: people,
      all_in_monthly: people ? r4(monthly(total) / people) : null,
      variable_monthly: variablePerPerson === null ? null : r4(variablePerPerson),
      target_variable_monthly: r4(target),
      meets_target: variablePerPerson === null ? null : variablePerPerson <= target,
    },
    unit_costs: {
      per_1000_assistant_calls: calls ? r4(a('query') / calls * 1000) : null,
      per_1000_uploads: uploads ? r4(a('upload') / uploads * 1000) : null,
      per_gb_month_stored: storedBytes ? r4(monthly(a('storedData')) / (storedBytes / 1e9)) : null,
      note: 'Unit costs include internal traffic (the machinery costs the same per call whoever makes it) and their share of shared costs.',
    },
    projection_monthly: variablePerPerson === null ? null : {
      fixed: r2(fixedMonthly), variable_per_person: r4(variablePerPerson),
      people_100: r2(fixedMonthly + variablePerPerson * 100), people_1000: r2(fixedMonthly + variablePerPerson * 1000), people_10000: r2(fixedMonthly + variablePerPerson * 10000),
      note: 'Straight-line: today\'s fixed cost plus today\'s variable cost per person × N. Costs that grow with users in steps (free tiers ending, hourly jobs reading every account) are not modelled.',
    },
    activity: { real_calls: act('realCalls'), internal_calls: act('internalCalls'), real_uploads: act('realUploads'), internal_uploads: act('internalUploads') },
    notes: METHOD,
    data_notes: notes(rows, people),
    billing_export_newest_row_exported_at: st.exportFreshAsOf ? new Date(st.exportFreshAsOf).toISOString() : null,
    billing_export_last_changed_at: st.exportChangedAt ? new Date(st.exportChangedAt).toISOString() : null,
    data_fresh_as_of: new Date(Math.max(...rows.map((d) => d.generatedAt))).toISOString(),
  };
}

const diff = (cur: Amount[][], prev: Amount[][]) => {
  const m = new Map<string, number>();
  for (const list of cur) for (const x of list) m.set(x.name, (m.get(x.name) ?? 0) + x.cost);
  for (const list of prev) for (const x of list) m.set(x.name, (m.get(x.name) ?? 0) - x.cost);
  const all = [...m].map(([name, change]) => ({ name, change: r2(change) })).filter((x) => x.change !== 0);
  return { increases: all.filter((x) => x.change > 0).sort((a, b) => b.change - a.change).slice(0, 5), decreases: all.filter((x) => x.change < 0).sort((a, b) => a.change - b.change).slice(0, 5) };
};

export async function costTrend(db: Firestore, startDate: string, endDate: string) {
  const r = range(startDate, endDate);
  const prevFrom = costDateKey(r.start - r.days * DAY), prevTo = costDateKey(r.start - DAY);
  const all = await load(db, costDateKey(r.start - Math.max(r.days, 20) * DAY), endDate);
  const rows = all.filter((d) => d.date >= startDate);
  if (!rows.length) throw new AnalyticsQueryError('no_data', 'No cost data exists for that period yet. The cost job runs every 6 hours; Google Cloud spend appears once the billing export is connected (docs/COSTS.md).');
  const prev = all.filter((d) => d.date >= prevFrom && d.date <= prevTo);
  const total = sum(rows.map((d) => d.total)), prevTotal = sum(prev.map((d) => d.total));
  const people = [...rows].reverse().find((d) => d.activity.people28d !== null)?.activity.people28d ?? null;
  return {
    period: { start_date: startDate, end_date: endDate, timezone: 'UTC' },
    previous_period: prev.length ? { start_date: prevFrom, end_date: prevTo, total: r2(prevTotal), days_with_data: prev.length } : null,
    currency: rows.at(-1)!.currency,
    total: r2(total), change_from_previous: prev.length ? r2(total - prevTotal) : null,
    daily: rows.map((d) => ({ date: d.date, total: r2(d.total), google_cloud: r2(d.gcp.net), ai_test_apis: r2(d.ai.net), google_billing_complete: d.hasBilling })),
    biggest_changes: prev.length ? {
      by_service: diff(rows.map((d) => d.gcp.byService), prev.map((d) => d.gcp.byService)),
      by_function: diff(rows.map((d) => d.gcp.byFunction), prev.map((d) => d.gcp.byFunction)),
      by_google_sku: diff(rows.map((d) => d.gcp.bySku), prev.map((d) => d.gcp.bySku)),
    } : null,
    spikes: spikes(all).filter((s) => s.date >= startDate).map((s) => ({ ...s, total: r2(s.total), baseline: r2(s.baseline) })),
    notes: [...METHOD.slice(0, 2), 'A spike is a day costing more than twice the median of the previous 14 days and at least 1 more. The top SKUs per day are kept; smaller ones are summed as "other".'],
    data_notes: notes(rows, people),
    data_fresh_as_of: new Date(Math.max(...rows.map((d) => d.generatedAt))).toISOString(),
  };
}
