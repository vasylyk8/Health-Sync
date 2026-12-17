/**
 * Syncs Suunto Cloud workouts, capped FIT laps/calories, and 24/7 sleep/recovery/daily data
 * into KROK's §2a provider store (ext.suunto.workout, ext.suunto.daily).
 * Runs under the decrypt-only service account (`krok-suunto-sync`).
 */
import type { Crypter } from '../finalsurge/crypto.js';
import { log } from '../log.js';
import { putRecords, type SourceStoreDeps, type SourceWorkout } from '../sources/store.js';
import {
  SuuntoClient,
  SuuntoError,
  SuuntoForbiddenEndpointError,
} from './client.js';
import { decodeSuuntoFit } from './fit.js';
import { mapSuuntoDays, mapSuuntoWorkout } from './map.js';
import type { SuuntoStore } from './store.js';
import type {
  SuuntoDailyActivitySample,
  SuuntoFitData,
  SuuntoRecoverySample,
  SuuntoSleepSample,
  SuuntoTokenGrant,
  SuuntoWorkoutSummary,
} from './types.js';

const LEASE_MS = 3 * 60_000;
const ROUTINE_INTERVAL_MS = 6 * 3_600_000;
const FULL_RECONCILE_MS = 7 * 86_400_000;
const ROUTINE_OVERLAP_MS = 24 * 3_600_000;
const INITIAL_247_WINDOW_MS = 90 * 86_400_000;
const ROUTINE_247_WINDOW_MS = 14 * 86_400_000;
const REFRESH_SKEW_MS = 10 * 60_000;
const PER_PAGE = 100;
const MAX_PAGES = 50;
const MAX_FIT_PER_SYNC = 15;
const FIT_ELIGIBLE_AGE_MS = 90 * 86_400_000;
const SLEEP_RECOVERY_CHUNK_MS = 28 * 86_400_000;
const ACTIVITY_CHUNK_DAYS = 14;
const MAX_KNOWN_IDS = 5_000;
const MAX_REVOKE_ATTEMPTS = 5;

export interface SyncDeps {
  store: SuuntoStore;
  sources: SourceStoreDeps;
  crypter: Crypter;
  client: SuuntoClient;
  clientId: string;
  clientSecret: string;
  subscriptionKey: string;
  now?: () => number;
}

function backoffMs(failures: number, retryAfterSec?: number): number {
  if (retryAfterSec && retryAfterSec > 0) return retryAfterSec * 1000;
  return Math.min(24 * 3_600_000, 15 * 60_000 * Math.pow(2, Math.max(0, failures - 1)));
}

function parseGrant(raw: string): SuuntoTokenGrant | null {
  try {
    const o = JSON.parse(raw) as Partial<SuuntoTokenGrant>;
    if (typeof o.accessToken === 'string' && o.accessToken && typeof o.refreshToken === 'string' && o.refreshToken) {
      return {
        accessToken: o.accessToken,
        refreshToken: o.refreshToken,
        expiresAt: typeof o.expiresAt === 'number' && Number.isFinite(o.expiresAt) ? o.expiresAt : 0,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function syncSuuntoUser(deps: SyncDeps, uid: string): Promise<'ok' | 'skipped' | 'reconnect' | 'error'> {
  const now = (deps.now ?? Date.now)();
  const leased = await deps.store.lease(uid, now, LEASE_MS);
  if (!leased) return 'skipped';
  const { guard, conn } = leased;
  if (
    conn.sample ||
    conn.status === 'reconnect' ||
    conn.status === 'disconnecting' ||
    conn.status === 'disconnected' ||
    !conn.tokens
  ) {
    await deps.store.update(guard, { leaseUntil: 0 });
    return 'skipped';
  }

  let grant: SuuntoTokenGrant | null;
  try {
    grant = parseGrant(await deps.crypter.decrypt(uid, conn.tokens));
  } catch {
    log.warn('suunto problem', { uid, job: 'suuntoSyncTask', check: 'crypto' });
    await deps.store.update(guard, {
      status: 'error',
      errorCode: 'crypto',
      lastAttemptAt: now,
      failures: conn.failures + 1,
      notBefore: now + backoffMs(conn.failures + 1),
      leaseUntil: 0,
    });
    return 'error';
  }
  if (!grant) {
    await deps.store.update(guard, { status: 'reconnect', errorCode: 'auth', lastAttemptAt: now, leaseUntil: 0 });
    return 'reconnect';
  }

  const fullReconcile = !conn.initialDone || !conn.lastFullReconcileAt || now - conn.lastFullReconcileAt >= FULL_RECONCILE_MS;
  const workoutSinceMs = fullReconcile ? 0 : Math.max(0, (conn.lastSyncAt ?? now) - ROUTINE_OVERLAP_MS);

  try {
    if (grant.expiresAt <= now + REFRESH_SKEW_MS) {
      grant = await deps.client.refreshToken({
        clientId: deps.clientId,
        clientSecret: deps.clientSecret,
        refreshToken: grant.refreshToken,
      });
      const encrypted = await deps.crypter.encrypt(uid, JSON.stringify({
        accessToken: grant.accessToken,
        refreshToken: grant.refreshToken,
        expiresAt: grant.expiresAt,
      }));
      const saved = await deps.store.update(guard, { tokens: encrypted });
      if (!saved) return 'skipped';
    }

    // 1. Pull workout summaries (by modification time; full reconcile pulls since=0 to detect deletions safely).
    const rawByKey = new Map<string, SuuntoWorkoutSummary>();
    let reachedEnd = false;
    for (let page = 0; page < MAX_PAGES; page++) {
      const items = await deps.client.listWorkouts(grant.accessToken, deps.subscriptionKey, {
        sinceMs: workoutSinceMs,
        untilMs: now + 60_000,
        limit: PER_PAGE,
        offset: page * PER_PAGE,
      });
      for (const item of items) {
        if (typeof item.workoutKey === 'string' && item.workoutKey.trim()) {
          rawByKey.set(item.workoutKey.trim(), item);
        }
      }
      if (items.length < PER_PAGE) {
        reachedEnd = true;
        break;
      }
    }

    // 2. Best-effort FIT enrichment for up to MAX_FIT_PER_SYNC un-fetched recent workouts (preserves Dev tier quota).
    const fitThresholdMs = now - FIT_ELIGIBLE_AGE_MS;
    const nextFitIds: Record<string, 0 | 1> = { ...(conn.fitWorkoutIds ?? {}) };
    const fitCandidates = [...rawByKey.entries()]
      .filter(([key, w]) => nextFitIds[key] === undefined && typeof w.startTime === 'number' && w.startTime >= fitThresholdMs)
      .sort((a, b) => (b[1].startTime ?? 0) - (a[1].startTime ?? 0))
      .slice(0, MAX_FIT_PER_SYNC);

    const fitByKey = new Map<string, SuuntoFitData>();
    for (const [key] of fitCandidates) {
      try {
        const bytes = await deps.client.fetchWorkoutFit(grant.accessToken, deps.subscriptionKey, key);
        if (bytes) {
          const decoded = decodeSuuntoFit(bytes);
          if (decoded) {
            fitByKey.set(key, decoded);
            nextFitIds[key] = 1;
          } else {
            nextFitIds[key] = 0;
          }
        } else {
          nextFitIds[key] = 0;
        }
      } catch (err) {
        if (err instanceof SuuntoForbiddenEndpointError) break;
        throw err;
      }
    }

    const workouts: SourceWorkout[] = [];
    const seenIds = new Set<string>();
    const nextKnown: Record<string, number> = { ...conn.knownWorkoutIds };
    for (const [key, raw] of rawByKey) {
      const fit = fitByKey.get(key) ?? null;
      const mapped = mapSuuntoWorkout(raw, fit, now);
      if (!mapped || seenIds.has(mapped.providerId)) continue;
      seenIds.add(mapped.providerId);
      nextKnown[mapped.providerId] = mapped.s;
      // Preserve previously FIT-enriched Parquet rows instead of overwriting with JSON-only summaries.
      if (conn.fitWorkoutIds?.[key] === 1 && !fit) continue;
      workouts.push(mapped);
    }

    // 3. Best-effort 24/7 sleep, recovery & daily activity snapped to UTC midnight to prevent partial boundary overwrites.
    const win247Ms = fullReconcile ? INITIAL_247_WINDOW_MS : ROUTINE_247_WINDOW_MS;
    const start247Day = new Date(now - win247Ms).toISOString().slice(0, 10);
    const start247Ms = Date.parse(`${start247Day}T00:00:00Z`);
    const sleepRecoveryFromMs = Math.max(0, start247Ms - 86_400_000);
    const sleepSamples = await fetchChunked(sleepRecoveryFromMs, now, SLEEP_RECOVERY_CHUNK_MS, async (from, to) => {
      try {
        return await deps.client.fetchSleep(grant!.accessToken, deps.subscriptionKey, from, to);
      } catch (err) {
        if (err instanceof SuuntoForbiddenEndpointError) return [] as SuuntoSleepSample[];
        throw err;
      }
    });
    const recoverySamples = await fetchChunked(sleepRecoveryFromMs, now, SLEEP_RECOVERY_CHUNK_MS, async (from, to) => {
      try {
        return await deps.client.fetchRecovery(grant!.accessToken, deps.subscriptionKey, from, to);
      } catch (err) {
        if (err instanceof SuuntoForbiddenEndpointError) return [] as SuuntoRecoverySample[];
        throw err;
      }
    });
    const activitySamples = await fetchDailyActivityChunked(
      deps.client,
      grant.accessToken,
      deps.subscriptionKey,
      start247Ms,
      now,
      ACTIVITY_CHUNK_DAYS,
    );

    const days = mapSuuntoDays({
      sleep: sleepSamples,
      recovery: recoverySamples,
      activity: activitySamples,
      nowMs: now,
    }).filter((d) => d.day >= start247Day);

    // Tombstone workouts removed on Suunto ONLY when full history (since=0) completed without truncation.
    const removedIds: string[] = [];
    if (fullReconcile && reachedEnd) {
      for (const id of Object.keys(conn.knownWorkoutIds)) {
        if (!seenIds.has(id)) {
          removedIds.push(id);
          delete nextKnown[id];
          delete nextFitIds[id];
        }
      }
    }
    const cappedKnown = capKnownIds(nextKnown, MAX_KNOWN_IDS);
    const cappedFitIds = Object.fromEntries(
      Object.entries(nextFitIds).filter(([k]) => Object.hasOwn(cappedKnown, k)),
    ) as Record<string, 0 | 1>;

    const putWorkout = await putRecords(deps.sources, {
      uid,
      provider: 'suunto',
      label: 'Suunto',
      connVersion: guard.connVersion,
      generation: guard.generation,
      workouts,
      removedIds: removedIds.length ? removedIds : undefined,
      window: reachedEnd ? { start: workoutSinceMs, end: now } : undefined,
    });
    if (putWorkout.workout === 'discarded') return 'skipped';

    if (days.length > 0 || conn.days > 0) {
      const putDaily = await putRecords(deps.sources, {
        uid,
        provider: 'suunto',
        label: 'Suunto',
        connVersion: guard.connVersion,
        generation: guard.generation,
        days,
        window: { start: start247Ms, end: now },
      });
      if (putDaily.daily === 'discarded') return 'skipped';
    }

    const workoutCount = Object.keys(cappedKnown).length;
    const dayCount = days.length ? Math.max(conn.days, days.length) : conn.days;
    await deps.store.update(guard, {
      status: 'ok',
      errorCode: null,
      lastSyncAt: now,
      lastAttemptAt: now,
      lastFullReconcileAt: fullReconcile ? now : conn.lastFullReconcileAt,
      initialDone: true,
      failures: 0,
      notBefore: now + ROUTINE_INTERVAL_MS,
      leaseUntil: 0,
      workouts: workoutCount,
      days: dayCount,
      knownWorkoutIds: cappedKnown,
      fitWorkoutIds: cappedFitIds,
    });
    log.info('suunto synced', { uid, workouts: workouts.length, fits: fitByKey.size, removed: removedIds.length, days: days.length, fullReconcile });
    return 'ok';
  } catch (err) {
    if (err instanceof SuuntoError) {
      if (err.code === 'auth') {
        await deps.store.update(guard, {
          status: 'reconnect', errorCode: 'auth', lastAttemptAt: now, leaseUntil: 0,
        });
        log.info('suunto reconnect needed', { uid, detail: err.detail });
        return 'reconnect';
      }
      if (err.code === 'changed' || err.code === 'unavailable') {
        log.warn('suunto problem', { uid, job: 'suuntoSyncTask', check: err.code, note: err.detail });
      }
      const failures = conn.failures + 1;
      await deps.store.update(guard, {
        status: 'error',
        errorCode: err.code,
        lastAttemptAt: now,
        failures,
        notBefore: now + backoffMs(failures, err.retryAfterSec),
        leaseUntil: 0,
      });
      return 'error';
    }
    log.warn('suunto problem', { uid, job: 'suuntoSyncTask', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
    const failures = conn.failures + 1;
    await deps.store.update(guard, {
      status: 'error',
      errorCode: 'internal',
      lastAttemptAt: now,
      failures,
      notBefore: now + backoffMs(failures),
      leaseUntil: 0,
    });
    return 'error';
  }
}

export async function revokeSuuntoUser(
  deps: Pick<SyncDeps, 'store' | 'crypter' | 'client' | 'clientId' | 'clientSecret' | 'now'>,
  uid: string,
  disconnectVersion: number,
): Promise<'done' | 'retry'> {
  const conn = await deps.store.getConnection(uid);
  if (!conn || conn.status !== 'disconnecting' || conn.connVersion !== disconnectVersion) return 'done';
  if (!conn.tokens) {
    await deps.store.finishDisconnect(uid, disconnectVersion);
    return 'done';
  }
  const outcome = await revokeSuuntoToken(deps, uid, conn.tokens, async (encrypted) => {
    await deps.store.updateDisconnecting(uid, disconnectVersion, { tokens: encrypted });
  });
  const nextAttempts = (conn.revokeAttempts ?? 0) + 1;
  if (outcome === 'done' || nextAttempts >= MAX_REVOKE_ATTEMPTS) {
    if (outcome === 'retry') {
      log.warn('suunto problem', { uid, job: 'suuntoSyncTask', check: 'revoke_gave_up' });
    }
    await deps.store.finishDisconnect(uid, disconnectVersion);
    return 'done';
  }
  await deps.store.updateDisconnecting(uid, disconnectVersion, { revokeAttempts: nextAttempts });
  return 'retry';
}

export async function revokeSuuntoToken(
  deps: Pick<SyncDeps, 'crypter' | 'client' | 'clientId' | 'clientSecret' | 'now'>,
  uid: string,
  encryptedTokens: string,
  onTokensRotated?: (encrypted: string) => Promise<void>,
): Promise<'done' | 'retry'> {
  const now = (deps.now ?? Date.now)();
  let grant: SuuntoTokenGrant | null;
  try {
    grant = parseGrant(await deps.crypter.decrypt(uid, encryptedTokens));
  } catch {
    log.warn('suunto problem', { uid, job: 'suuntoRevoke', check: 'crypto' });
    return 'done';
  }
  if (!grant || !deps.clientId) return 'done';
  try {
    if (grant.expiresAt <= now + REFRESH_SKEW_MS && deps.clientSecret) {
      grant = await deps.client.refreshToken({
        clientId: deps.clientId,
        clientSecret: deps.clientSecret,
        refreshToken: grant.refreshToken,
      });
      if (onTokensRotated) {
        const encrypted = await deps.crypter.encrypt(uid, JSON.stringify({
          accessToken: grant.accessToken,
          refreshToken: grant.refreshToken,
          expiresAt: grant.expiresAt,
        }));
        await onTokensRotated(encrypted);
      }
    }
    await deps.client.deauthorize(deps.clientId, grant.accessToken);
    return 'done';
  } catch (err) {
    if (err instanceof SuuntoError && err.code === 'auth') return 'done';
    log.warn('suunto problem', { uid, job: 'suuntoRevoke', check: err instanceof SuuntoError ? err.code : 'internal' });
    return 'retry';
  }
}

async function fetchChunked<T>(
  startMs: number,
  endMs: number,
  chunkMs: number,
  fn: (from: number, to: number) => Promise<T[]>,
): Promise<T[]> {
  const out: T[] = [];
  for (let cur = startMs; cur < endMs; cur += chunkMs) {
    const to = Math.min(endMs, cur + chunkMs);
    out.push(...(await fn(cur, to)));
  }
  return out;
}

async function fetchDailyActivityChunked(
  client: SuuntoClient,
  accessToken: string,
  subscriptionKey: string,
  startMs: number,
  endMs: number,
  chunkDays: number,
): Promise<SuuntoDailyActivitySample[]> {
  const out: SuuntoDailyActivitySample[] = [];
  const stepMs = chunkDays * 86_400_000;
  for (let cur = startMs; cur <= endMs; cur += stepMs) {
    const to = Math.min(endMs, cur + stepMs - 86_400_000);
    const startYmd = new Date(cur).toISOString().slice(0, 10);
    const endYmd = new Date(Math.max(cur, to)).toISOString().slice(0, 10);
    try {
      out.push(...(await client.fetchDailyActivity(accessToken, subscriptionKey, startYmd, endYmd)));
    } catch (err) {
      if (err instanceof SuuntoForbiddenEndpointError) return [];
      throw err;
    }
  }
  return out;
}

function capKnownIds(map: Record<string, number>, max: number): Record<string, number> {
  const entries = Object.entries(map);
  if (entries.length <= max) return map;
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, max));
}
