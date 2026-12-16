/**
 * Keeps a user's Polar workouts and daily metrics up to date (docs/integrations/plans/polar.md).
 * Runs only in the dedicated polarSyncTask function (krok-polar-sync SA, the only identity that may
 * decrypt Polar tokens).
 *
 * - Full history (v4): progressive 365-day backfill in 30-day steps (newest 30 days first), then
 *   routine 7-day syncs (expanding after a gap up to 90 days) with full edit + deletion reconciliation
 *   for both workouts (removedIds) and daily rows (removedDays).
 * - Live sync (v3): fetches Cardio Load and SleepWise (v3-only), and falls back to v3 exercises,
 *   sleep, Nightly Recharge and daily activity only when v4 is not connected (never double-counting).
 * - Writes exclusively through sources/store.ts (ext.polar.workout, ext.polar.daily).
 */
import type { Crypter } from '../finalsurge/crypto.js';
import { backoffMs } from '../finalsurge/sync.js';
import { withDuck } from '../query/duck.js';
import { loadType } from '../query/context.js';
import { extType, purgeProvider, putRecords, type SourceStoreDeps, type SourceWorkout } from '../sources/store.js';
import { PolarClient, PolarError } from './client.js';
import type { PolarConfig } from './connect.js';
import { mapV3Exercise, mapV4Session, mergePolarDays } from './map.js';
import type { PolarConnection, PolarGuard, PolarStore, PolarSyncError } from './store.js';
import { log } from '../log.js';

export const POLAR_SYNC = {
  initialBackDays: 365,
  backfillChunkDays: 30,
  routineBackDays: 7,
  maxRoutineGapDays: 90,
  spacingMs: 150,
  leaseMs: 9 * 60_000,
  tokenRefreshBufferMs: 5 * 60_000,
  maxRevokeAttempts: 5,
} as const;

const DAY = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (day: string, delta: number) => isoDay(Date.parse(`${day}T00:00:00Z`) + delta * DAY);

export interface PolarSyncDeps {
  store: PolarStore;
  sources: SourceStoreDeps;
  crypter: Crypter;
  client: PolarClient;
  config: Pick<PolarConfig, 'v4ClientId' | 'v4ClientSecret' | 'v3ClientId' | 'v3ClientSecret'>;
  enqueueBackfill?: (uid: string) => Promise<void>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type PolarOutcome = 'ok' | 'skipped' | 'reconnect' | 'error' | 'discarded';
export interface PolarSyncResult {
  outcome: PolarOutcome;
  code?: PolarSyncError;
  workouts: number;
  days: number;
  removedWorkouts: number;
  removedDays: number;
  calls: number;
}

interface V4TokenPayload { accessToken: string; refreshToken: string; expiresAt: number }
interface V3TokenPayload { accessToken: string; xUserId: string }

/** Reads currently stored Polar workout providerIds and daily dates in [startMs, endMs) for deletion reconciliation. */
async function listStoredInWindow(
  sources: SourceStoreDeps,
  uid: string,
  startMs: number,
  endMs: number,
  startDay: string,
  endDay: string,
): Promise<{ workoutIds: string[]; days: string[] }> {
  const [wMan, dMan] = await Promise.all([
    sources.meta.getManifest(uid, extType('polar', 'workout')),
    sources.meta.getManifest(uid, extType('polar', 'daily')),
  ]);
  if (!wMan && !dMan) return { workoutIds: [], days: [] };
  const qDeps = { meta: sources.meta, data: sources.data, uid, tz: 'UTC', now: sources.now };
  return withDuck(async (c, dir) => {
    const workoutIds: string[] = [];
    const days: string[] = [];
    const budget = { bytes: 0 };
    if (wMan) {
      await loadType(c, dir, qDeps, extType('polar', 'workout'), 'all', 'pw', { what: 'raw', budget });
      const reader = await c.runAndReadAll(`SELECT id FROM pw WHERE k = 'w' AND s >= ${startMs} AND s < ${endMs}`);
      for (const row of reader.getRowObjects()) {
        const id = String(row.id ?? '');
        if (id.startsWith('polar:')) workoutIds.push(id.slice('polar:'.length));
      }
    }
    if (dMan) {
      await loadType(c, dir, qDeps, extType('polar', 'daily'), [startMs, endMs], 'pd', { what: 'raw', budget });
      const reader = await c.runAndReadAll(`SELECT id FROM pd WHERE k = 'day' AND id >= '${startDay}' AND id < '${endDay}'`);
      for (const row of reader.getRowObjects()) {
        const day = String(row.id ?? '');
        if (/^\d{4}-\d{2}-\d{2}$/.test(day)) days.push(day);
      }
    }
    return { workoutIds, days };
  });
}

export async function syncPolarUser(deps: PolarSyncDeps, uid: string): Promise<PolarSyncResult> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = now();
  const base = { workouts: 0, days: 0, removedWorkouts: 0, removedDays: 0, calls: 0 };
  const leased = await deps.store.lease(uid, started, POLAR_SYNC.leaseMs);
  if (!leased) return { outcome: 'skipped', ...base };
  const { guard, conn } = leased;
  const v4Active = !!conn.v4 && conn.v4.status !== 'reconnect' && !!conn.v4.token;
  const v3Active = !!conn.v3 && conn.v3.status !== 'reconnect' && !!conn.v3.token;
  if (conn.status === 'disconnecting' || conn.notBefore > started || conn.sample || (!v4Active && !v3Active)) {
    await deps.store.update(guard, { leaseUntil: 0 });
    return { outcome: 'skipped', ...base };
  }

  const callsBefore = deps.client.calls;
  try {
    const r = await runSync(deps, guard, conn, v4Active, v3Active, sleep, now);
    const result = { ...r, calls: deps.client.calls - callsBefore };
    log.info('polar sync', {
      uid, result: result.outcome, workouts: result.workouts, days: result.days,
      removedWorkouts: result.removedWorkouts, removedDays: result.removedDays,
      ms: now() - started, calls: result.calls,
    });
    return result;
  } catch (err) {
    const code: PolarSyncError = err instanceof PolarError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
    const failures = conn.failures + 1;
    const wait = err instanceof PolarError && err.code === 'rate_limited'
      ? Math.max(err.retryAfterMs ?? 0, 3_600_000)
      : backoffMs(failures);
    const reconnect = code === 'unauthorized' || code === 'forbidden';
    await deps.store.update(guard, {
      leaseUntil: 0, lastAttemptAt: started, failures, errorCode: code,
      notBefore: started + wait, status: reconnect ? 'reconnect' : 'error',
    }).catch(() => false);
    const fields = { uid, job: 'polarSync', code, count: failures, calls: deps.client.calls - callsBefore };
    const note = err instanceof PolarError ? err.detail : undefined;
    if (code === 'changed' || code === 'crypto' || code === 'internal') log.warn('polar problem', { ...fields, check: code, note });
    else log.info('polar sync failed', fields);
    return { outcome: reconnect ? 'reconnect' : 'error', code, ...base, calls: deps.client.calls - callsBefore };
  }
}

async function runSync(
  deps: PolarSyncDeps,
  guard: PolarGuard,
  conn: PolarConnection,
  v4Active: boolean,
  v3Active: boolean,
  sleep: (ms: number) => Promise<void>,
  now: () => number,
): Promise<Omit<PolarSyncResult, 'calls'>> {
  const t = now();
  const today = isoDay(t);
  const tomorrow = addDays(today, 1);

  const nextV4 = conn.v4 ? { ...conn.v4 } : null;
  const nextV3 = conn.v3 ? { ...conn.v3 } : null;
  let needsMoreBackfill = false;

  const workoutsById = new Map<string, SourceWorkout>();
  const v4Sleeps: Record<string, unknown>[] = [];
  const v4Recharge: Record<string, unknown>[] = [];
  const v4Activities: Record<string, unknown>[] = [];
  let v4Calendar: Record<string, unknown>[] = [];
  let v4Temps: Record<string, unknown>[] = [];
  let v3Sleeps: Record<string, unknown>[] = [];
  let v3Recharge: Record<string, unknown>[] = [];
  let v3Activities: Record<string, unknown>[] = [];
  let v3CardioLoad: Record<string, unknown>[] = [];
  let v3Alertness: Record<string, unknown>[] = [];
  let v3Bedtime: Record<string, unknown>[] = [];

  let windowStartDay = addDays(today, -POLAR_SYNC.routineBackDays);
  let windowEndDay = tomorrow;
  let v4Succeeded = false;
  let v3Succeeded = false;

  // 1. Polar v4 (Full history + authoritative workouts/sleep/recharge/activity/body/temperature)
  if (v4Active && nextV4?.token) {
    try {
      const tok = JSON.parse(await deps.crypter.decrypt(guard.uid, nextV4.token)) as V4TokenPayload;
      let accessToken = tok.accessToken;
      if (tok.expiresAt - now() < POLAR_SYNC.tokenRefreshBufferMs) {
        const refreshed = await deps.client.refreshV4Token({
          clientId: deps.config.v4ClientId,
          clientSecret: deps.config.v4ClientSecret,
          refreshToken: tok.refreshToken,
        });
        accessToken = refreshed.accessToken;
        const enc = await deps.crypter.encrypt(guard.uid, JSON.stringify({
          accessToken: refreshed.accessToken,
          refreshToken: refreshed.refreshToken,
          expiresAt: now() + refreshed.expiresIn * 1000,
        }));
        nextV4.token = enc;
        if (!(await deps.store.update(guard, { v4: nextV4 }))) {
          return { outcome: 'discarded', workouts: 0, days: 0, removedWorkouts: 0, removedDays: 0 };
        }
      }

      // Determine window: progressive 30-day backfill vs routine 7-day window.
      const oldestLimit = addDays(today, -POLAR_SYNC.initialBackDays);
      if (!nextV4.initialDone) {
        windowEndDay = nextV4.backfillCursor ?? tomorrow;
        const proposedStart = addDays(windowEndDay, -POLAR_SYNC.backfillChunkDays);
        windowStartDay = proposedStart < oldestLimit ? oldestLimit : proposedStart;
        if (windowStartDay > oldestLimit) {
          nextV4.backfillCursor = windowStartDay;
          needsMoreBackfill = true;
        } else {
          nextV4.backfillCursor = null;
          nextV4.initialDone = true;
        }
      } else {
        const gapDays = conn.lastSyncAt ? Math.ceil((t - conn.lastSyncAt) / DAY) + 1 : POLAR_SYNC.routineBackDays;
        const backDays = Math.min(POLAR_SYNC.maxRoutineGapDays, Math.max(POLAR_SYNC.routineBackDays, gapDays));
        windowStartDay = addDays(today, -backDays);
        windowEndDay = tomorrow;
      }

      const sports = await deps.client.listSports(accessToken);
      await sleep(POLAR_SYNC.spacingMs);

      // Training sessions: summary list first, then 1-day feature calls only for dates with sessions.
      const sessionSummaries = await deps.client.listTrainingSessions(accessToken, windowStartDay, windowEndDay);
      const sessionDays = new Set<string>();
      for (const s of sessionSummaries) {
        const st = typeof s.startTime === 'string' ? s.startTime.slice(0, 10) : '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(st)) sessionDays.add(st);
      }
      if (sessionDays.size) {
        for (const day of [...sessionDays].sort()) {
          await sleep(POLAR_SYNC.spacingMs);
          const detailed = await deps.client.listTrainingSessions(
            accessToken, day, addDays(day, 1),
            ['laps', 'strength-training-results', 'training-load-report'],
          );
          for (const raw of detailed) {
            const w = mapV4Session(raw, sports);
            if (w) workoutsById.set(w.providerId, w);
          }
        }
      }

      // Sleeps: 30-day date list, then 1-day evaluation+score for dates with sleep.
      const sleepDates = new Set<string>();
      for (let cur = windowStartDay; cur < windowEndDay; cur = addDays(cur, 28)) {
        const to = addDays(cur, 28) < windowEndDay ? addDays(cur, 28) : windowEndDay;
        await sleep(POLAR_SYNC.spacingMs);
        const list = await deps.client.listSleeps(accessToken, cur, to);
        for (const s of list) {
          const d = typeof s.sleepDate === 'string' ? s.sleepDate.slice(0, 10) : '';
          if (/^\d{4}-\d{2}-\d{2}$/.test(d)) sleepDates.add(d);
        }
      }
      for (const day of [...sleepDates].sort()) {
        await sleep(POLAR_SYNC.spacingMs);
        v4Sleeps.push(...(await deps.client.listSleeps(accessToken, day, addDays(day, 1), ['sleep-evaluation', 'sleep-score'])));
      }

      // Nightly Recharge: 28-day chunks (summary already included without per-day calls).
      for (let cur = windowStartDay; cur < windowEndDay; cur = addDays(cur, 28)) {
        const to = addDays(cur, 28) < windowEndDay ? addDays(cur, 28) : windowEndDay;
        await sleep(POLAR_SYNC.spacingMs);
        v4Recharge.push(...(await deps.client.listNightlyRecharge(accessToken, cur, to)));
      }

      // Daily activity: date list, then 1-day samples for active dates.
      const actDates = new Set<string>();
      await sleep(POLAR_SYNC.spacingMs);
      for (const a of await deps.client.listActivities(accessToken, windowStartDay, windowEndDay)) {
        const d = typeof a.date === 'string' ? a.date.slice(0, 10) : '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(d)) actDates.add(d);
      }
      for (const day of [...actDates].sort()) {
        await sleep(POLAR_SYNC.spacingMs);
        v4Activities.push(...(await deps.client.listActivities(accessToken, day, addDays(day, 1), ['samples'])));
      }

      // Calendar (weight & physical info) and Temperature (up to 90 days per call).
      await sleep(POLAR_SYNC.spacingMs);
      v4Calendar = await deps.client.listCalendar(accessToken, windowStartDay, windowEndDay);
      await sleep(POLAR_SYNC.spacingMs);
      v4Temps = await deps.client.listTemperature(accessToken, windowStartDay, windowEndDay);

      nextV4.status = 'ok';
      nextV4.errorCode = null;
      v4Succeeded = true;
    } catch (err) {
      const code: PolarSyncError = err instanceof PolarError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
      if (code === 'unauthorized' || code === 'forbidden') {
        nextV4.status = 'reconnect';
        nextV4.errorCode = code;
        if (!v3Active) throw err;
      } else {
        throw err;
      }
    }
  }

  // 2. Polar v3 (Live sync: Cardio Load + SleepWise; fallback workouts/sleep/recharge/activity if v4 isn't active).
  // Skip v3 during older v4 backfill chunks (windowEndDay < tomorrow): v3 only serves the last 28 days, and writing
  // v3-only dates outside the v4 window would overwrite already-imported v4 metrics on those recent days.
  const fetchV3 = v3Active && !!nextV3?.token && (!v4Succeeded || windowEndDay === tomorrow);
  if (fetchV3 && nextV3?.token) {
    try {
      const tok = JSON.parse(await deps.crypter.decrypt(guard.uid, nextV3.token)) as V3TokenPayload;
      await sleep(POLAR_SYNC.spacingMs);
      v3CardioLoad = await deps.client.listV3CardioLoad(tok.accessToken);
      await sleep(POLAR_SYNC.spacingMs);
      v3Alertness = await deps.client.listV3SleepWiseAlertness(tok.accessToken);
      await sleep(POLAR_SYNC.spacingMs);
      v3Bedtime = await deps.client.listV3SleepWiseBedtime(tok.accessToken);

      if (!v4Succeeded) {
        await sleep(POLAR_SYNC.spacingMs);
        for (const ex of await deps.client.listV3Exercises(tok.accessToken)) {
          const w = mapV3Exercise(ex);
          if (w) workoutsById.set(w.providerId, w);
        }
        await sleep(POLAR_SYNC.spacingMs);
        v3Sleeps = await deps.client.listV3Sleeps(tok.accessToken);
        await sleep(POLAR_SYNC.spacingMs);
        v3Recharge = await deps.client.listV3NightlyRecharge(tok.accessToken);
        await sleep(POLAR_SYNC.spacingMs);
        v3Activities = await deps.client.listV3Activities(tok.accessToken);
        windowStartDay = addDays(today, -28);
        windowEndDay = tomorrow;
      }
      nextV3.status = 'ok';
      nextV3.errorCode = null;
      v3Succeeded = true;
    } catch (err) {
      const code: PolarSyncError = err instanceof PolarError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
      if (code === 'unauthorized' || code === 'forbidden') {
        nextV3.status = 'reconnect';
        nextV3.errorCode = code;
        if (!v4Succeeded) throw err;
      } else if (!v4Succeeded) {
        throw err;
      } else {
        // v4 succeeded; mark v3 transient error without failing the whole v4 write.
        nextV3.status = 'error';
        nextV3.errorCode = code;
      }
    }
  }

  // 3. Merge daily rows & compute deletions for the fetched window.
  // When v4 succeeded, restrict merged days strictly to [windowStartDay, windowEndDay) so v3-only dates
  // outside the v4 window never replace complete v4 days stored earlier.
  const mergedDays = mergePolarDays({
    v4Sleeps, v4Recharge, v4Activities, v4Calendar, v4Temps,
    v3Sleeps, v3Recharge, v3Activities, v3CardioLoad, v3Alertness, v3Bedtime,
  });
  const days = v4Succeeded
    ? mergedDays.filter((d) => d.day >= windowStartDay && d.day < windowEndDay)
    : mergedDays;
  const workouts = [...workoutsById.values()];
  const startMs = Date.parse(`${windowStartDay}T00:00:00Z`);
  const endMs = Date.parse(`${windowEndDay}T00:00:00Z`);

  // Reconcile deletions and distinct added counts when we completed a full listing of the window.
  let removedIds: string[] = [];
  let removedDays: string[] = [];
  let addedWorkouts = workouts.length;
  let addedDays = days.length;
  if (v4Succeeded || v3Succeeded) {
    const existing = await listStoredInWindow(deps.sources, guard.uid, startMs, endMs, windowStartDay, windowEndDay);
    const existingWorkoutSet = new Set(existing.workoutIds);
    const existingDaySet = new Set(existing.days);
    const liveWorkoutIds = new Set(workouts.map((w) => w.providerId));
    const liveDays = new Set(days.map((d) => d.day));
    removedIds = existing.workoutIds.filter((id) => !liveWorkoutIds.has(id));
    removedDays = existing.days.filter((d) => !liveDays.has(d));
    addedWorkouts = workouts.filter((w) => !existingWorkoutSet.has(w.providerId)).length;
    addedDays = days.filter((d) => !existingDaySet.has(d.day)).length;
  }

  const res = await putRecords(deps.sources, {
    uid: guard.uid,
    provider: 'polar',
    label: 'Polar',
    connVersion: guard.connVersion,
    generation: guard.generation,
    workouts,
    days,
    removedIds,
    removedDays,
    window: { start: startMs, end: endMs },
  });
  if (res.workout === 'discarded' || res.daily === 'discarded') {
    return { outcome: 'discarded', workouts: 0, days: 0, removedWorkouts: 0, removedDays: 0 };
  }

  const anyReconnect = nextV4?.status === 'reconnect' || nextV3?.status === 'reconnect';
  const overallStatus: PolarConnection['status'] = needsMoreBackfill ? 'syncing' : anyReconnect ? 'reconnect' : 'ok';
  const overallError = nextV4?.errorCode ?? nextV3?.errorCode ?? null;

  const updated = await deps.store.update(guard, {
    leaseUntil: 0,
    v4: nextV4,
    v3: nextV3,
    status: overallStatus,
    errorCode: overallError,
    failures: 0,
    lastSyncAt: now(),
    lastAttemptAt: t,
    notBefore: 0,
    workouts: Math.max(0, conn.workouts + addedWorkouts - removedIds.length),
    days: Math.max(0, conn.days + addedDays - removedDays.length),
  });
  if (!updated) return { outcome: 'discarded', workouts: 0, days: 0, removedWorkouts: 0, removedDays: 0 };

  if (needsMoreBackfill && deps.enqueueBackfill) {
    await deps.enqueueBackfill(guard.uid).catch((err: { code?: string }) =>
      log.warn('polar problem', { uid: guard.uid, job: 'polarSync', check: 'enqueue_backfill_failed', code: err.code ?? 'internal' }),
    );
  }
  return { outcome: 'ok', workouts: workouts.length, days: days.length, removedWorkouts: removedIds.length, removedDays: removedDays.length };
}

/**
 * Revokes encrypted Polar v3/v4 tokens directly (used on account deletion when user.deleting is already true
 * and the connection doc may be deleted before the task runs).
 */
export async function revokePolarTokens(
  deps: Pick<PolarSyncDeps, 'crypter' | 'client' | 'config'>,
  uid: string,
  tokens: { v4Token?: string | null; v3Token?: string | null },
): Promise<void> {
  if (tokens.v3Token) {
    const tok = JSON.parse(await deps.crypter.decrypt(uid, tokens.v3Token)) as V3TokenPayload;
    await deps.client.deregisterV3User(tok.accessToken, tok.xUserId);
  }
  if (tokens.v4Token) {
    const tok = JSON.parse(await deps.crypter.decrypt(uid, tokens.v4Token)) as V4TokenPayload;
    await deps.client.revokeV4Token({
      clientId: deps.config.v4ClientId,
      clientSecret: deps.config.v4ClientSecret,
      token: tok.refreshToken,
    });
  }
}

/**
 * After disconnect: de-registers the v3 user and best-effort revokes the v4 token, ensures stored
 * Polar data is purged, then deletes the connection document.
 */
export async function revokePolarUser(deps: PolarSyncDeps, uid: string): Promise<'done' | 'retry' | 'skipped'> {
  const now = deps.now ?? Date.now;
  const leased = await deps.store.lease(uid, now(), POLAR_SYNC.leaseMs);
  if (!leased) return 'skipped';
  const { guard, conn } = leased;
  if (conn.status !== 'disconnecting') {
    await deps.store.update(guard, { leaseUntil: 0 });
    return 'skipped';
  }
  try {
    await revokePolarTokens(deps, uid, { v4Token: conn.v4?.token, v3Token: conn.v3?.token });
    await purgeProvider(deps.sources, uid, 'polar', guard.connVersion);
    await deps.store.finishDisconnect(uid, guard.connVersion);
    return 'done';
  } catch (err) {
    const attempts = (conn.revokeAttempts ?? 0) + 1;
    const code = err instanceof PolarError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
    if (attempts >= POLAR_SYNC.maxRevokeAttempts) {
      log.warn('polar problem', { uid, job: 'polarRevoke', check: 'revoke', code, count: attempts });
      await purgeProvider(deps.sources, uid, 'polar', guard.connVersion).catch(() => undefined);
      await deps.store.finishDisconnect(uid, guard.connVersion);
      return 'done';
    }
    log.info('polar revoke failed', { uid, job: 'polarRevoke', code, count: attempts });
    await deps.store.update(guard, { leaseUntil: 0, revokeAttempts: attempts }).catch(() => false);
    return 'retry';
  }
}
