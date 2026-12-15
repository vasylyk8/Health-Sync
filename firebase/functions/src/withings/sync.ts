/**
 * Keeps a user's Withings body composition, sleep, daily activity and workouts up to date (docs/integrations/plans/withings.md).
 * Runs only in the dedicated sync function (`krok-withings-sync`), the only identity that may decrypt tokens.
 *
 * Sync strategy:
 * - Initial import & weekly full reconciliation (every 7 days): paced listing of the last 2 years across
 *   getmeas (allowlisted non-prohibited types), getactivity, getsummary, and getworkouts. When getworkouts
 *   completes cleanly with zero unreadable items, diffs returned workout IDs against knownWorkoutIds to tombstone
 *   deleted workouts of any age.
 * - Routine sync (every 3 hours): fetches last 14 days for daily metrics (rebuilding complete day rows across
 *   measures + activity + sleep), and last 90 days + lastupdate for workouts (fetching lastupdate BEFORE computing
 *   recent deletions so a recent workout edited to an older date is never tombstoned).
 * - Writes through `src/sources/store.ts` (`ext.withings.daily` and `ext.withings.workout`), fenced by `connVersion`
 *   and account `generation`.
 */
import type { Crypter } from '../finalsurge/crypto.js';
import type { SyncGuard } from '../finalsurge/store.js';
import { backoffMs } from '../finalsurge/sync.js';
import { putRecords, type SourceStoreDeps, type SourceWorkout } from '../sources/store.js';
import {
  WithingsClient,
  WithingsError,
  type WithingsPage,
  type WithingsTokenGrant,
  type WithingsWorkout,
} from './client.js';
import { buildWithingsDays, mapWithingsWorkout } from './map.js';
import type { WithingsConnection, WithingsStore, WithingsSyncError } from './store.js';
import { log } from '../log.js';

export const WT_SYNC = {
  historyDays: 730,
  routineDailyDays: 14,
  routineWorkoutDays: 90,
  fullReconcileDays: 7,
  maxPages: 50,
  maxKnownIds: 5_000,
  spacingMs: 250,
  leaseMs: 9 * 60_000,
  refreshBufferMs: 5 * 60_000,
  maxRevokeAttempts: 5,
} as const;

const DAY = 86_400_000;
const isoDayUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export interface WtSyncDeps {
  store: WithingsStore;
  sources: SourceStoreDeps;
  crypter: Crypter;
  client: WithingsClient;
  clientId: string;
  clientSecret: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type WtOutcome = 'ok' | 'skipped' | 'reconnect' | 'error' | 'discarded';
export interface WtSyncResult {
  outcome: WtOutcome;
  code?: WithingsSyncError;
  days: number;
  workouts: number;
  removed: number;
  calls: number;
}

function parseTokens(raw: string): WithingsTokenGrant {
  const j = JSON.parse(raw) as Partial<WithingsTokenGrant>;
  if (
    typeof j.accessToken !== 'string'
    || typeof j.refreshToken !== 'string'
    || typeof j.expiresAt !== 'number'
    || typeof j.userid !== 'string'
    || !j.userid
  ) {
    throw Object.assign(new Error('Invalid stored Withings tokens'), { name: 'CryptoError' });
  }
  return { accessToken: j.accessToken, refreshToken: j.refreshToken, expiresAt: j.expiresAt, userid: j.userid };
}

function capKnownIds(map: Record<string, number>): Record<string, number> {
  const entries = Object.entries(map);
  if (entries.length <= WT_SYNC.maxKnownIds) return map;
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, WT_SYNC.maxKnownIds));
}

async function fetchPaged<T>(
  fetchPage: (offset?: number) => Promise<WithingsPage<T>>,
  sleep: (ms: number) => Promise<void>,
): Promise<{ items: T[]; complete: boolean }> {
  const items: T[] = [];
  let offset: number | undefined;
  let page = 0;
  let complete = true;
  while (page < WT_SYNC.maxPages) {
    page++;
    const res = await fetchPage(offset);
    items.push(...res.items);
    if (!res.more || res.offset <= 0 || res.offset === offset) break;
    offset = res.offset;
    if (page >= WT_SYNC.maxPages) {
      complete = false;
      break;
    }
    await sleep(WT_SYNC.spacingMs);
  }
  return { items, complete };
}

export async function syncWithingsUser(deps: WtSyncDeps, uid: string): Promise<WtSyncResult> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = now();
  const base = { days: 0, workouts: 0, removed: 0, calls: 0 };

  const leased = await deps.store.lease(uid, started, WT_SYNC.leaseMs);
  if (!leased) return { outcome: 'skipped', ...base };
  const { guard, conn } = leased;
  if (conn.status === 'reconnect' || conn.status === 'disconnecting' || conn.status === 'disconnected' || conn.notBefore > started || conn.sample || !conn.tokens) {
    await deps.store.update(guard, { leaseUntil: 0 });
    return { outcome: 'skipped', ...base };
  }

  const client = deps.client;
  const callsBefore = client.calls;
  const skippedBefore = client.skipped;
  try {
    const r = await run(deps, guard, conn, sleep, now);
    const result: WtSyncResult = { ...r, calls: client.calls - callsBefore };
    log.info('withings sync', {
      uid,
      result: result.outcome,
      count: result.days + result.workouts,
      days: result.days,
      workouts: result.workouts,
      removed: result.removed,
      op: conn.initialDone ? 'routine' : 'initial',
      ms: now() - started,
      records: result.calls,
    });
    const skipped = client.skipped - skippedBefore;
    if (skipped) log.warn('withings items skipped', { uid, job: 'withingsSync', count: skipped });
    return result;
  } catch (err) {
    const code: WithingsSyncError = err instanceof WithingsError
      ? err.code
      : (err as { name?: string }).name === 'CryptoError'
        ? 'crypto'
        : 'internal';
    const failures = conn.failures + 1;
    const wait = err instanceof WithingsError && err.code === 'rate_limited'
      ? Math.max(err.retryAfterMs ?? 0, 3_600_000)
      : backoffMs(failures);
    const reconnect = code === 'unauthorized' || code === 'forbidden';
    await deps.store.update(guard, {
      leaseUntil: 0,
      lastAttemptAt: started,
      failures,
      errorCode: code,
      notBefore: started + wait,
      status: reconnect ? 'reconnect' : 'error',
    }).catch(() => false);
    const fields = { uid, job: 'withingsSync', code, count: failures, records: client.calls - callsBefore };
    const note = err instanceof WithingsError ? err.detail : undefined;
    if (code === 'changed' || code === 'crypto' || code === 'internal') {
      log.warn('withings problem', { ...fields, check: code, note });
    } else {
      log.info('withings sync failed', fields);
    }
    return { outcome: reconnect ? 'reconnect' : 'error', code, ...base, calls: client.calls - callsBefore };
  }
}

async function run(
  deps: WtSyncDeps,
  guard: SyncGuard,
  conn: WithingsConnection,
  sleep: (ms: number) => Promise<void>,
  now: () => number,
): Promise<Omit<WtSyncResult, 'calls'>> {
  const t = now();
  let grant = parseTokens(await deps.crypter.decrypt(guard.uid, conn.tokens!));

  // Refresh proactively if within 5 minutes of expiry; persist rotated refresh token immediately before fetching.
  if (grant.expiresAt <= t + WT_SYNC.refreshBufferMs) {
    if (!deps.clientId || !deps.clientSecret) {
      throw new WithingsError('unavailable', 'Withings client credentials are not configured.', undefined, 'client_secret');
    }
    grant = await deps.client.refreshToken({
      clientId: deps.clientId,
      clientSecret: deps.clientSecret,
      refreshToken: grant.refreshToken,
    });
    const encrypted = await deps.crypter.encrypt(guard.uid, JSON.stringify(grant));
    const saved = await deps.store.update(guard, { tokens: encrypted });
    if (!saved) return { outcome: 'discarded', days: 0, workouts: 0, removed: 0 };
  }

  const fullReconcile = !conn.initialDone
    || !conn.lastFullReconcileAt
    || t - conn.lastFullReconcileAt >= WT_SYNC.fullReconcileDays * DAY;

  const dailyStartMs = t - (fullReconcile ? WT_SYNC.historyDays : WT_SYNC.routineDailyDays) * DAY;
  const workoutStartMs = t - (fullReconcile ? WT_SYNC.historyDays : WT_SYNC.routineWorkoutDays) * DAY;
  const endYmd = isoDayUtc(t + DAY); // +1 day handles timezones ahead of UTC.
  const dailyStartYmd = isoDayUtc(dailyStartMs);
  const workoutStartYmd = isoDayUtc(workoutStartMs);
  // Start getMeasures 24h before dailyStartYmd 00:00Z so morning readings in every timezone (UTC-12..UTC+14)
  // are included for dailyStartYmd, preventing partial-day replacement of previously stored body composition.
  const measureStartMs = Date.parse(`${dailyStartYmd}T00:00:00Z`) - DAY;

  // 1. Fetch body composition / temperature / SpO2 / VO2max measures.
  const measures = await fetchPaged(
    (offset) => deps.client.getMeasures(grant.accessToken, {
      startdate: Math.floor(measureStartMs / 1000),
      enddate: Math.floor((t + DAY) / 1000),
      offset,
    }),
    sleep,
  );
  await sleep(WT_SYNC.spacingMs);

  // 2. Fetch daily activity summaries.
  const activities = await fetchPaged(
    (offset) => deps.client.getActivity(grant.accessToken, {
      startdateymd: dailyStartYmd,
      enddateymd: endYmd,
      offset,
    }),
    sleep,
  );
  await sleep(WT_SYNC.spacingMs);

  // 3. Fetch nightly sleep summaries.
  const sleeps = await fetchPaged(
    (offset) => deps.client.getSleepSummary(grant.accessToken, {
      startdateymd: dailyStartYmd,
      enddateymd: endYmd,
      offset,
    }),
    sleep,
  );
  await sleep(WT_SYNC.spacingMs);

  // Never replace complete days with partial data when any daily endpoint was truncated by maxPages.
  if (!measures.complete || !activities.complete || !sleeps.complete) {
    throw new WithingsError('changed', 'Withings daily listing was truncated before completion.', undefined, 'daily_truncated');
  }

  // Filter out any pre-window buffer day so every published day has complete measures, activity, and sleep.
  const days = buildWithingsDays({
    measures: measures.items,
    activities: activities.items,
    sleeps: sleeps.items,
  }).filter((d) => d.day >= dailyStartYmd);

  // 4. Fetch workouts + reconcile deletions (always bounded to the fetched workout window + 1-day tz margin).
  const workoutSkippedBefore = deps.client.skipped;
  const byId = new Map<string, SourceWorkout>();
  const removedIds: string[] = [];
  const nextKnown: Record<string, number> = { ...(conn.knownWorkoutIds ?? {}) };
  let unmapped = 0;

  const addWorkouts = (list: WithingsWorkout[], track?: Set<string>) => {
    for (const raw of list) {
      const w = mapWithingsWorkout(raw);
      if (!w) { unmapped++; continue; }
      byId.set(w.providerId, w);
      track?.add(w.providerId);
      nextKnown[w.providerId] = w.e;
    }
  };

  if (fullReconcile) {
    const all = await fetchPaged(
      (offset) => deps.client.getWorkouts(grant.accessToken, {
        startdateymd: workoutStartYmd,
        enddateymd: endYmd,
        offset,
      }),
      sleep,
    );
    const seen = new Set<string>();
    addWorkouts(all.items, seen);
    const hadUnreadable = deps.client.skipped > workoutSkippedBefore || unmapped > 0;
    if (all.complete && !hadUnreadable) {
      // Only infer deletion for workouts inside the fetched 730-day window (+1 day tz margin), never older ones.
      const cutoff = workoutStartMs + DAY;
      for (const [id, endMs] of Object.entries(conn.knownWorkoutIds ?? {})) {
        if (endMs >= cutoff && !seen.has(id)) {
          removedIds.push(id);
          delete nextKnown[id];
        }
      }
    }
  } else {
    const recent = await fetchPaged(
      (offset) => deps.client.getWorkouts(grant.accessToken, {
        startdateymd: workoutStartYmd,
        enddateymd: endYmd,
        offset,
      }),
      sleep,
    );
    const seenRecent = new Set<string>();
    addWorkouts(recent.items, seenRecent);
    // Fetch lastupdate BEFORE computing deletions so a recent workout edited to an older date is never tombstoned.
    if (conn.lastSyncAt) {
      await sleep(WT_SYNC.spacingMs);
      const updated = await fetchPaged(
        (offset) => deps.client.getWorkouts(grant.accessToken, {
          lastupdate: Math.floor((conn.lastSyncAt! - DAY) / 1000),
          offset,
        }),
        sleep,
      );
      addWorkouts(updated.items);
    }
    const hadUnreadable = deps.client.skipped > workoutSkippedBefore || unmapped > 0;
    if (recent.complete && !hadUnreadable) {
      const cutoff = workoutStartMs + DAY;
      for (const [id, endMs] of Object.entries(conn.knownWorkoutIds ?? {})) {
        if (endMs >= cutoff && !seenRecent.has(id) && !byId.has(id)) {
          removedIds.push(id);
          delete nextKnown[id];
        }
      }
    }
  }

  const workouts = [...byId.values()];
  const resDaily = await putRecords(deps.sources, {
    uid: guard.uid,
    provider: 'withings',
    label: 'Withings',
    connVersion: guard.connVersion,
    generation: guard.generation,
    days,
    window: { start: dailyStartMs, end: t },
  });
  if (resDaily.daily === 'discarded') return { outcome: 'discarded', days: 0, workouts: 0, removed: 0 };

  const resWorkouts = await putRecords(deps.sources, {
    uid: guard.uid,
    provider: 'withings',
    label: 'Withings',
    connVersion: guard.connVersion,
    generation: guard.generation,
    workouts,
    removedIds: removedIds.length ? removedIds : undefined,
    window: { start: workoutStartMs, end: t },
  });
  if (resWorkouts.workout === 'discarded') return { outcome: 'discarded', days: 0, workouts: 0, removed: 0 };

  const cappedKnown = capKnownIds(nextKnown);
  const doneAt = now();
  const nextDays = fullReconcile ? days.length : Math.max(conn.days ?? 0, days.length);
  const updated = await deps.store.update(guard, {
    status: 'ok',
    errorCode: null,
    initialDone: true,
    lastSyncAt: doneAt,
    lastAttemptAt: doneAt,
    ...(fullReconcile ? { lastFullReconcileAt: doneAt } : {}),
    notBefore: 0,
    failures: 0,
    leaseUntil: 0,
    workouts: Object.keys(cappedKnown).length,
    days: nextDays,
    knownWorkoutIds: cappedKnown,
  });
  if (!updated) return { outcome: 'discarded', days: 0, workouts: 0, removed: 0 };
  return { outcome: 'ok', days: days.length, workouts: workouts.length, removed: removedIds.length };
}

/**
 * Account deletion: the connection is about to go with users/{uid}, so the encrypted tokens travel in the task.
 * Revokes access at Withings; 'retry' lets the task queue try again. Nothing is stored.
 */
export async function revokeWithingsToken(
  deps: Pick<WtSyncDeps, 'crypter' | 'client' | 'clientId' | 'clientSecret'>,
  uid: string,
  tokens: string,
  last: boolean,
): Promise<'done' | 'retry'> {
  try {
    if (!deps.clientId || !deps.clientSecret) {
      throw new WithingsError('unavailable', 'Withings client credentials are not configured.', undefined, 'client_secret');
    }
    const grant = parseTokens(await deps.crypter.decrypt(uid, tokens));
    await deps.client.revokeUser({ clientId: deps.clientId, clientSecret: deps.clientSecret, userid: grant.userid });
    return 'done';
  } catch (err) {
    const code = err instanceof WithingsError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
    if (last || code === 'crypto') {
      log.warn('withings problem', { uid, job: 'withingsRevoke', check: 'revoke_on_delete', code });
      return 'done';
    }
    log.info('withings revoke failed', { uid, job: 'withingsRevoke', code });
    return 'retry';
  }
}

/**
 * After a disconnect: revoke KROK's access at Withings, then clear tokens and finalize the disconnected tombstone.
 * Retried by the task queue; after maxRevokeAttempts tokens are cleared anyway.
 */
export async function revokeWithingsUser(deps: WtSyncDeps, uid: string): Promise<'done' | 'retry' | 'skipped'> {
  const now = deps.now ?? Date.now;
  const leased = await deps.store.lease(uid, now(), WT_SYNC.leaseMs);
  if (!leased) return 'skipped';
  const { guard, conn } = leased;
  if (conn.status !== 'disconnecting') {
    await deps.store.update(guard, { leaseUntil: 0 });
    return 'skipped';
  }
  try {
    if (conn.tokens) {
      if (!deps.clientId || !deps.clientSecret) {
        throw new WithingsError('unavailable', 'Withings client credentials are not configured.', undefined, 'client_secret');
      }
      const grant = parseTokens(await deps.crypter.decrypt(uid, conn.tokens));
      await deps.client.revokeUser({ clientId: deps.clientId, clientSecret: deps.clientSecret, userid: grant.userid });
    }
    await deps.store.finishDisconnect(uid, guard.connVersion);
    return 'done';
  } catch (err) {
    const attempts = (conn.revokeAttempts ?? 0) + 1;
    const code = err instanceof WithingsError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
    if (attempts >= WT_SYNC.maxRevokeAttempts || code === 'crypto') {
      log.warn('withings problem', { uid, job: 'withingsRevoke', check: 'revoke', code, count: attempts });
      await deps.store.finishDisconnect(uid, guard.connVersion);
      return 'done';
    }
    log.info('withings revoke failed', { uid, job: 'withingsRevoke', code, count: attempts });
    await deps.store.update(guard, { leaseUntil: 0, revokeAttempts: attempts }).catch(() => false);
    return 'retry';
  }
}
