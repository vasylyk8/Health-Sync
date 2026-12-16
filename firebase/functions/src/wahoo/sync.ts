/**
 * Syncs Wahoo completed workouts and power zones into the §2a provider store (ext.wahoo.workout, ext.wahoo.daily).
 * Runs under the decrypt-only service account (`krok-wahoo-sync`).
 *
 * Respects Wahoo's 10-unrevoked-tokens-per-user limit (Jan 1, 2026):
 *   - Only refreshes an access token when expired (or within 5 minutes of expiry) immediately before an API call.
 *   - Persists rotated tokens immediately so a single-use refresh token is never lost.
 *   - The immediately following API call revokes the prior access token on Wahoo's side.
 */
import { timingSafeEqual } from 'node:crypto';
import type { Crypter } from '../finalsurge/crypto.js';
import { putRecords, type SourceStoreDeps, type SourceWorkout } from '../sources/store.js';
import { WahooClient, WahooError, type WahooTokenGrant } from './client.js';
import { mapWahooPowerZones, mapWahooWorkout } from './map.js';
import type { WahooStore } from './store.js';
import { log } from '../log.js';

const LEASE_MS = 3 * 60_000;
const ROUTINE_INTERVAL_MS = 3 * 3_600_000;
const FULL_RECONCILE_MS = 7 * 86_400_000;
const INITIAL_WINDOW_MS = 730 * 86_400_000; // 2 years
const ROUTINE_WINDOW_MS = 90 * 86_400_000;  // 90 days
const REFRESH_SKEW_MS = 5 * 60_000;
const PER_PAGE = 50;
const MAX_FULL_PAGES = 20;
const MAX_ROUTINE_PAGES = 4;
const MAX_KNOWN_IDS = 5_000;
const MAX_REVOKE_ATTEMPTS = 5;

export interface SyncDeps {
  store: WahooStore;
  sources: SourceStoreDeps;
  crypter: Crypter;
  client: WahooClient;
  clientId: string;
  clientSecret: string;
  now?: () => number;
}

function backoffMs(failures: number, retryAfterSec?: number): number {
  if (retryAfterSec && retryAfterSec > 0) return retryAfterSec * 1000;
  return Math.min(24 * 3_600_000, 15 * 60_000 * Math.pow(2, Math.max(0, failures - 1)));
}

function parseGrant(raw: string): WahooTokenGrant | null {
  try {
    const o = JSON.parse(raw) as Partial<WahooTokenGrant>;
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

export async function syncWahooUser(deps: SyncDeps, uid: string): Promise<'ok' | 'skipped' | 'reconnect' | 'error'> {
  const now = (deps.now ?? Date.now)();
  const leased = await deps.store.lease(uid, now, LEASE_MS);
  if (!leased) return 'skipped';
  const { guard, conn } = leased;
  if (conn.sample || conn.status === 'reconnect' || conn.status === 'disconnecting' || conn.status === 'disconnected' || !conn.tokens) {
    await deps.store.update(guard, { leaseUntil: 0 });
    return 'skipped';
  }

  let grant: WahooTokenGrant | null;
  try {
    grant = parseGrant(await deps.crypter.decrypt(uid, conn.tokens));
  } catch {
    log.warn('wahoo problem', { uid, job: 'wahooSyncTask', check: 'crypto' });
    await deps.store.update(guard, {
      status: 'error', errorCode: 'crypto', lastAttemptAt: now, failures: conn.failures + 1,
      notBefore: now + backoffMs(conn.failures + 1), leaseUntil: 0,
    });
    return 'error';
  }
  if (!grant) {
    await deps.store.update(guard, { status: 'reconnect', errorCode: 'auth', lastAttemptAt: now, leaseUntil: 0 });
    return 'reconnect';
  }

  const fullReconcile = !conn.initialDone || !conn.lastFullReconcileAt || now - conn.lastFullReconcileAt >= FULL_RECONCILE_MS;
  const cutoffMs = now - (fullReconcile ? INITIAL_WINDOW_MS : ROUTINE_WINDOW_MS);
  const maxPages = fullReconcile ? MAX_FULL_PAGES : MAX_ROUTINE_PAGES;

  try {
    // Refresh only if expired (or within 5 min) right before calling Wahoo so the API call revokes the old token.
    if (grant.expiresAt <= now + REFRESH_SKEW_MS) {
      grant = await deps.client.refreshToken({
        clientId: deps.clientId,
        clientSecret: deps.clientSecret,
        refreshToken: grant.refreshToken,
      });
      const encrypted = await deps.crypter.encrypt(uid, JSON.stringify(grant));
      const saved = await deps.store.update(guard, { tokens: encrypted });
      if (!saved) return 'skipped';
    }

    const workouts: SourceWorkout[] = [];
    const seenIds = new Set<string>();
    let reachedCutoff = false;
    let reachedEnd = false;

    for (let page = 1; page <= maxPages; page++) {
      const res = await deps.client.listWorkouts(grant.accessToken, page, PER_PAGE);
      if (!res.workouts.length) {
        reachedEnd = true;
        break;
      }
      for (const w of res.workouts) {
        const startMs = typeof w.starts === 'string' ? Date.parse(w.starts) : Number.NaN;
        if (Number.isFinite(startMs) && startMs < cutoffMs) {
          reachedCutoff = true;
          continue;
        }
        const mapped = mapWahooWorkout(w);
        if (mapped && !seenIds.has(mapped.providerId)) {
          seenIds.add(mapped.providerId);
          workouts.push(mapped);
        }
      }
      if (reachedCutoff || page * res.per_page >= res.total || res.workouts.length < PER_PAGE) {
        reachedEnd = true;
        break;
      }
    }

    const powerZones = await deps.client.listPowerZones(grant.accessToken);
    const today = new Date(now).toISOString().slice(0, 10);
    const days = mapWahooPowerZones(powerZones, today);

    // Tombstone workouts that disappeared within the completely listed window (compare on startMs to match cutoffMs).
    const removedIds: string[] = [];
    const nextKnown: Record<string, number> = { ...conn.knownWorkoutIds };
    for (const w of workouts) nextKnown[w.providerId] = w.s;
    if (reachedEnd) {
      for (const [id, startMs] of Object.entries(conn.knownWorkoutIds)) {
        if (startMs >= cutoffMs && !seenIds.has(id)) {
          removedIds.push(id);
          delete nextKnown[id];
        }
      }
    }
    const cappedKnown = capKnownIds(nextKnown, MAX_KNOWN_IDS);

    const putRes = await putRecords(deps.sources, {
      uid,
      provider: 'wahoo',
      label: 'Wahoo',
      connVersion: guard.connVersion,
      generation: guard.generation,
      workouts,
      days: days.length ? days : undefined,
      removedIds: removedIds.length ? removedIds : undefined,
      window: reachedEnd ? { start: cutoffMs, end: now } : undefined,
    });
    if (putRes.workout === 'discarded' || putRes.daily === 'discarded') return 'skipped';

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
    });
    log.info('wahoo synced', { uid, workouts: workouts.length, removed: removedIds.length, days: days.length, fullReconcile });
    return 'ok';
  } catch (err) {
    if (err instanceof WahooError) {
      if (err.code === 'auth') {
        await deps.store.update(guard, {
          status: 'reconnect', errorCode: 'auth', lastAttemptAt: now, leaseUntil: 0,
        });
        log.info('wahoo reconnect needed', { uid, detail: err.detail });
        return 'reconnect';
      }
      if (err.code === 'changed') {
        log.warn('wahoo problem', { uid, job: 'wahooSyncTask', check: 'changed', note: err.detail });
      }
      const failures = conn.failures + 1;
      await deps.store.update(guard, {
        status: 'error', errorCode: err.code, lastAttemptAt: now, failures,
        notBefore: now + backoffMs(failures, err.retryAfterSec), leaseUntil: 0,
      });
      return 'error';
    }
    log.warn('wahoo problem', { uid, job: 'wahooSyncTask', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
    const failures = conn.failures + 1;
    await deps.store.update(guard, {
      status: 'error', errorCode: 'internal', lastAttemptAt: now, failures,
      notBefore: now + backoffMs(failures), leaseUntil: 0,
    });
    return 'error';
  }
}

export async function revokeWahooUser(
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
  const outcome = await revokeWahooToken(deps, uid, conn.tokens, async (encrypted) => {
    await deps.store.updateDisconnecting(uid, disconnectVersion, { tokens: encrypted });
  });
  const nextAttempts = (conn.revokeAttempts ?? 0) + 1;
  if (outcome === 'done' || nextAttempts >= MAX_REVOKE_ATTEMPTS) {
    if (outcome === 'retry') {
      log.warn('wahoo problem', { uid, job: 'wahooSyncTask', check: 'revoke_gave_up' });
    }
    await deps.store.finishDisconnect(uid, disconnectVersion);
    return 'done';
  }
  await deps.store.updateDisconnecting(uid, disconnectVersion, { revokeAttempts: nextAttempts });
  return 'retry';
}

export async function revokeWahooToken(
  deps: Pick<SyncDeps, 'crypter' | 'client' | 'clientId' | 'clientSecret' | 'now'>,
  uid: string,
  encryptedTokens: string,
  onTokensRotated?: (encrypted: string) => Promise<void>,
): Promise<'done' | 'retry'> {
  const now = (deps.now ?? Date.now)();
  let grant: WahooTokenGrant | null;
  try {
    grant = parseGrant(await deps.crypter.decrypt(uid, encryptedTokens));
  } catch {
    log.warn('wahoo problem', { uid, job: 'wahooRevoke', check: 'crypto' });
    return 'done';
  }
  if (!grant) return 'done';
  try {
    if (grant.expiresAt <= now + REFRESH_SKEW_MS && deps.clientId && deps.clientSecret) {
      grant = await deps.client.refreshToken({
        clientId: deps.clientId,
        clientSecret: deps.clientSecret,
        refreshToken: grant.refreshToken,
      });
      if (onTokensRotated) {
        const encrypted = await deps.crypter.encrypt(uid, JSON.stringify(grant));
        await onTokensRotated(encrypted);
      }
    }
    await deps.client.revokePermissions(grant.accessToken);
    return 'done';
  } catch (err) {
    if (err instanceof WahooError && err.code === 'auth') return 'done';
    log.warn('wahoo problem', { uid, job: 'wahooRevoke', check: err instanceof WahooError ? err.code : 'internal' });
    return 'retry';
  }
}

export interface WebhookDeps {
  store: WahooStore;
  expectedToken: string;
  enqueueSync: (uid: string) => Promise<void>;
}

/**
 * Verifies Wahoo webhook_token (timing-safe) and enqueues a sync for workout_summary events.
 * Returns HTTP status code (200 on valid token, 401 on invalid token, 503 if token not configured).
 */
export async function handleWahooWebhook(deps: WebhookDeps, body: unknown): Promise<number> {
  if (!deps.expectedToken) return 503;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 401;
  const payload = body as Record<string, unknown>;
  const token = typeof payload.webhook_token === 'string' ? payload.webhook_token : '';
  if (!safeEqual(token, deps.expectedToken)) return 401;

  if (payload.event_type !== 'workout_summary') return 200;
  const user = payload.user as { id?: unknown } | undefined;
  const providerUserId = typeof user?.id === 'number' && Number.isInteger(user.id) ? String(user.id) : '';
  if (!providerUserId) return 200;

  const uid = await deps.store.findUidByProviderUserId(providerUserId);
  if (!uid) return 200;

  await deps.enqueueSync(uid).catch((err: { code?: string }) =>
    log.warn('wahoo problem', { uid, job: 'wahooWebhook', check: 'enqueue_failed', code: err.code ?? 'internal' }),
  );
  return 200;
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function capKnownIds(map: Record<string, number>, max: number): Record<string, number> {
  const entries = Object.entries(map);
  if (entries.length <= max) return map;
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, max));
}
