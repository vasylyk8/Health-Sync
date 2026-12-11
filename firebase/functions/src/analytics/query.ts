import type { Firestore } from 'firebase-admin/firestore';
import { METRIC_DEFINITIONS, type MetricName } from './contract.js';
import { ALERT_CHECKS, DURATION_BUCKETS_MS, MIN_GROUP, ROLLUP_VERSION, STEP_NAMES, type DailyRollup } from './rollup.js';

const MAX_DAYS = 90;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Below this many people, rates describe a handful of individuals. */
const SMALL_SAMPLE = 50;

export class AnalyticsQueryError extends Error {
  constructor(readonly code: 'bad_request' | 'no_data' | 'not_found', message: string) { super(message); }
}

function range(startDate: string, endDate: string): { start: string; end: string; days: number } {
  if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) throw new AnalyticsQueryError('bad_request', 'Dates must use YYYY-MM-DD.');
  const start = Date.parse(`${startDate}T00:00:00Z`), end = Date.parse(`${endDate}T00:00:00Z`);
  const days = Math.floor((end - start) / 86_400_000) + 1;
  if (!Number.isFinite(days) || days < 1 || days > MAX_DAYS) throw new AnalyticsQueryError('bad_request', `Choose a range from 1 to ${MAX_DAYS} days.`);
  return { start: startDate, end: endDate, days };
}

async function rows(db: Firestore, startDate: string, endDate: string): Promise<DailyRollup[]> {
  const r = range(startDate, endDate);
  const snap = await db.collection('analyticsRollups').where('date', '>=', r.start).where('date', '<=', r.end).orderBy('date').get();
  if (snap.empty) throw new AnalyticsQueryError('no_data', 'No analytics rollups exist for that period yet.');
  return snap.docs.map((d) => d.data() as DailyRollup);
}

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const rate = (a: number, b: number) => b ? a / b : null;
const fresh = (rs: DailyRollup[]) => new Date(Math.max(...rs.map((r) => r.generatedAt))).toISOString();
const isV2 = (r: DailyRollup) => (r.version ?? 1) >= ROLLUP_VERSION;
const percentileOf = (buckets: number[], q: number) => {
  const total = sum(buckets); if (!total) return null;
  const target = Math.ceil(total * q); let seen = 0;
  for (let i = 0; i < buckets.length; i++) { seen += buckets[i]!; if (seen >= target) return DURATION_BUCKETS_MS[i]; }
  return DURATION_BUCKETS_MS.at(-1)!;
};
const percentile = (rs: DailyRollup[], field: 'syncDurationBuckets' | 'mcpDurationBuckets', q: number) =>
  percentileOf(DURATION_BUCKETS_MS.map((_, i) => sum(rs.map((r) => r.reliability[field]?.[i] ?? 0))), q);

/** Says which days in the answer were computed before people-based counting, and when the sample is small. */
function dataNotes(rs: DailyRollup[], people?: number | null): string[] {
  const notes: string[] = [];
  const old = rs.filter((r) => !isV2(r));
  if (old.length) notes.push(`${old.length} of ${rs.length} days (${old[0]!.date}${old.length > 1 ? ` to ${old.at(-1)!.date}` : ''}) were computed before the accuracy upgrade: they count installs as users and include test and operator traffic. People, questions and data-integrity numbers are missing for them.`);
  if (people !== undefined && people !== null && people < SMALL_SAMPLE) notes.push(`Small sample: ${people} people. Rates describe a few individuals; treat them as anecdotes.`);
  return notes;
}

/** Withholds group sizes below MIN_GROUP (a small group identifies individuals). */
const withhold = (n: number) => (n >= MIN_GROUP ? n : null);

export async function activationFunnel(db: Firestore, startDate: string, endDate: string, appVersion?: string) {
  const rs = await rows(db, startDate, endDate);
  if (appVersion && !/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$/.test(appVersion)) throw new AnalyticsQueryError('bad_request', 'app_version is invalid.');
  const steps = Object.fromEntries(STEP_NAMES.map((name) => [name, sum(rs.map((r) => appVersion ? (r.cohort.byAppVersion[appVersion]?.[name] ?? 0) : r.cohort.steps[name]))]));
  const first = steps.first_opened as number;
  const channels: Record<string, number> = {};
  for (const r of rs) for (const [c, counts] of Object.entries(r.cohort.byChannel ?? {})) channels[c] = (channels[c] ?? 0) + counts.first_opened;
  const restored = appVersion ? null : sum(rs.map((r) => r.cohort.restored ?? 0));
  // A restored install signed in with Apple on the Apple page, then switched to the account its Apple ID already owned, so
  // its own (deleted) account never gets appleLinkedAt. It passed the page: counting it as a drop-off made the Apple step
  // look like the biggest leak. The two sets never overlap (a restored install is never linked itself). Not per app
  // version: restores are not stored by version.
  const passed = { name: 'apple_page_passed', installs: restored === null ? null : (steps.apple_linked as number) + restored,
    rate_from_first_open: restored === null ? null : rate((steps.apple_linked as number) + restored, first) };
  const stepRows: { name: string; installs: number | null; rate_from_first_open: number | null }[] = STEP_NAMES.map((name) => ({ name, installs: steps[name] as number | null, rate_from_first_open: rate(steps[name] as number, first) }));
  stepRows.splice(STEP_NAMES.indexOf('apple_linked') + 1, 0, passed);
  return { period: { start_date: startDate, end_date: endDate, timezone: 'UTC' }, app_version: appVersion ?? null,
    unit: 'installs (by the day of their first open); a reinstall or new phone is a new install until it signs in',
    steps: stepRows,
    restored_existing_account: restored,
    installs_by_channel: appVersion ? null : channels,
    notes: ['restored_existing_account: installs that signed in with an Apple ID that already had a KROK account; they continue as that person, not as a drop-off.',
      'apple_page_passed = apple_linked + restored_existing_account: use it, not apple_linked, for the drop-off at the Sign in with Apple page. Steps after it count new accounts only (a restored install continues as its existing account). Not available with app_version.',
      'Channel "testflight" includes App Review; "unknown" is an install from an app version that does not report its channel.'],
    data_notes: dataNotes(rs, first),
    data_fresh_as_of: fresh(rs) };
}

export async function usageOverview(db: Firestore, startDate: string, endDate: string) {
  const rs = await rows(db, startDate, endDate);
  const v2 = rs.filter(isV2);
  const last = v2.at(-1);
  const calls = sum(rs.map((r) => r.usage.calls)), success = sum(rs.map((r) => r.usage.successfulCalls));
  const complete = sum(v2.map((r) => r.usage.completeCalls ?? 0)), incomplete = sum(v2.map((r) => r.usage.incompleteCalls ?? 0));
  const byProvider: Record<string, { calls: number }> = {};
  for (const r of rs) for (const [p, v] of Object.entries(r.usage.byProvider)) { (byProvider[p] ??= { calls: 0 }).calls += v.calls; }
  const installsByChannel: Record<string, number> = {};
  for (const r of rs) for (const [c, counts] of Object.entries(r.cohort.byChannel ?? {})) installsByChannel[c] = (installsByChannel[c] ?? 0) + counts.first_opened;
  const people28 = last?.people?.active28d ?? null;
  return { period: { start_date: startDate, end_date: endDate, timezone: 'UTC' },
    people: {
      new_people: sum(v2.map((r) => r.people?.new ?? 0)),
      deleted_people: sum(v2.map((r) => r.people?.deleted ?? 0)),
      as_of: last?.date ?? null,
      active_last_7_days: last?.people?.active7d ?? null,
      active_last_28_days: people28,
      syncing_last_7_days: last?.people?.syncing7d ?? null,
      active_last_28_days_by_provider: last ? Object.fromEntries(Object.entries(last.people?.active28dByProvider ?? {}).map(([p, n]) => [p, withhold(n)])) : null,
    },
    installs: { total: sum(rs.map((r) => r.cohort.steps.first_opened)), by_channel: installsByChannel, restored_existing_account: sum(rs.map((r) => r.cohort.restored ?? 0)) },
    questions: { estimated: sum(v2.map((r) => r.usage.questions ?? 0)), all_calls_succeeded: sum(v2.map((r) => r.usage.questionsAnswered ?? 0)), with_incomplete_data: sum(v2.map((r) => r.usage.questionsWithIncompleteData ?? 0)) },
    tool_calls: { successful: success, failed: calls - success, success_rate: rate(success, calls), complete_data: complete, incomplete_data: incomplete, complete_answer_rate: rate(complete, complete + incomplete) },
    by_provider: byProvider,
    internal_calls_excluded: sum(v2.map((r) => r.usage.internalCalls ?? 0)),
    newly_activated_installs: sum(rs.map((r) => r.retention.activated)),
    notes: ['People are accounts linked to Sign in with Apple or that used an assistant; internal accounts are excluded.',
      'Questions are estimated from tool-call timing (calls under 3 minutes apart are one question).',
      'Groups of fewer than 5 people are shown as null.'],
    data_notes: dataNotes(rs, people28),
    data_fresh_as_of: fresh(rs) };
}

export async function retention(db: Firestore, startDate: string, endDate: string) {
  const rs = await rows(db, startDate, endDate);
  const activated = sum(rs.map((r) => r.retention.activated));
  const w1e = sum(rs.map((r) => r.retention.w1Eligible)), w1r = sum(rs.map((r) => r.retention.w1Retained));
  const w4e = sum(rs.map((r) => r.retention.w4Eligible)), w4r = sum(rs.map((r) => r.retention.w4Retained));
  return { activation_cohort: { start_date: startDate, end_date: endDate, timezone: 'UTC', activated },
    w1: { eligible: w1e, retained: w1r, rate: rate(w1r, w1e), window: 'days 7–13 after activation' },
    w4: { eligible: w4e, retained: w4r, rate: rate(w4r, w4e), window: 'days 28–34 after activation' },
    notes: ['Immature cohorts are excluded from each denominator.'], data_notes: dataNotes(rs, activated), data_fresh_as_of: fresh(rs) };
}

export async function reliability(db: Firestore, startDate: string, endDate: string, appVersion?: string) {
  const rs = await rows(db, startDate, endDate);
  if (appVersion && !/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$/.test(appVersion)) throw new AnalyticsQueryError('bad_request', 'app_version is invalid.');
  const attempts = sum(rs.map((r) => appVersion ? (r.reliability.syncByAppVersion?.[appVersion]?.attempts ?? 0) : r.reliability.syncAttempts));
  const syncOk = sum(rs.map((r) => appVersion ? (r.reliability.syncByAppVersion?.[appVersion]?.successes ?? 0) : r.reliability.syncSuccesses));
  const calls = sum(rs.map((r) => r.usage.calls)), mcpOk = sum(rs.map((r) => r.usage.successfulCalls));
  const syncN = sum(rs.map((r) => appVersion ? (r.reliability.syncByAppVersion?.[appVersion]?.durationCount ?? 0) : r.reliability.syncDurationCount));
  const syncMs = sum(rs.map((r) => appVersion ? (r.reliability.syncByAppVersion?.[appVersion]?.durationSumMs ?? 0) : r.reliability.syncDurationSumMs));
  const mcpN = sum(rs.map((r) => r.reliability.mcpDurationCount)), mcpMs = sum(rs.map((r) => r.reliability.mcpDurationSumMs));
  const syncP95 = appVersion
    ? percentileOf(DURATION_BUCKETS_MS.map((_, i) => sum(rs.map((r) => r.reliability.syncByAppVersion?.[appVersion]?.durationBuckets?.[i] ?? 0))), 0.95)
    : percentile(rs, 'syncDurationBuckets', 0.95);
  return { period: { start_date: startDate, end_date: endDate, timezone: 'UTC' }, app_version: appVersion ?? null,
    sync: { attempts, successes: syncOk, failures: attempts - syncOk, success_rate: rate(syncOk, attempts), mean_duration_ms: syncN ? Math.round(syncMs / syncN) : null, p95_duration_upper_bound_ms: syncP95 },
    sync_failure_reasons: appVersion ? null : Object.fromEntries(Object.entries(rs.reduce<Record<string, number>>((m, r) => { for (const [k, v] of Object.entries(r.reliability.syncErrorKinds ?? {})) m[k] = (m[k] ?? 0) + v; return m; }, {})).sort((x, y) => y[1] - x[1])),
    mcp: { calls, successes: mcpOk, failures: calls - mcpOk, success_rate: rate(mcpOk, calls), mean_duration_ms: mcpN ? Math.round(mcpMs / mcpN) : null, p95_duration_upper_bound_ms: percentile(rs, 'mcpDurationBuckets', 0.95) },
    notes: ['Crash-free users remain in Firebase Crashlytics and are not joined to KROK analytics.',
      'Sync attempts made offline are queued on the phone and counted when it is back online (app versions with the event queue).',
      'sync_failure_reasons: why failed syncs failed. health_locked means iOS ran the sync while the phone was locked, when Apple Health cannot be read (it is retried once unlocked). not_reported comes from app versions that do not send a reason.',
      ...(appVersion ? ['The app-version filter applies to sync only; MCP requests do not carry an app version.'] : [])],
    data_notes: dataNotes(rs), data_fresh_as_of: fresh(rs) };
}

/** Did every record the phones sent reach the AI, and what does the server hold? */
export async function dataIntegrity(db: Firestore, startDate: string, endDate: string) {
  const rs = await rows(db, startDate, endDate);
  const rec = rs.filter((r) => r.records);
  const total = (f: 'batches' | 'published' | 'rejected' | 'discarded' | 'sent' | 'kept' | 'skipped' | 'phoneUploaded' | 'phoneReports') => sum(rec.map((r) => r.records![f]));
  const lossByType: Record<string, { files: number; records_not_stored: number }> = {};
  const rejectedReasons: Record<string, number> = {};
  for (const r of rec) {
    for (const [t, l] of Object.entries(r.records!.lossByType)) { const o = lossByType[t] ??= { files: 0, records_not_stored: 0 }; o.files += l.batches; o.records_not_stored += l.skipped; }
    for (const [k, n] of Object.entries(r.records!.rejectedReasons)) rejectedReasons[k] = (rejectedReasons[k] ?? 0) + n;
  }
  const latestStored = [...rs].reverse().find((r) => r.stored)?.stored ?? null;
  const problems = rs.flatMap((r) => (r.checks ?? []).map((check) => ({ date: r.date, check, alert: ALERT_CHECKS.has(check) })));
  const sent = total('sent'), kept = total('kept');
  return { period: { start_date: startDate, end_date: endDate, timezone: 'UTC' },
    records_check: { upload_files_processed: total('batches'), stored: total('published'), rejected: total('rejected'), intentionally_discarded: total('discarded'),
      records_sent_by_phones: sent, records_stored: kept, records_not_stored: total('skipped'), stored_rate: rate(kept, sent),
      loss_by_type: lossByType, rejection_reasons: rejectedReasons },
    uploads_check: { files_phones_reported_uploading: total('phoneUploaded'), sync_reports_with_counts: total('phoneReports'), files_server_processed: total('batches'),
      max_accounts_with_unsent_files: Math.max(0, ...rec.map((r) => r.records!.accountsWithPending)) },
    stored_data: latestStored && { ...latestStored, asOf: new Date(latestStored.asOf).toISOString() },
    problems,
    notes: ['records_check covers files processed in the period. A rejected file and skipped records never reached the AI.',
      'intentionally_discarded: files for a switched-off category, a removed data type or an account being deleted.',
      'uploads_check only counts phones on app versions that report upload counts; a gap of a few files around midnight is normal.',
      'stored_data is a snapshot as of its asOf time. recordsReceived counts records as received over time (a reinstall re-sends history), not unique records; bytes are exact.',
      `stored_data.byType lists only types held by at least ${MIN_GROUP} accounts; the rest are under "other".`],
    data_notes: dataNotes(rs), data_fresh_as_of: fresh(rs) };
}

export function metricDefinition(name: MetricName) { return { metric: name, definition: METRIC_DEFINITIONS[name], timezone: 'UTC' }; }

