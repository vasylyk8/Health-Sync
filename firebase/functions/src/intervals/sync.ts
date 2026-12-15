/**
 * Keeps a user's Intervals.icu plan up to date (docs/INTERVALS.md). Runs only in the dedicated sync function, the one
 * identity that may decrypt the access token. Read-only towards Intervals.icu.
 *
 * Window: the first import reads 12 months back and 6 weeks ahead; routine runs read 7 days back (more after a long
 * gap) and 6 weeks ahead. One list call per month of window; events come with Intervals.icu's resolved targets.
 *
 * Nothing is deleted on a sync: an event missing from a complete listing gets removedAt (hidden from the AI) so a
 * comparison with an older workout can still say what had been planned.
 */
import { IntervalsClient, IntervalsError, withoutVolatile } from './client.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { MAX_HISTORY, type PlannedWorkoutDoc, type SyncGuard } from '../finalsurge/store.js';
import { chunks, backoffMs, stableHash } from '../finalsurge/sync.js';
import { canReadPlan, type IntervalsConnection, type IntervalsStore, type IntervalsSyncError } from './store.js';
import type { IntervalsEvent } from './plan.js';
import { log } from '../log.js';

export const ICU_SYNC = {
  initialBackDays: 365,
  initialAheadDays: 42,
  routineBackDays: 7,
  routineAheadDays: 42,
  chunkDays: 31,
  spacingMs: 250,
  leaseMs: 9 * 60_000,
  maxJsonBytes: 200_000,
  /** Revoke attempts after a disconnect before the token is dropped anyway (it stays unusable: KROK forgets it). */
  maxRevokeAttempts: 5,
} as const;

/** The plan's day began somewhere on Earth (UTC+14) at this time: versions seen before it are "what was prescribed". */
export const dayBeganAt = (date: string) => Date.parse(`${date}T00:00:00Z`) - 14 * 3_600_000;

export interface IcuSyncDeps {
  store: IntervalsStore;
  crypter: Crypter;
  client: IntervalsClient;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type IcuOutcome = 'ok' | 'skipped' | 'reconnect' | 'error' | 'discarded';
export interface IcuSyncResult { outcome: IcuOutcome; code?: IntervalsSyncError; upserts: number; removed: number; calls: number }

const DAY = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const docKey = (athleteId: string, eventId: string | number) => `icu-${athleteId}-${eventId}`;

/** What the coach prescribed: no resolved targets (leading "_"), thresholds or totals that Intervals.icu computes. */
export function prescription(ev: Record<string, unknown>): unknown {
  const strip = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(strip);
    if (x && typeof x === 'object') {
      return Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [k, strip(v)]));
    }
    return x;
  };
  const { workout_doc: doc, ...rest } = withoutVolatile(ev);
  if (!doc || typeof doc !== 'object') return strip(rest);
  const COMPUTED = new Set(['lthr', 'ftp', 'threshold_pace', 'duration', 'distance']);
  const d = Object.fromEntries(Object.entries(doc as Record<string, unknown>).filter(([k]) => !COMPUTED.has(k)));
  const steps = (s: unknown): unknown => Array.isArray(s) ? s.map((x) => {
    if (!x || typeof x !== 'object') return x;
    const o = x as Record<string, unknown>;
    // A distance step's duration (and a repeat's totals) are Intervals.icu's estimates.
    const { duration, distance, ...r } = o;
    const keep: Record<string, unknown> = { ...r, ...(Array.isArray(o.steps) ? { steps: steps(o.steps) } : {}) };
    if (Array.isArray(o.steps)) return strip(keep);
    if (typeof distance === 'number' && distance > 0) keep.distance = distance; else if (duration !== undefined) keep.duration = duration;
    return strip(keep);
  }) : s;
  return strip({ ...rest, workout_doc: { ...d, steps: steps(d.steps) } });
}

function capJson(v: unknown): string {
  const s = JSON.stringify(v);
  return Buffer.byteLength(s) > ICU_SYNC.maxJsonBytes ? '{}' : s;
}

export async function syncIntervalsUser(deps: IcuSyncDeps, uid: string): Promise<IcuSyncResult> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = now();
  const base = { upserts: 0, removed: 0, calls: 0 };
  const leased = await deps.store.lease(uid, started, ICU_SYNC.leaseMs);
  if (!leased) return { outcome: 'skipped', ...base };
  const { guard, conn } = leased;
  if (conn.status === 'reconnect' || conn.status === 'disconnecting' || conn.notBefore > started || conn.sample || !conn.token) {
    await deps.store.update(guard, { leaseUntil: 0 });
    return { outcome: 'skipped', ...base };
  }
  if (!canReadPlan(conn)) {
    // The athlete allowed sending only: there is no plan to read. Nothing is fetched.
    await deps.store.update(guard, { leaseUntil: 0, status: 'ok', errorCode: null, initialDone: true });
    return { outcome: 'skipped', ...base };
  }
  const client = deps.client;
  const callsBefore = client.calls, skippedBefore = client.skipped;
  try {
    const r = await run(deps, guard, conn, sleep, now);
    const result = { ...r, calls: client.calls - callsBefore };
    log.info('intervals sync', { uid, result: result.outcome, count: result.upserts, removed: result.removed, op: conn.initialDone ? 'routine' : 'initial', ms: now() - started, records: result.calls });
    const skipped = client.skipped - skippedBefore;
    if (skipped) log.warn('intervals events skipped', { uid, job: 'intervalsSync', count: skipped });
    return result;
  } catch (err) {
    const code: IntervalsSyncError = err instanceof IntervalsError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
    const failures = conn.failures + 1;
    const wait = err instanceof IntervalsError && err.code === 'rate_limited' ? Math.max(err.retryAfterMs ?? 0, 3_600_000) : backoffMs(failures);
    // 401: the athlete revoked KROK at Intervals.icu (or the token ended); 403/404: KROK lost access. Both need a new sign-in.
    const reconnect = code === 'unauthorized' || code === 'forbidden';
    await deps.store.update(guard, {
      leaseUntil: 0, lastAttemptAt: started, failures, errorCode: code, notBefore: started + wait, status: reconnect ? 'reconnect' : 'error',
    }).catch(() => false);
    const fields = { uid, job: 'intervalsSync', code, count: failures, records: client.calls - callsBefore };
    // note: HTTP status or fixed words only (IntervalsError.detail), never tokens or values.
    const note = err instanceof IntervalsError ? err.detail : undefined;
    if (code === 'changed' || code === 'crypto' || code === 'internal') log.warn('intervals problem', { ...fields, check: code, note });
    else log.info('intervals sync failed', fields);
    return { outcome: reconnect ? 'reconnect' : 'error', code, ...base, calls: client.calls - callsBefore };
  }
}

async function run(deps: IcuSyncDeps, guard: SyncGuard, conn: IntervalsConnection, sleep: (ms: number) => Promise<void>, now: () => number): Promise<Omit<IcuSyncResult, 'calls'>> {
  const { store, crypter, client } = deps;
  const token = await crypter.decrypt(guard.uid, conn.token!);
  const t = now();
  const initial = !conn.initialDone;
  // After a long gap (sync paused, failures) read back to the last good run so no edit or removal is missed.
  const gapDays = conn.lastSyncAt ? Math.ceil((t - conn.lastSyncAt) / DAY) + 1 : 0;
  const backDays = initial ? ICU_SYNC.initialBackDays : Math.min(ICU_SYNC.initialBackDays, Math.max(ICU_SYNC.routineBackDays, gapDays));
  const startMs = t - backDays * DAY;
  const endMs = t + (initial ? ICU_SYNC.initialAheadDays : ICU_SYNC.routineAheadDays) * DAY;
  const windows = chunks(startMs, endMs, ICU_SYNC.chunkDays);

  // 1. The full listing of the window. Any failure stops the run before anything is marked removed.
  const events = new Map<string, IntervalsEvent>();
  const skippedBefore = client.skipped;
  for (const [s, e] of windows) {
    for (const ev of await client.listEvents(token, conn.athleteId, s, e)) {
      // Events the coach hid from the athlete are not the athlete's plan: never stored.
      if (ev.hide_from_athlete === true) continue;
      events.set(docKey(conn.athleteId, ev.id), ev);
    }
    await sleep(ICU_SYNC.spacingMs);
  }
  if (!events.size && client.skipped > skippedBefore) {
    throw new IntervalsError('changed', 'No Intervals.icu event had an id, date and category.', undefined, 'events: none readable');
  }
  const startDay = windows[0]?.[0] ?? isoDay(startMs), endDay = windows.at(-1)?.[1] ?? isoDay(endMs);
  const stored = new Map((await store.listPlanned(guard.uid, startDay, endDay)).map((d) => [d.key, d]));

  // 2. New or changed events.
  const upserts: PlannedWorkoutDoc[] = [];
  let added = 0;
  for (const [key, ev] of events) {
    const kept = withoutVolatile(ev);
    const listHash = stableHash(kept);
    const old = stored.get(key);
    if (old && old.listHash === listHash && !old.removedAt) continue;
    const at = now();
    const date = ev.start_date_local.slice(0, 10);
    const rowJson = capJson(kept);
    const planHash = stableHash(prescription(ev));
    const history = old && old.planHash && old.planHash !== planHash
      ? [{ changedAt: at, date: old.date, rowJson: old.rowJson, stepsJson: null }, ...old.history].slice(0, MAX_HISTORY) : (old?.history ?? []);
    // Before the day began anywhere this is (still) what was prescribed; afterwards the earlier version stays.
    const preDay = at < dayBeganAt(date) ? { seenAt: at, rowJson, planHash } : (old?.preDay ?? null);
    const doc: PlannedWorkoutDoc = {
      key, provider: 'intervals', date, listHash, planHash, rowJson, stepsJson: null,
      firstSeenAt: old?.firstSeenAt ?? at, updatedAt: at, history, removedAt: null, preDay,
    };
    while (doc.history.length && JSON.stringify(doc).length > 700_000) doc.history.pop();
    if (!old || old.removedAt) added++;
    upserts.push(doc);
  }

  // 3. Events gone from a complete listing: hidden, kept. A listing that skipped events is not complete.
  const complete = client.skipped === skippedBefore;
  let removed = 0;
  if (complete) {
    const at = now();
    for (const [key, d] of stored) {
      if (events.has(key) || d.removedAt) continue;
      upserts.push({ ...d, removedAt: at, updatedAt: at });
      removed++;
    }
  }
  if (!(await store.writePlanned(guard, upserts))) return { outcome: 'discarded', upserts: 0, removed: 0 };

  const patch: Partial<IntervalsConnection> = {
    leaseUntil: 0, status: 'ok', errorCode: null, failures: 0, lastSyncAt: now(), lastAttemptAt: t, notBefore: 0,
    planned: Math.max(0, conn.planned + added - removed), readTo: endDay,
    ...(initial ? { initialDone: true, readFrom: startDay } : {}),
  };
  if (!(await store.update(guard, patch))) return { outcome: 'discarded', upserts: 0, removed: 0 };
  return { outcome: 'ok', upserts: upserts.length - removed, removed };
}

/**
 * Account deletion: the connection is about to go with users/{uid}, so the token (still encrypted) travels in the task.
 * Revokes it at Intervals.icu; 'retry' lets the task queue try again. Nothing is stored.
 */
export async function revokeIntervalsToken(deps: Pick<IcuSyncDeps, 'crypter' | 'client'>, uid: string, token: string, last: boolean): Promise<'done' | 'retry'> {
  try {
    await deps.client.revoke(await deps.crypter.decrypt(uid, token));
    return 'done';
  } catch (err) {
    const code = err instanceof IntervalsError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
    if (last || code === 'crypto') {
      log.warn('intervals problem', { uid, job: 'intervalsRevoke', check: 'revoke_on_delete', code });
      return 'done';
    }
    log.info('intervals revoke failed', { uid, job: 'intervalsRevoke', code });
    return 'retry';
  }
}

/**
 * After a disconnect: revoke KROK's token at Intervals.icu, then forget the connection. Retried by the task queue;
 * after maxRevokeAttempts the token is forgotten anyway (KROK keeps nothing to use it with).
 */
export async function revokeIntervalsUser(deps: IcuSyncDeps, uid: string): Promise<'done' | 'retry' | 'skipped'> {
  const now = deps.now ?? Date.now;
  const leased = await deps.store.lease(uid, now(), ICU_SYNC.leaseMs);
  if (!leased) return 'skipped';
  const { guard, conn } = leased;
  if (conn.status !== 'disconnecting') { await deps.store.update(guard, { leaseUntil: 0 }); return 'skipped'; }
  try {
    if (conn.token) await deps.client.revoke(await deps.crypter.decrypt(uid, conn.token));
    await deps.store.finishDisconnect(uid, guard.connVersion);
    return 'done';
  } catch (err) {
    const attempts = (conn.revokeAttempts ?? 0) + 1;
    const code = err instanceof IntervalsError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
    if (attempts >= ICU_SYNC.maxRevokeAttempts) {
      log.warn('intervals problem', { uid, job: 'intervalsRevoke', check: 'revoke', code, count: attempts });
      await deps.store.finishDisconnect(uid, guard.connVersion);
      return 'done';
    }
    log.info('intervals revoke failed', { uid, job: 'intervalsRevoke', code, count: attempts });
    await deps.store.update(guard, { leaseUntil: 0, revokeAttempts: attempts }).catch(() => false);
    return 'retry';
  }
}
