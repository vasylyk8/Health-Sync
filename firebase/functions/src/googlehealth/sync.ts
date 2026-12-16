/**
 * Keeps a user's Google Health (Fitbit, Pixel Watch) exercise, sleep and daily values up to date
 * (docs/integrations/plans/google-health.md). Runs only in `googleHealthSyncTask` (GOOGLE_HEALTH_SA), the only identity
 * that may decrypt the tokens.
 *
 * - First sync and a weekly full listing: the last 2 years of exercise, sleep, resting heart rate, HRV, SpO2, weight
 *   and daily steps. Workouts gone from a complete listing are removed.
 * - Routine sync (every 3 hours, polling: Google's notifications are best-effort): the last 14 days of daily values
 *   and the last 30 days of exercise.
 * - Every local date in the listed window is rewritten as one complete row (or removed when Google has nothing for it
 *   any more), so edits and deletions at Google reach KROK. A truncated listing writes nothing.
 * - Only the data types whose scope the user granted are read.
 * - Writes through sources/store.ts (`ext.googlehealth.workout|daily`, label "Google Health"), fenced by
 *   connVersion + account generation.
 */
import type { Crypter } from '../finalsurge/crypto.js';
import { log } from '../log.js';
import { putRecords, type SourceStoreDeps, type SourceWorkout } from '../sources/store.js';
import { GoogleHealthClient, GoogleHealthError, type GhDataPoint, type GhStepsDay } from './client.js';
import { SCOPES, type GoogleHealthConfig } from './connect.js';
import { buildDays, mapExercise } from './map.js';
import { MAX_KNOWN_IDS, type GoogleHealthConnection, type GoogleHealthStore, type GoogleHealthSyncError, type GoogleHealthSyncGuard } from './store.js';

export const GH_SYNC = {
  historyDays: 730,
  routineDailyDays: 14,
  routineWorkoutDays: 30,
  fullEveryMs: 7 * 86_400_000,
  routineEveryMs: 3 * 3_600_000 - 10 * 60_000,
  maxPages: 60,
  windowDays: 90,
  leaseMs: 9 * 60_000,
  refreshBufferMs: 5 * 60_000,
} as const;

const DAY = 86_400_000;
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

interface StoredTokens { accessToken: string; refreshToken: string | null; expiresAt: number }

export interface GhSyncDeps {
  store: GoogleHealthStore;
  sources: SourceStoreDeps;
  crypter: Crypter;
  client: GoogleHealthClient;
  config: GoogleHealthConfig;
  now?: () => number;
}

export type GhOutcome = 'ok' | 'skipped' | 'discarded' | 'needs_reconnect' | 'error';

function parseTokens(raw: string): StoredTokens {
  const j = JSON.parse(raw) as Partial<StoredTokens>;
  if (typeof j.accessToken !== 'string' || !j.accessToken) throw Object.assign(new Error('bad tokens'), { name: 'CryptoError' });
  return {
    accessToken: j.accessToken,
    refreshToken: typeof j.refreshToken === 'string' && j.refreshToken ? j.refreshToken : null,
    expiresAt: typeof j.expiresAt === 'number' && Number.isFinite(j.expiresAt) ? j.expiresAt : 0,
  };
}

function backoffMs(failures: number, retryAfterSec?: number): number {
  if (retryAfterSec !== undefined) return Math.max(3_600_000, retryAfterSec * 1000);
  return Math.min(360, 5 * 2 ** Math.max(0, failures - 1)) * 60_000;
}

function capKnown(map: Record<string, number>): Record<string, number> {
  const e = Object.entries(map);
  if (e.length <= MAX_KNOWN_IDS) return map;
  e.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(e.slice(0, MAX_KNOWN_IDS));
}

async function accessToken(deps: GhSyncDeps, guard: GoogleHealthSyncGuard, conn: GoogleHealthConnection, now: number): Promise<string | null> {
  const t = parseTokens(await deps.crypter.decrypt(guard.uid, conn.tokens!));
  if (t.expiresAt > now + GH_SYNC.refreshBufferMs) return t.accessToken;
  // A missing client secret (Secret Manager hiccup, not set up) is KROK's problem: retry later, never "reconnect".
  if (!deps.config.clientId || !deps.config.clientSecret) throw new GoogleHealthError('server', 'Google Health client is not configured.', 'client_secret');
  if (!t.refreshToken) throw new GoogleHealthError('auth', 'No refresh token.', 'no_refresh_token');
  const g = await deps.client.refreshToken({ clientId: deps.config.clientId, clientSecret: deps.config.clientSecret, refreshToken: t.refreshToken });
  const next: StoredTokens = { accessToken: g.accessToken, refreshToken: g.refreshToken ?? t.refreshToken, expiresAt: now + g.expiresIn * 1000 };
  const ok = await deps.store.update(guard, { tokens: await deps.crypter.encrypt(guard.uid, JSON.stringify(next)) });
  return ok ? next.accessToken : null;
}

/** Every page of one data type for a filter; throws when the listing does not finish within maxPages. */
async function listAll(client: GoogleHealthClient, token: string, type: string, filter: string, pageSize: number): Promise<GhDataPoint[]> {
  const out: GhDataPoint[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < GH_SYNC.maxPages; page++) {
    const res = await client.listPoints(token, type, filter, pageSize, pageToken);
    out.push(...res.points);
    if (!res.nextPageToken || res.nextPageToken === pageToken) return out;
    pageToken = res.nextPageToken;
  }
  throw new GoogleHealthError('changed', 'Google Health listing did not finish.', `${type}: truncated`);
}

/**
 * One data type over [fromYmd, toYmd), listed in windows of `GH_SYNC.windowDays` so a busy two-year history (Fitbit
 * records many short walks) never runs into the page limit. `field` is the filter path, e.g. `exercise.interval.civil_start_time`.
 */
async function listRange(client: GoogleHealthClient, token: string, type: string, field: string, fromYmd: string, toYmd: string, pageSize: number): Promise<GhDataPoint[]> {
  const out: GhDataPoint[] = [];
  const end = Date.parse(`${toYmd}T00:00:00Z`);
  for (let s = Date.parse(`${fromYmd}T00:00:00Z`); s < end; s += GH_SYNC.windowDays * DAY) {
    const a = ymd(s);
    const b = ymd(Math.min(s + GH_SYNC.windowDays * DAY, end));
    out.push(...await listAll(client, token, type, `${field} >= "${a}" AND ${field} < "${b}"`, pageSize));
  }
  return out;
}

/** Daily steps in 90-day chunks over [startYmd, endYmd). */
async function stepsRange(client: GoogleHealthClient, token: string, startMs: number, endMs: number): Promise<GhStepsDay[]> {
  const out: GhStepsDay[] = [];
  for (let s = startMs; s < endMs; s += 90 * DAY) {
    out.push(...await client.stepsByDay(token, ymd(s), ymd(Math.min(s + 90 * DAY, endMs))));
  }
  return out;
}

export async function syncGoogleHealthUser(deps: GhSyncDeps, uid: string): Promise<GhOutcome> {
  const now = (deps.now ?? Date.now)();
  const leased = await deps.store.lease(uid, now, GH_SYNC.leaseMs);
  if (!leased) return 'skipped';
  const { guard, conn } = leased;
  const callsBefore = deps.client.calls;
  try {
    const token = await accessToken(deps, guard, conn, now);
    if (!token) return 'discarded';
    const has = (s: string) => conn.scope.includes(s);
    const full = !conn.initialDone || !conn.lastFullReconcileAt || now - conn.lastFullReconcileAt >= GH_SYNC.fullEveryMs;
    const dailyStart = now - (full ? GH_SYNC.historyDays : GH_SYNC.routineDailyDays) * DAY;
    const workoutStart = now - (full ? GH_SYNC.historyDays : GH_SYNC.routineWorkoutDays) * DAY;
    const dFrom = ymd(dailyStart);
    const wFrom = ymd(workoutStart);
    const to = ymd(now + 2 * DAY); // ahead of UTC timezones

    // Exercise (activity scope).
    let exercises: GhDataPoint[] | null = null;
    if (has(SCOPES.activity)) {
      exercises = await listRange(deps.client, token, 'exercise', 'exercise.interval.civil_start_time', wFrom, to, 25);
    }

    // Daily values: every listing must finish, so each written day is complete.
    const steps = has(SCOPES.activity) ? await stepsRange(deps.client, token, Date.parse(`${dFrom}T00:00:00Z`), Date.parse(`${to}T00:00:00Z`)) : [];
    const sleep = has(SCOPES.sleep)
      ? await listRange(deps.client, token, 'sleep', 'sleep.interval.civil_end_time', dFrom, to, 25)
      : [];
    const daily = (type: string, field: string) => listRange(deps.client, token, type, `${field}.date`, dFrom, to, 100);
    const metrics = has(SCOPES.metrics);
    const restingHr = metrics ? await daily('daily-resting-heart-rate', 'daily_resting_heart_rate') : [];
    const hrv = metrics ? await daily('daily-heart-rate-variability', 'daily_heart_rate_variability') : [];
    const spo2 = metrics ? await daily('daily-oxygen-saturation', 'daily_oxygen_saturation') : [];
    const weight = metrics
      ? await listRange(deps.client, token, 'weight', 'weight.sample_time.civil_time', dFrom, to, 100)
      : [];

    const days = buildDays({ sleep, restingHr, hrv, spo2, weight, steps }).filter((d) => d.day >= dFrom && d.day < to);
    const present = new Set(days.map((d) => d.day));
    // Dates Google no longer has anything for (a deleted night or weigh-in) are removed, but only for dates KROK
    // stored before: tombstones for every empty date of two years would only add files.
    const removedDays = (conn.knownDays ?? []).filter((d) => d >= dFrom && d < to && !present.has(d));

    const workouts: SourceWorkout[] = [];
    const known: Record<string, number> = { ...conn.knownIds };
    const removedIds: string[] = [];
    if (exercises) {
      let unreadable = 0;
      const seen = new Set<string>();
      for (const p of exercises) {
        const w = mapExercise(p);
        if (!w) { unreadable++; continue; }
        if (seen.has(w.providerId)) continue;
        seen.add(w.providerId);
        workouts.push(w);
        known[w.providerId] = w.s;
      }
      if (unreadable) log.warn('googlehealth items skipped', { uid, job: 'googleHealthSync', count: unreadable });
      if (!unreadable) {
        // Only inside the listed window (+1 day for timezones), never older workouts.
        for (const [id, s] of Object.entries(conn.knownIds ?? {})) {
          if (s >= workoutStart + DAY && !seen.has(id)) { removedIds.push(id); delete known[id]; }
        }
      }
    }

    const base = { uid, provider: 'googlehealth', label: 'Google Health', connVersion: guard.connVersion, generation: guard.generation };
    const resDays = await putRecords(deps.sources, { ...base, days, removedDays: removedDays.length ? removedDays : undefined, window: { start: dailyStart, end: now } });
    if (resDays.daily === 'discarded') return 'discarded';
    if (exercises) {
      const resW = await putRecords(deps.sources, { ...base, workouts, removedIds: removedIds.length ? removedIds : undefined, window: { start: workoutStart, end: now } });
      if (resW.workout === 'discarded') return 'discarded';
    }

    const knownDays = full
      ? [...present].sort()
      : [...new Set([...(conn.knownDays ?? []).filter((d) => !removedDays.includes(d)), ...present])].sort();
    const nextKnown = capKnown(known);
    const ok = await deps.store.update(guard, {
      status: 'ok',
      errorCode: null,
      initialDone: true,
      lastSyncAt: now,
      ...(full ? { lastFullReconcileAt: now } : {}),
      failures: 0,
      notBefore: now + GH_SYNC.routineEveryMs,
      leaseUntil: 0,
      workouts: Object.keys(nextKnown).length,
      days: knownDays.length,
      knownIds: nextKnown,
      knownDays: knownDays.slice(-800),
    });
    if (!ok) return 'discarded';
    log.info('googlehealth sync', { uid, result: 'ok', op: full ? 'full' : 'routine', days: days.length, workouts: workouts.length, removed: removedIds.length + removedDays.length, records: deps.client.calls - callsBefore });
    return 'ok';
  } catch (err) {
    const code: GoogleHealthSyncError = err instanceof GoogleHealthError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
    if (code === 'auth' || code === 'not_linked') {
      log.info('googlehealth needs reconnect', { uid, code });
      // Parked until the user connects again (connect() resets notBefore), so it never crowds the schedule.
      await deps.store.update(guard, { status: 'needs_reconnect', errorCode: code, leaseUntil: 0, lastAttemptAt: now, notBefore: Number.MAX_SAFE_INTEGER }).catch(() => false);
      return 'needs_reconnect';
    }
    const failures = conn.failures + 1;
    const note = err instanceof GoogleHealthError ? err.detail : undefined;
    if (code === 'changed' || code === 'crypto' || code === 'internal' || failures >= 3) {
      log.warn('googlehealth problem', { uid, job: 'googleHealthSync', check: code, count: failures, note });
    } else {
      log.info('googlehealth sync failed', { uid, job: 'googleHealthSync', code, count: failures });
    }
    await deps.store.update(guard, {
      status: 'error',
      errorCode: code,
      failures,
      notBefore: now + backoffMs(failures, err instanceof GoogleHealthError ? err.retryAfterSec : undefined),
      leaseUntil: 0,
      lastAttemptAt: now,
    }).catch(() => false);
    return 'error';
  }
}

/** Revokes KROK's access at Google after a disconnect or account deletion ('retry' lets the task queue try again). */
export async function revokeGoogleHealthToken(
  deps: Pick<GhSyncDeps, 'crypter' | 'client'>,
  uid: string,
  encryptedTokens: string,
  last: boolean,
): Promise<'done' | 'retry'> {
  try {
    const t = parseTokens(await deps.crypter.decrypt(uid, encryptedTokens));
    await deps.client.revoke(t.refreshToken ?? t.accessToken);
    return 'done';
  } catch (err) {
    const code = err instanceof GoogleHealthError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
    if (last || code === 'crypto') {
      log.warn('googlehealth problem', { uid, job: 'googleHealthRevoke', check: 'revoke', code });
      return 'done';
    }
    log.info('googlehealth revoke failed', { uid, job: 'googleHealthRevoke', code });
    return 'retry';
  }
}
