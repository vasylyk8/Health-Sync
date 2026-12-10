/**
 * Keeps a user's Final Surge plan up to date. Runs only in the dedicated sync function (the one identity that may
 * decrypt the login). Read-only towards Final Surge.
 *
 * Window: the first import reads 12 months back and 6 weeks ahead; routine runs read 7 days back and 4 weeks ahead.
 * Step detail is fetched only for workouts that are new or changed since the last run, so a routine run costs about
 * one list call per month of window plus a few detail calls.
 */
import { createHash } from 'node:crypto';
import { FinalSurgeClient, FinalSurgeError, stepsOf, withoutVolatile, type FinalSurgeSession, type WorkoutRow } from './client.js';
import type { Crypter } from './crypto.js';
import { MAX_HISTORY, type FinalSurgeConnection, type PlanStore, type PlannedWorkoutDoc, type SyncErrorCode, type SyncGuard } from './store.js';
import { log } from '../log.js';
import { providerOf } from '../plans/source.js';

export const SYNC = {
  initialBackDays: 365,
  initialAheadDays: 42,
  routineBackDays: 7,
  routineAheadDays: 28,
  /** Longest window per list call. */
  chunkDays: 31,
  /** Detail calls per run; the rest follow in the next run (the first import continues within minutes). */
  maxDetailCalls: 120,
  /** Pause between Final Surge calls. */
  spacingMs: 250,
  leaseMs: 9 * 60_000,
  /** Largest raw JSON kept per workout. */
  maxJsonBytes: 200_000,
} as const;

export interface SyncDeps {
  store: PlanStore;
  crypter: Crypter;
  client: FinalSurgeClient;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type SyncOutcome = 'ok' | 'more' | 'skipped' | 'reconnect' | 'error' | 'discarded';
export interface SyncResult { outcome: SyncOutcome; code?: SyncErrorCode; upserts: number; deletes: number; calls: number }

const DAY = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Stable hash of a JSON value (object keys sorted), so a re-ordered answer is not mistaken for a coach edit. */
export function stableHash(v: unknown): string {
  const norm = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === 'object') return Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, norm((x as Record<string, unknown>)[k])]));
    return x;
  };
  return createHash('sha256').update(JSON.stringify(norm(v))).digest('hex').slice(0, 32);
}

type Version = { date: string; rowJson: string; stepsJson: string | null };
const parse = (j: string | null): unknown => { try { return j ? JSON.parse(j) : null; } catch { return null; } };
/** What a version says, ignoring signed links and envelope ids (older versions were stored with them). */
const fingerprint = (v: Version) => stableHash([v.date, withoutVolatile(parse(v.rowJson)), stepsOf(parse(v.stepsJson))]);

/**
 * Older versions, newest first, keeping only real edits: an entry identical in content to the version after it is
 * dropped, so "edited since first seen" means the coach changed something. Kept entries are stored without links.
 */
export function realChanges<T extends Version>(current: Version, older: T[]): T[] {
  const kept: T[] = [];
  let next = fingerprint(current);
  for (const v of older) {
    const f = fingerprint(v);
    if (f === next) continue;
    const s = stepsOf(parse(v.stepsJson));
    kept.push({ ...v, rowJson: capJson(withoutVolatile(parse(v.rowJson))) ?? '{}', stepsJson: s === null ? null : capJson(s) });
    next = f;
  }
  return kept;
}

function capJson(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = JSON.stringify(v);
  return Buffer.byteLength(s) > SYNC.maxJsonBytes ? null : s;
}

/** Calendar windows of at most chunkDays covering start..end. */
export function chunks(startMs: number, endMs: number, days: number = SYNC.chunkDays): [string, string][] {
  const out: [string, string][] = [];
  for (let s = startMs; s <= endMs; s += days * DAY) out.push([isoDay(s), isoDay(Math.min(s + (days - 1) * DAY, endMs))]);
  return out;
}

/** Backoff after consecutive failures: 1 h, 2 h, 4 h ... up to 24 h. */
export const backoffMs = (failures: number) => Math.min(24, 2 ** Math.max(0, failures - 1)) * 3_600_000;

export async function syncUser(deps: SyncDeps, uid: string): Promise<SyncResult> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = now();
  const leased = await deps.store.lease(uid, started, SYNC.leaseMs);
  const base = { upserts: 0, deletes: 0, calls: 0 };
  if (!leased) return { outcome: 'skipped', ...base };
  const { guard, conn } = leased;
  if (conn.status === 'reconnect' || conn.notBefore > started || conn.sample) {
    await deps.store.update(guard, { leaseUntil: 0 });
    return { outcome: 'skipped', ...base };
  }
  const client = deps.client;
  const callsBefore = client.calls;
  const skippedBefore = client.skipped;
  try {
    const r = await run(deps, guard, conn, sleep, now);
    const result = { ...r, calls: client.calls - callsBefore };
    log.info('finalsurge sync', { uid, result: result.outcome, count: result.upserts, removed: result.deletes, op: conn.initialDone ? 'routine' : 'initial', ms: now() - started, records: result.calls });
    const skipped = client.skipped - skippedBefore;
    if (skipped) log.warn('finalsurge rows skipped', { uid, job: 'finalSurgeSync', count: skipped, note: client.skippedFields });
    return result;
  } catch (err) {
    const code: SyncErrorCode = err instanceof FinalSurgeError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
    const failures = conn.failures + 1;
    const wait = err instanceof FinalSurgeError && err.code === 'rate_limited' ? Math.max(err.retryAfterMs ?? 0, 3_600_000) : backoffMs(failures);
    const reconnect = code === 'bad_login';
    await deps.store.update(guard, {
      leaseUntil: 0, lastAttemptAt: started, failures, errorCode: code, notBefore: started + wait,
      status: reconnect ? 'reconnect' : 'error', ...(reconnect ? { session: null } : {}),
    }).catch(() => false);
    // "changed" across many users means Final Surge changed its API: the monitoring alert watches this line.
    const fields = { uid, job: 'finalSurgeSync', code, count: failures, records: client.calls - callsBefore };
    // reason: HTTP status, fixed words and field names only (FinalSurgeError.detail), never values.
    const reason = err instanceof FinalSurgeError ? err.detail : undefined;
    if (code === 'changed' || code === 'crypto' || code === 'internal') log.warn('finalsurge problem', { ...fields, check: code, note: reason });
    else log.info('finalsurge sync failed', fields);
    return { outcome: reconnect ? 'reconnect' : 'error', code, ...base, calls: client.calls - callsBefore };
  }
}

async function run(deps: SyncDeps, guard: SyncGuard, conn: FinalSurgeConnection, sleep: (ms: number) => Promise<void>, now: () => number): Promise<Omit<SyncResult, 'calls'>> {
  const { store, crypter, client } = deps;
  const login = JSON.parse(await crypter.decrypt(guard.uid, conn.login)) as { email: string; password: string };
  let session: FinalSurgeSession | null = conn.session ? JSON.parse(await crypter.decrypt(guard.uid, conn.session)) as FinalSurgeSession : null;
  let sessionChanged = false;
  const freshLogin = async () => { session = await client.login(login.email, login.password); sessionChanged = true; return session; };
  /** Runs a call with the stored session; one fresh login when Final Surge says the session expired. */
  const withSession = async <T>(fn: (s: FinalSurgeSession) => Promise<T>): Promise<T> => {
    if (!session) await freshLogin();
    try { return await fn(session!); }
    catch (err) {
      if (!(err instanceof FinalSurgeError) || err.code !== 'unauthorized' || sessionChanged) throw err;
      await sleep(SYNC.spacingMs);
      return fn(await freshLogin());
    }
  };

  const t = now();
  const initial = !conn.initialDone;
  const startMs = t - (initial ? SYNC.initialBackDays : SYNC.routineBackDays) * DAY;
  const endMs = t + (initial ? SYNC.initialAheadDays : SYNC.routineAheadDays) * DAY;
  const windows = chunks(startMs, endMs);

  // 1. The full list of the window. Any failure stops the run before anything is deleted.
  const rows = new Map<string, WorkoutRow>();
  const skippedBefore = client.skipped;
  for (const [s, e] of windows) {
    for (const r of await withSession((sess) => client.listWorkouts(sess, s, e))) rows.set(r.key, r);
    await sleep(SYNC.spacingMs);
  }
  // Rows came back but not one could be read: Final Surge changed its format. Stop rather than report an empty plan.
  if (!rows.size && client.skipped > skippedBefore) {
    throw new FinalSurgeError('changed', 'No Final Surge workout had a key or date.', undefined, `rows: ${client.skippedFields}`);
  }
  const startDay = windows[0]?.[0] ?? isoDay(startMs), endDay = windows.at(-1)?.[1] ?? isoDay(endMs);
  // Only Final Surge's own plans: another service's plans in the same days are never compared, changed or deleted here.
  const stored = new Map((await store.listPlanned(guard.uid, startDay, endDay)).filter((d) => providerOf(d) === 'finalsurge').map((d) => [d.key, d]));

  // 2. Step detail only for new or changed workouts, nearest days first so the coming week is always complete.
  const today = isoDay(t);
  const changed = [...rows.values()].map((r) => ({ r, hash: stableHash(r.raw) }))
    .filter(({ r, hash }) => stored.get(r.key)?.listHash !== hash)
    .sort((a, b) => Math.abs(Date.parse(a.r.date) - Date.parse(today)) - Math.abs(Date.parse(b.r.date) - Date.parse(today)));
  const upserts: PlannedWorkoutDoc[] = [];
  let more = false;
  for (const [i, { r, hash }] of changed.entries()) {
    if (i >= SYNC.maxDetailCalls) { more = true; break; }
    const steps = await withSession((sess) => client.getWorkoutSteps(sess, r.key));
    await sleep(SYNC.spacingMs);
    const old = stored.get(r.key);
    const at = now();
    const doc: PlannedWorkoutDoc = {
      key: r.key, date: r.date, listHash: hash, rowJson: capJson(r.raw) ?? '{}', stepsJson: capJson(steps),
      firstSeenAt: old?.firstSeenAt ?? at, updatedAt: at,
      history: old ? realChanges({ date: r.date, rowJson: capJson(r.raw) ?? '{}', stepsJson: capJson(steps) },
        [{ changedAt: at, date: old.date, rowJson: old.rowJson, stepsJson: old.stepsJson }, ...old.history]).slice(0, MAX_HISTORY) : [],
    };
    // Keep the history bounded in size too (a Firestore document holds at most 1 MiB).
    while (doc.history.length && JSON.stringify(doc).length > 700_000) doc.history.pop();
    upserts.push(doc);
  }

  // 3. Workouts the coach removed (or moved out of the window): only after a complete listing.
  // A listing that skipped unreadable rows is not complete: a skipped row may be a stored workout, so keep everything.
  const complete = client.skipped === skippedBefore;
  const deletes = complete ? [...stored.keys()].filter((k) => !rows.has(k)) : [];
  if (!(await store.writePlanned(guard, upserts, deletes))) return { outcome: 'discarded', upserts: 0, deletes: 0 };

  const added = upserts.filter((u) => !stored.has(u.key)).length;
  const patch: Partial<FinalSurgeConnection> = {
    leaseUntil: 0, status: 'ok', errorCode: null, failures: 0, lastSyncAt: now(), lastAttemptAt: t,
    planned: Math.max(0, conn.planned + added - deletes.length), notBefore: 0,
    ...(initial && !more ? { initialDone: true } : {}),
  };
  if (sessionChanged && session) patch.session = await crypter.encrypt(guard.uid, JSON.stringify(session));
  if (!(await store.update(guard, patch))) return { outcome: 'discarded', upserts: 0, deletes: 0 };
  return { outcome: more ? 'more' : 'ok', upserts: upserts.length, deletes: deletes.length };
}
