import type { Firestore } from 'firebase-admin/firestore';
import { LIMITS, categoryOfType, isReviewerUid } from '../config.js';
import type { BatchCounts, BatchState, UserDoc } from '../store/types.js';
import { SYNTHETIC_UID_RE, type ProductEvent } from './contract.js';

const DAY = 86_400_000;
const STEP_FIELDS = ['firstOpenedAt', 'healthConnectStartedAt', 'healthConnectedAt', 'appleLinkedAt', 'firstSyncReadyAt', 'assistantConnectedAt', 'activatedAt'] as const;
export const STEP_NAMES = ['first_opened', 'health_connect_started', 'health_connected', 'apple_linked', 'first_sync_ready', 'assistant_connected', 'activated'] as const;
/** Rollups written with this version use people-based counting and leave internal accounts out. */
export const ROLLUP_VERSION = 2;
/** Calls of one person less than this far apart are one question. */
export const QUESTION_GAP_MS = 3 * 60_000;
/** Breakdowns of people into groups smaller than this are withheld (small groups identify individuals). */
export const MIN_GROUP = 5;

type StepName = (typeof STEP_NAMES)[number];
type Counts = Record<StepName, number>;

export interface AccessRow { uid: string; provider: string; tool: string; ok: boolean; at: number; ms?: number; complete?: boolean }
export interface AnalyticsUser { uid: string; analytics?: UserDoc['analytics']; deleting?: boolean; createdAt?: number; lastVisibleAt?: number | null }
export interface BatchRow { uid: string; at: number; state: BatchState; detail?: string | null; counts?: BatchCounts }
export interface ManifestRow { uid: string; type: string; records: number; bytes: number; caughtUp: boolean; checkedAt: number | null }
export interface WorkoutDataRow { uid: string; bytes: number }
/** Who was active on a day (users/{uid} ids; private, expires after 90 days, removed when an account is deleted). */
export interface DaySet { date: string; active: string[]; syncing: string[]; activeByProvider?: Record<string, string[]> }

export interface StoredSnapshot {
  asOf: number;
  /** Real (non-internal) accounts holding any data, and how many of them are people. */
  accounts: number;
  people: number;
  bytes: number;
  workoutRawBytes: number;
  /** Records received over time (re-reads after a reinstall are counted again, so this is not unique records). */
  recordsReceived: number;
  types: number;
  /** Only types held by at least MIN_GROUP accounts; the rest are summed under "other". */
  byType: Record<string, { accounts: number; recordsReceived: number; bytes: number }>;
  fullySynced: number;
  catchingUp: number;
  notSyncing7d: number;
  /** Real accounts holding data that are not people (an install that never signed in or used an assistant). */
  nonPeopleWithData: number;
  /** Accounts (any kind except review accounts) past the one-year deletion date plus two days' grace. Must be 0. */
  pastDeletionDate: number;
  internalAccounts: number;
}

export interface DailyRollup {
  date: string;
  generatedAt: number;
  version?: number;
  cohort: { steps: Counts; byProvider: Record<string, Counts>; byAppVersion: Record<string, Counts>; byChannel?: Record<string, Counts>; restored?: number };
  people?: { new: number; active1d: number; active7d: number; active28d: number; syncing7d: number; deleted: number; active28dByProvider: Record<string, number> };
  usage: { activeUsers: number; calls: number; successfulCalls: number; failedCalls: number; byProvider: Record<string, { activeUsers: number; calls: number }>;
    questions?: number; questionsAnswered?: number; questionsWithIncompleteData?: number; completeCalls?: number; incompleteCalls?: number; internalCalls?: number };
  reliability: { syncAttempts: number; syncSuccesses: number; syncFailures: number; syncDurationCount: number; syncDurationSumMs: number; syncDurationBuckets: number[]; mcpDurationCount: number; mcpDurationSumMs: number; mcpDurationBuckets: number[];
    syncByAppVersion: Record<string, { attempts: number; successes: number; durationCount: number; durationSumMs: number; durationBuckets: number[] }>;
    /** Failed syncs by reason (offline, a reported SYNC_ERROR_KINDS value, or not_reported from older app versions). */
    syncErrorKinds?: Record<string, number> };
  retention: { activated: number; w1Eligible: number; w1Retained: number; w4Eligible: number; w4Retained: number };
  records?: { batches: number; published: number; rejected: number; discarded: number; sent: number; kept: number; skipped: number;
    lossByType: Record<string, { batches: number; skipped: number }>; rejectedReasons: Record<string, number>;
    phoneUploaded: number; phoneReports: number; accountsWithPending: number;
    /** Upload files processed for internal accounts (the monitor, the operator, reviewers); used only to split costs. */
    internalBatches?: number };
  stored?: StoredSnapshot;
  /** Problems found in this day's numbers (see ALERT_CHECKS). */
  checks?: string[];
}

/** Checks that mean data was lost, a promise was broken or the numbers cannot be right: they raise an alert. */
export const ALERT_CHECKS = new Set(['records_not_stored', 'batches_rejected', 'uploads_missing', 'past_deletion_date', 'counts_inconsistent']);

const blankCounts = (): Counts => Object.fromEntries(STEP_NAMES.map((k) => [k, 0])) as Counts;
export const DURATION_BUCKETS_MS = [100, 250, 500, 1_000, 2_500, 5_000, 10_000, 30_000, 60_000, 300_000, 900_000, 3_600_000] as const;
const blankBuckets = () => DURATION_BUCKETS_MS.map(() => 0);
const addDuration = (buckets: number[], ms: number) => {
  const i = DURATION_BUCKETS_MS.findIndex((limit) => ms <= limit);
  buckets[i < 0 ? buckets.length - 1 : i] = (buckets[i < 0 ? buckets.length - 1 : i] ?? 0) + 1;
};
const dateKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayStart = (ms: number) => Date.parse(`${dateKey(ms)}T00:00:00.000Z`);

/** The operator's own, review, monitoring and development-build accounts: never part of a product number. */
export function isInternal(user: Pick<AnalyticsUser, 'uid' | 'analytics'>): boolean {
  return isReviewerUid(user.uid) || SYNTHETIC_UID_RE.test(user.uid) || user.analytics?.internal === true || user.analytics?.channel === 'debug';
}

/** When an account became a person: its Apple link or first assistant use. Null for installs that never did (or that restored another account). */
export function personSince(user: Pick<AnalyticsUser, 'analytics'>): number | null {
  const a = user.analytics;
  if (!a || a.restoredAt !== undefined) return null;
  const times = [a.appleLinkedAt, a.assistantConnectedAt, a.activatedAt].filter((t): t is number => typeof t === 'number');
  return times.length ? Math.min(...times) : null;
}

/** Sensitive categories (docs/DATA_CONTRACT.md) never appear in analytics by type name. */
const SENSITIVE_CATEGORIES = new Set(['cycle', 'profile']);
export const SENSITIVE_TYPE_LABEL = 'a sensitive-category type';
export const typeLabel = (type: string) => (SENSITIVE_CATEGORIES.has(categoryOfType(type)) ? SENSITIVE_TYPE_LABEL : type);

/** Keeps a rejection reason short and free of record content (reasons can quote a field name in parentheses). */
const reasonKey = (detail: string | null | undefined) => (detail ?? 'unknown').split('(')[0]!.toLowerCase().replace(/[^a-z ]/g, '').trim().slice(0, 40) || 'unknown';

function blank(date: string, generatedAt: number): DailyRollup {
  return { date, generatedAt, version: ROLLUP_VERSION, cohort: { steps: blankCounts(), byProvider: {}, byAppVersion: {}, byChannel: {}, restored: 0 },
    people: { new: 0, active1d: 0, active7d: 0, active28d: 0, syncing7d: 0, deleted: 0, active28dByProvider: {} },
    usage: { activeUsers: 0, calls: 0, successfulCalls: 0, failedCalls: 0, byProvider: {}, questions: 0, questionsAnswered: 0, questionsWithIncompleteData: 0, completeCalls: 0, incompleteCalls: 0, internalCalls: 0 },
    reliability: { syncAttempts: 0, syncSuccesses: 0, syncFailures: 0, syncDurationCount: 0, syncDurationSumMs: 0, syncDurationBuckets: blankBuckets(), mcpDurationCount: 0, mcpDurationSumMs: 0, mcpDurationBuckets: blankBuckets(), syncByAppVersion: {}, syncErrorKinds: {} },
    retention: { activated: 0, w1Eligible: 0, w1Retained: 0, w4Eligible: 0, w4Retained: 0 },
    records: { batches: 0, published: 0, rejected: 0, discarded: 0, sent: 0, kept: 0, skipped: 0, lossByType: {}, rejectedReasons: {}, phoneUploaded: 0, phoneReports: 0, accountsWithPending: 0, internalBatches: 0 },
    checks: [] };
}

export interface RollupInput {
  users: AnalyticsUser[];
  access: AccessRow[];
  events: ProductEvent[];
  batches?: BatchRow[];
  /** Day sets for days before `start` (for the 7- and 28-day windows). */
  priorDaySets?: DaySet[];
  /** Identifier-free contributions of deleted accounts, by date. */
  adjustments?: Record<string, unknown>;
  manifests?: ManifestRow[];
  workoutData?: WorkoutDataRow[];
}

export interface RollupOutput { rollups: DailyRollup[]; daySets: DaySet[] }

/**
 * Pure rollup calculation. Identifiers only leave in `daySets` (stored privately, never in a rollup).
 * Internal accounts and accounts being deleted are left out of every product number.
 */
export function computeRollups(input: RollupInput, start: number, end: number, generatedAt = Date.now()): RollupOutput {
  const { users, access, events } = input;
  const first = dayStart(start), last = dayStart(end);
  const days = new Map<string, DailyRollup>();
  const order: string[] = [];
  for (let t = first; t <= last; t += DAY) { days.set(dateKey(t), blank(dateKey(t), generatedAt)); order.push(dateKey(t)); }
  const inRange = (at: number) => at >= first && at < last + DAY;

  const byUid = new Map(users.map((u) => [u.uid, u]));
  const deleting = new Set(users.filter((u) => u.deleting).map((u) => u.uid));
  const internal = new Set(users.filter((u) => isInternal(u)).map((u) => u.uid));
  /** Counted in product numbers: a known, non-internal account that is not being deleted. */
  const real = (uid: string) => byUid.has(uid) && !deleting.has(uid) && !internal.has(uid);
  const person = (uid: string) => real(uid) && personSince(byUid.get(uid)!) !== null;

  // ---- AI usage ------------------------------------------------------------------------------
  const activeByDay = new Map<string, Set<string>>();
  const activeByDayProvider = new Map<string, Map<string, Set<string>>>();
  const successesByUid = new Map<string, number[]>();
  const callsByUid = new Map<string, AccessRow[]>();
  for (const row of access) {
    if (deleting.has(row.uid) || !byUid.has(row.uid)) continue;
    if (row.ok) {
      const list = successesByUid.get(row.uid) ?? [];
      list.push(row.at); successesByUid.set(row.uid, list);
    }
    if (!inRange(row.at)) continue;
    const key = dateKey(row.at), out = days.get(key)!;
    if (row.ok) {
      const s = activeByDay.get(key) ?? new Set<string>(); s.add(row.uid); activeByDay.set(key, s);
      const pm = activeByDayProvider.get(key) ?? new Map<string, Set<string>>();
      const ps = pm.get(row.provider) ?? new Set<string>(); ps.add(row.uid); pm.set(row.provider, ps); activeByDayProvider.set(key, pm);
    }
    if (!real(row.uid)) { out.usage.internalCalls!++; continue; }
    out.usage.calls++;
    if (row.ok) {
      out.usage.successfulCalls++;
      if (row.complete === true) out.usage.completeCalls!++;
      else if (row.complete === false) out.usage.incompleteCalls!++;
    } else out.usage.failedCalls++;
    if (typeof row.ms === 'number' && row.ms >= 0) { out.reliability.mcpDurationCount++; out.reliability.mcpDurationSumMs += row.ms; addDuration(out.reliability.mcpDurationBuckets, row.ms); }
    const by = out.usage.byProvider[row.provider] ??= { activeUsers: 0, calls: 0 };
    by.calls++;
    const list = callsByUid.get(row.uid) ?? []; list.push(row); callsByUid.set(row.uid, list);
  }
  // Questions: a person's calls with less than QUESTION_GAP_MS between them belong to one question.
  for (const rows of callsByUid.values()) {
    rows.sort((a, b) => a.at - b.at);
    let q: { day: DailyRollup; allOk: boolean; incomplete: boolean } | null = null;
    let prev = -Infinity;
    const close = () => { if (!q) return; q.day.usage.questions!++; if (q.allOk) q.day.usage.questionsAnswered!++; if (q.incomplete) q.day.usage.questionsWithIncompleteData!++; };
    for (const r of rows) {
      if (r.at - prev > QUESTION_GAP_MS) { close(); q = { day: days.get(dateKey(r.at))!, allOk: true, incomplete: false }; }
      q!.allOk &&= r.ok;
      if (r.ok && r.complete === false) q!.incomplete = true;
      prev = r.at;
    }
    close();
  }

  // ---- Syncs reported by the phones ------------------------------------------------------------
  const syncingByDay = new Map<string, Set<string>>();
  const lastPending = new Map<string, Map<string, { at: number; pending: number }>>();
  for (const event of events) {
    if (event.name !== 'sync_finished' || !inRange(event.at) || deleting.has(event.uid) || !byUid.has(event.uid)) continue;
    const key = dateKey(event.at), out = days.get(key)!;
    if (event.outcome === 'success') { const s = syncingByDay.get(key) ?? new Set<string>(); s.add(event.uid); syncingByDay.set(key, s); }
    if (!real(event.uid)) continue;
    out.reliability.syncAttempts++;
    if (event.outcome === 'success') out.reliability.syncSuccesses++; else out.reliability.syncFailures++;
    if (event.outcome !== 'success') { const kinds = out.reliability.syncErrorKinds ??= {}; const k = event.outcome === 'offline' ? 'offline' : event.errorKind ?? 'not_reported'; kinds[k] = (kinds[k] ?? 0) + 1; }
    if (typeof event.durationMs === 'number') { out.reliability.syncDurationCount++; out.reliability.syncDurationSumMs += event.durationMs; addDuration(out.reliability.syncDurationBuckets, event.durationMs); }
    if (event.appVersion) {
      const by = out.reliability.syncByAppVersion[event.appVersion] ??= { attempts: 0, successes: 0, durationCount: 0, durationSumMs: 0, durationBuckets: blankBuckets() };
      by.attempts++; if (event.outcome === 'success') by.successes++;
      if (typeof event.durationMs === 'number') { by.durationCount++; by.durationSumMs += event.durationMs; addDuration(by.durationBuckets, event.durationMs); }
    }
    if (typeof event.uploadedBatches === 'number') { out.records!.phoneUploaded += event.uploadedBatches; out.records!.phoneReports++; }
    if (typeof event.pendingBatches === 'number') {
      const m = lastPending.get(key) ?? new Map(); lastPending.set(key, m);
      const prev = m.get(event.uid);
      if (!prev || event.at >= prev.at) m.set(event.uid, { at: event.at, pending: event.pendingBatches });
    }
  }
  for (const [key, m] of lastPending) days.get(key)!.records!.accountsWithPending = [...m.values()].filter((v) => v.pending > 0).length;

  // ---- Record check: what each processed upload file held vs what was stored --------------------
  for (const b of input.batches ?? []) {
    if (!inRange(b.at)) continue;
    if (!real(b.uid)) { if (internal.has(b.uid)) days.get(dateKey(b.at))!.records!.internalBatches!++; continue; }
    const r = days.get(dateKey(b.at))!.records!;
    r.batches++;
    if (b.state === 'published') {
      r.published++;
      if (b.counts) {
        r.sent += b.counts.sent; r.kept += b.counts.kept; r.skipped += b.counts.skipped;
        if (b.counts.skipped > 0) { const l = r.lossByType[typeLabel(b.counts.type)] ??= { batches: 0, skipped: 0 }; l.batches++; l.skipped += b.counts.skipped; }
      }
    } else if (b.state === 'rejected') { r.rejected++; const k = reasonKey(b.detail); r.rejectedReasons[k] = (r.rejectedReasons[k] ?? 0) + 1; }
    else r.discarded++;
  }

  // ---- Installs, funnel, people and retention ----------------------------------------------------
  for (const user of users) {
    if (!real(user.uid)) continue;
    const a = user.analytics;
    const since = personSince(user);
    if (since !== null && inRange(since)) days.get(dateKey(since))!.people!.new++;
    if (!a?.firstOpenedAt) continue;
    const out = days.get(dateKey(a.firstOpenedAt));
    if (out) {
      const reached = (field: (typeof STEP_FIELDS)[number]) => a[field] !== undefined
        // Data can only sync after Health access, so a synced first batch implies both Health steps (app versions before 1.1 did not report them).
        || ((field === 'healthConnectStartedAt' || field === 'healthConnectedAt') && a.firstSyncReadyAt !== undefined);
      const add = (counts: Counts) => STEP_FIELDS.forEach((field, i) => { if (reached(field)) counts[STEP_NAMES[i]!]++; });
      add(out.cohort.steps);
      if (a.restoredAt !== undefined) out.cohort.restored!++;
      if (a.activationProvider) add(out.cohort.byProvider[a.activationProvider] ??= blankCounts());
      if (a.appVersion) add(out.cohort.byAppVersion[a.appVersion] ??= blankCounts());
      add(out.cohort.byChannel![a.channel ?? 'unknown'] ??= blankCounts());
    }
    const activated = a.activatedAt;
    if (!activated) continue;
    const cohort = days.get(dateKey(activated));
    if (!cohort) continue;
    cohort.retention.activated++;
    const hits = successesByUid.get(user.uid) ?? [];
    if (generatedAt >= activated + 14 * DAY) {
      cohort.retention.w1Eligible++;
      if (hits.some((t) => t >= activated + 7 * DAY && t < activated + 14 * DAY)) cohort.retention.w1Retained++;
    }
    if (generatedAt >= activated + 35 * DAY) {
      cohort.retention.w4Eligible++;
      if (hits.some((t) => t >= activated + 28 * DAY && t < activated + 35 * DAY)) cohort.retention.w4Retained++;
    }
  }

  // ---- Distinct people over 1, 7 and 28 days ---------------------------------------------------
  const daySets: DaySet[] = order.map((date) => ({ date, active: [...(activeByDay.get(date) ?? [])].sort(), syncing: [...(syncingByDay.get(date) ?? [])].sort(),
    activeByProvider: Object.fromEntries([...(activeByDayProvider.get(date) ?? new Map<string, Set<string>>())].map(([p, s]) => [p, [...s].sort()])) }));
  const setsByDate = new Map<string, DaySet>([...(input.priorDaySets ?? []).map((s) => [s.date, s] as const), ...daySets.map((s) => [s.date, s] as const)]);
  const windowOf = (date: string, n: number, pick: (s: DaySet) => string[]) => {
    const out = new Set<string>();
    const end = Date.parse(`${date}T00:00:00.000Z`);
    for (let i = 0; i < n; i++) for (const uid of pick(setsByDate.get(dateKey(end - i * DAY)) ?? { date: '', active: [], syncing: [] })) if (person(uid)) out.add(uid);
    return out;
  };
  for (const date of order) {
    const out = days.get(date)!;
    const p = out.people!;
    p.active1d = windowOf(date, 1, (s) => s.active).size;
    p.active7d = windowOf(date, 7, (s) => s.active).size;
    p.active28d = windowOf(date, 28, (s) => s.active).size;
    p.syncing7d = windowOf(date, 7, (s) => s.syncing).size;
    out.usage.activeUsers = p.active1d;
    const providers = new Set<string>();
    for (let i = 0; i < 28; i++) for (const k of Object.keys(setsByDate.get(dateKey(Date.parse(`${date}T00:00:00.000Z`) - i * DAY))?.activeByProvider ?? {})) providers.add(k);
    for (const provider of providers) p.active28dByProvider[provider] = windowOf(date, 28, (s) => s.activeByProvider?.[provider] ?? []).size;
    for (const [provider, ids] of activeByDayProvider.get(date) ?? []) {
      const by = out.usage.byProvider[provider] ??= { activeUsers: 0, calls: 0 };
      by.activeUsers = [...ids].filter(person).length;
    }
  }

  // ---- Deleted accounts: their identifier-free contributions -------------------------------------
  const rollups = order.map((date) => {
    const row = days.get(date)!;
    const adj = input.adjustments?.[date];
    return adj ? addNumbers(row, adj) as DailyRollup : row;
  });

  // ---- What the server holds (a snapshot as of now, on the last day) ------------------------------
  if (input.manifests) rollups[rollups.length - 1]!.stored = storedSnapshot(users, input.manifests, input.workoutData ?? [], generatedAt, real, person);

  for (const row of rollups) row.checks = checksFor(row);
  return { rollups, daySets };
}

function storedSnapshot(users: AnalyticsUser[], manifests: ManifestRow[], workoutData: WorkoutDataRow[], now: number, real: (uid: string) => boolean, person: (uid: string) => boolean): StoredSnapshot {
  const perAccount = new Map<string, { types: number; caughtUp: number; checkedAt: number; coreCheckedAt: number }>();
  const byType = new Map<string, { accounts: Set<string>; recordsReceived: number; bytes: number }>();
  const s: StoredSnapshot = { asOf: now, accounts: 0, people: 0, bytes: 0, workoutRawBytes: 0, recordsReceived: 0, types: 0, byType: {}, fullySynced: 0, catchingUp: 0, notSyncing7d: 0, nonPeopleWithData: 0, pastDeletionDate: 0, internalAccounts: 0 };
  const withData = new Set<string>();
  for (const m of manifests) {
    if (m.bytes <= 0 && m.records <= 0) continue;
    withData.add(m.uid);
    if (!real(m.uid)) continue;
    s.bytes += m.bytes; s.recordsReceived += m.records;
    const acc = perAccount.get(m.uid) ?? { types: 0, caughtUp: 0, checkedAt: 0, coreCheckedAt: 0 };
    acc.types++; if (m.caughtUp) acc.caughtUp++; acc.checkedAt = Math.max(acc.checkedAt, m.checkedAt ?? 0);
    if (categoryOfType(m.type) === 'core') acc.coreCheckedAt = Math.max(acc.coreCheckedAt, m.checkedAt ?? 0);
    perAccount.set(m.uid, acc);
    const t = byType.get(m.type) ?? { accounts: new Set<string>(), recordsReceived: 0, bytes: 0 };
    t.accounts.add(m.uid); t.recordsReceived += m.records; t.bytes += m.bytes; byType.set(m.type, t);
  }
  for (const w of workoutData) { if (w.bytes > 0) withData.add(w.uid); if (real(w.uid)) s.workoutRawBytes += w.bytes; }
  s.types = byType.size;
  for (const [type, t] of byType) {
    const key = t.accounts.size >= MIN_GROUP && typeLabel(type) === type ? type : 'other';
    const out = s.byType[key] ??= { accounts: 0, recordsReceived: 0, bytes: 0 };
    out.recordsReceived += t.recordsReceived; out.bytes += t.bytes;
    out.accounts = key === 'other' ? 0 : t.accounts.size;
  }
  if (s.byType.other) s.byType.other.accounts = new Set([...byType].filter(([type, t]) => t.accounts.size < MIN_GROUP || typeLabel(type) !== type).flatMap(([, t]) => [...t.accounts])).size;
  for (const [uid, acc] of perAccount) {
    s.accounts++;
    if (person(uid)) s.people++; else s.nonPeopleWithData++;
    // Daily, hourly and profile data arrive as statistics, which never mark a type "caught up" (ingest.ts applyBatch), so "all types caught up"
    // alone was never true for anyone. An account also counts as synced when its core data was checked within the last day (LIMITS.staleAfterMs,
    // the same limit the AI's answers use to call data stale).
    const lastCheck = acc.coreCheckedAt || acc.checkedAt;
    if (acc.caughtUp === acc.types || now - lastCheck <= LIMITS.staleAfterMs) s.fullySynced++; else s.catchingUp++;
    if (now - acc.checkedAt > 7 * DAY) s.notSyncing7d++;
  }
  // The one-year promise covers every account except the shared review accounts (as the purge job does).
  const grace = LIMITS.purgeAfterMs + 2 * DAY;
  for (const u of users) {
    if (isInternal(u) && !isReviewerUid(u.uid)) s.internalAccounts++;
    if (isReviewerUid(u.uid) || u.deleting || !withData.has(u.uid)) continue;
    const lastSeen = u.lastVisibleAt ?? u.createdAt ?? now;
    if (now - lastSeen > grace) s.pastDeletionDate++;
  }
  return s;
}

function checksFor(row: DailyRollup): string[] {
  const out: string[] = [];
  const r = row.records, p = row.people, u = row.usage;
  if (r && r.skipped > 0) out.push('records_not_stored');
  if (r && r.rejected > 0) out.push('batches_rejected');
  // Phones report what they uploaded; allow for files that arrive just after midnight and resent files.
  if (r && r.phoneUploaded > r.batches + Math.max(3, Math.ceil(r.batches * 0.05))) out.push('uploads_missing');
  if (row.stored && row.stored.pastDeletionDate > 0) out.push('past_deletion_date');
  if (u.successfulCalls > u.calls || (r && r.kept > r.sent) || (p && (p.active1d > p.active7d || p.active7d > p.active28d))) out.push('counts_inconsistent');
  if (row.stored && row.stored.notSyncing7d > 0) out.push('accounts_not_syncing');
  return out;
}

/** Adds every number in `extra` to the same place in `base` (arrays element-wise); returns a new object. */
export function addNumbers(base: unknown, extra: unknown): unknown {
  if (typeof extra === 'number') return (typeof base === 'number' ? base : 0) + extra;
  if (Array.isArray(extra)) {
    const b = Array.isArray(base) ? base : [];
    return Array.from({ length: Math.max(b.length, extra.length) }, (_, i) => addNumbers(b[i], extra[i]));
  }
  // Stored adjustments keep arrays as {index: count} maps (Firestore can only increment named fields).
  if (Array.isArray(base) && extra && typeof extra === 'object' && Object.keys(extra).every((k) => /^\d+$/.test(k))) {
    const out = [...base];
    for (const [k, v] of Object.entries(extra)) out[Number(k)] = addNumbers(out[Number(k)], v);
    return out;
  }
  if (extra && typeof extra === 'object') {
    const out: Record<string, unknown> = { ...((base && typeof base === 'object' ? base : {}) as Record<string, unknown>) };
    for (const [k, v] of Object.entries(extra)) out[k] = addNumbers(out[k], v);
    return out;
  }
  return base;
}

/** Keeps only numbers (and arrays/objects of them) and drops zeros: what a deleted account adds to a day. */
export function numericContribution(value: unknown): unknown {
  if (typeof value === 'number') return value === 0 ? undefined : value;
  if (Array.isArray(value)) {
    const entries = value.flatMap((v, i) => (typeof v === 'number' && v !== 0 ? [[String(i), v] as const] : []));
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === 'generatedAt' || k === 'version' || k === 'stored' || k === 'checks') continue;
      const c = numericContribution(v);
      if (c !== undefined) out[k] = c;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return undefined;
}

/** Back-compat wrapper used by older tests and scripts. */
export function computeDailyRollups(users: AnalyticsUser[], access: AccessRow[], events: ProductEvent[], start: number, end: number, generatedAt = Date.now()): DailyRollup[] {
  return computeRollups({ users, access, events }, start, end, generatedAt).rollups;
}

/**
 * Days re-read and rewritten by the daily run. Older rollups are final and left untouched: a day's usage and sync numbers stop changing
 * when the day ends, and W4 retention (the longest window) is settled 35 days after activation, so 40 days covers it with margin.
 */
export const ROLLUP_WINDOW_DAYS = 40;
/** Days rewritten by the hourly run at 00:07 UTC (yesterday is finished there, then left alone until the 03:07 run). */
export const HOURLY_WINDOW_DAYS = 2;
/**
 * Days re-read by the other hourly runs: today only. Yesterday's rollup and day sets were finished at 00:07 and are
 * read back as stored; the 03:07 run rewrites 40 days anyway. Halves the hourly reads (the batch log is the biggest part).
 */
export const HOURLY_TODAY_WINDOW_DAYS = 1;
/** How many days the run at this UTC hour re-reads. */
export function rollupWindowDays(hourUtc: number): number {
  if (hourUtc === 3) return ROLLUP_WINDOW_DAYS;
  return hourUtc === 0 ? HOURLY_WINDOW_DAYS : HOURLY_TODAY_WINDOW_DAYS;
}
const DAYSET_TTL_MS = 90 * DAY;

const docIdDate = (id: string) => /^\d{4}-\d{2}-\d{2}$/.test(id);

export interface RollupLoad { users: number; access: number; events: number; batches: number }

async function loadDaySets(db: Firestore, fromDate: string, toDate: string): Promise<DaySet[]> {
  const snap = await db.collection('analyticsDaySets').where('date', '>=', fromDate).where('date', '<=', toDate).get();
  return snap.docs.map((d) => d.data() as DaySet);
}

async function loadAdjustments(db: Firestore, fromDate: string, toDate: string): Promise<Record<string, unknown>> {
  const snap = await db.collection('analyticsAdjustments').where('date', '>=', fromDate).where('date', '<=', toDate).get();
  return Object.fromEntries(snap.docs.filter((d) => docIdDate(d.id)).map((d) => { const rest = { ...d.data() }; delete rest.date; return [d.id, rest]; }));
}

export async function loadStored(db: Firestore): Promise<{ manifests: ManifestRow[]; workoutData: WorkoutDataRow[] }> {
  const [types, workouts] = await Promise.all([
    db.collectionGroup('types').select('type', 'records', 'files', 'coverage').get(),
    db.collectionGroup('workouts').select('streams').get(),
  ]);
  const manifests = types.docs.flatMap((d) => {
    const uid = d.ref.parent.parent?.id;
    if (!uid) return [];
    const files = (d.get('files') ?? {}) as Record<string, { bytes?: number }[]>;
    const cov = (d.get('coverage') ?? {}) as { caughtUp?: boolean; checkedAt?: number | null };
    return [{ uid, type: String(d.get('type') ?? d.id), records: Number(d.get('records') ?? 0), bytes: Object.values(files).flat().reduce((a, f) => a + (f.bytes ?? 0), 0), caughtUp: cov.caughtUp === true, checkedAt: cov.checkedAt ?? null }];
  });
  const workoutData = workouts.docs.flatMap((d) => {
    const uid = d.ref.parent.parent?.id;
    if (!uid) return [];
    const streams = (d.get('streams') ?? {}) as Record<string, { files?: { bytes?: number }[] }>;
    return [{ uid, bytes: Object.values(streams).flatMap((s) => s.files ?? []).reduce((a, f) => a + (f.bytes ?? 0), 0) }];
  });
  return { manifests, workoutData };
}

export async function loadUsers(db: Firestore): Promise<AnalyticsUser[]> {
  const snap = await db.collection('users').select('analytics', 'deleting', 'createdAt', 'lastVisibleAt').get();
  return snap.docs.map((d) => ({ uid: d.id, ...(d.data() as Omit<AnalyticsUser, 'uid'>) }));
}

export async function loadBatches(db: Firestore, start: number, uid?: string): Promise<BatchRow[]> {
  const base = uid ? db.collection('users').doc(uid).collection('batches') : db.collectionGroup('batches');
  const snap = await base.where('at', '>=', start).get();
  return snap.docs.flatMap((d) => {
    const owner = d.ref.parent.parent?.id;
    if (!owner) return [];
    return [{ uid: owner, at: Number(d.get('at')), state: d.get('state') as BatchState, detail: (d.get('detail') as string | null) ?? null, counts: d.get('counts') as BatchCounts | undefined }];
  });
}

/** Rewrites the last `days` daily rollups (and their private day sets). */
/**
 * `withStored`: also snapshot what the server holds (reads every type manifest and workout index, so only the daily
 * run does it; hourly runs keep the last snapshot on its day).
 */
export async function rebuildAnalyticsRollups(db: Firestore, now = Date.now(), days = ROLLUP_WINDOW_DAYS, withStored = days >= ROLLUP_WINDOW_DAYS): Promise<RollupLoad & { days: number; rollups: DailyRollup[] }> {
  const start = dayStart(now) - (days - 1) * DAY;
  const priorFrom = dateKey(start - 27 * DAY), priorTo = dateKey(start - DAY);
  const [users, accessSnap, eventSnap, batches, priorDaySets, adjustments, stored] = await Promise.all([
    loadUsers(db),
    db.collection('accessLog').where('at', '>=', start).get(),
    db.collection('productEvents').where('at', '>=', start).get(),
    // The record check needs a collection-group index on batches.at; until it exists the rest still works.
    loadBatches(db, start).catch(() => null),
    loadDaySets(db, priorFrom, priorTo),
    loadAdjustments(db, dateKey(start), dateKey(now)),
    withStored ? loadStored(db) : Promise.resolve(null),
  ]);
  const access = accessSnap.docs.map((d) => d.data() as AccessRow);
  const events = eventSnap.docs.map((d) => d.data() as ProductEvent);
  const { rollups, daySets } = computeRollups({ users, access, events, batches: batches ?? [], priorDaySets, adjustments, ...(stored ?? {}) }, start, now, now);
  if (batches === null) for (const r of rollups) delete r.records;
  // An hourly run must not erase the daily snapshot (and its check) from the day it was taken on.
  const keep = stored ? [] : (await db.collection('analyticsRollups').where('date', '>=', rollups[0]!.date).get()).docs;
  for (const doc of keep) {
    const row = rollups.find((r) => r.date === doc.id), prev = doc.get('stored') as StoredSnapshot | undefined;
    if (row && prev) { row.stored = prev; row.checks = checksFor(row); }
  }
  const writes: [string, string, object][] = [
    ...rollups.map((r) => ['analyticsRollups', r.date, r] as [string, string, object]),
    ...daySets.map((s) => ['analyticsDaySets', s.date, { ...s, expireAt: new Date(Date.parse(`${s.date}T00:00:00Z`) + DAYSET_TTL_MS) }] as [string, string, object]),
  ];
  for (let i = 0; i < writes.length; i += 400) {
    const batch = db.batch();
    for (const [col, id, data] of writes.slice(i, i + 400)) batch.set(db.collection(col).doc(id), data);
    await batch.commit();
  }
  return { days: rollups.length, users: users.length, access: access.length, events: events.length, batches: batches?.length ?? 0, rollups };
}

export const analyticsDateKey = dateKey;
export { dayStart as analyticsDayStart, DAY as ANALYTICS_DAY };
