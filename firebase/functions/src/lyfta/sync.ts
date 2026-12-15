/**
 * Sync worker for Lyfta workouts (runs as the dedicated LYFTA_SA, the only identity allowed to decrypt Lyfta tokens).
 *
 * - Initial sync: paginates GET /api/v1/workouts (limit=100, up to 50 pages = 5,000 workouts).
 * - Routine sync (every 3h): fetches the last 14 days of workouts for new sessions and edits; every 24h reconciles
 *   deletions via GET /api/v1/workouts/summary (limit=1000, soft-deleted rows omitted).
 * - Writes through sources/store.ts (`ext.lyfta.workout`, label `"Lyfta"`), fenced by `generation` + `connVersion`.
 */
import type { Crypter } from '../finalsurge/crypto.js';
import { log } from '../log.js';
import { putRecords, type SourceStoreDeps, type SourceWorkout } from '../sources/store.js';
import { LyftaClient, LyftaError } from './client.js';
import type { LyftaConfig } from './connect.js';
import { mapLyftaWorkout } from './map.js';
import { MAX_KNOWN_IDS, type LyftaConnection, type LyftaStore, type LyftaSyncError } from './store.js';

const LEASE_MS = 300_000;
const REFRESH_BUFFER_MS = 5 * 60_000;
const ROUTINE_INTERVAL_MS = 3 * 3_600_000 - 10 * 60_000;
const RECENT_DAYS = 14;
const RECONCILE_INTERVAL_MS = 24 * 3_600_000;
const MAX_INITIAL_PAGES = 50;
const MAX_RECENT_PAGES = 10;
const MAX_SUMMARY_PAGES = 5;
const DAY_MS = 86_400_000;

interface StoredTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
}

export interface SyncDeps {
  store: LyftaStore;
  sources: SourceStoreDeps;
  crypter: Crypter;
  client: LyftaClient;
  config: LyftaConfig;
  now?: () => number;
}

function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function backoffMs(failures: number, retryAfterSec?: number): number {
  if (retryAfterSec !== undefined) return Math.max(60_000, retryAfterSec * 1000);
  const mins = Math.min(360, 5 * Math.pow(2, Math.max(0, failures - 1)));
  return mins * 60_000;
}

function capKnownIds(map: Record<string, number>): Record<string, number> {
  const entries = Object.entries(map);
  if (entries.length <= MAX_KNOWN_IDS) return map;
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, MAX_KNOWN_IDS));
}

function parseTokens(raw: string): StoredTokens {
  const parsed = JSON.parse(raw) as Partial<StoredTokens>;
  if (typeof parsed.accessToken !== 'string' || !parsed.accessToken) throw new Error('corrupt_tokens');
  return {
    accessToken: parsed.accessToken,
    refreshToken: typeof parsed.refreshToken === 'string' && parsed.refreshToken ? parsed.refreshToken : null,
    expiresAt: typeof parsed.expiresAt === 'number' && Number.isFinite(parsed.expiresAt) ? parsed.expiresAt : 0,
  };
}

async function ensureAccessToken(deps: SyncDeps, guard: { uid: string; generation: number; connVersion: number }, conn: LyftaConnection, now: number): Promise<string | null> {
  let tokens: StoredTokens;
  try {
    tokens = parseTokens(await deps.crypter.decrypt(guard.uid, conn.tokens!));
  } catch {
    log.warn('lyfta problem', { uid: guard.uid, job: 'lyftaSync', check: 'crypto' });
    await deps.store.update(guard, { status: 'error', errorCode: 'crypto', failures: conn.failures + 1, notBefore: now + backoffMs(conn.failures + 1), leaseUntil: 0 });
    return null;
  }
  if (tokens.expiresAt > now + REFRESH_BUFFER_MS || !tokens.refreshToken) {
    return tokens.accessToken;
  }
  const grant = await deps.client.refreshToken({
    clientId: deps.config.clientId,
    clientSecret: deps.config.clientSecret,
    refreshToken: tokens.refreshToken,
  });
  const next: StoredTokens = {
    accessToken: grant.accessToken,
    refreshToken: grant.refreshToken ?? tokens.refreshToken,
    expiresAt: now + grant.expiresIn * 1000,
  };
  const encrypted = await deps.crypter.encrypt(guard.uid, JSON.stringify(next));
  const ok = await deps.store.update(guard, { tokens: encrypted });
  return ok ? next.accessToken : null;
}

export async function syncLyftaUser(deps: SyncDeps, uid: string): Promise<'ok' | 'skipped' | 'discarded' | 'needs_reconnect' | 'error'> {
  const now = (deps.now ?? Date.now)();
  const leased = await deps.store.lease(uid, now, LEASE_MS);
  if (!leased) return 'skipped';
  const { guard, conn } = leased;

  try {
    const accessToken = await ensureAccessToken(deps, guard, conn, now);
    if (!accessToken) return 'error';

    const mapped: SourceWorkout[] = [];
    const seenIds = new Set<string>();
    let removedIds: string[] = [];
    const knownIds: Record<string, number> = { ...conn.knownIds };
    let lastFullReconcileAt = conn.lastFullReconcileAt;
    let windowStart = now - RECENT_DAYS * DAY_MS;

    if (!conn.initialDone) {
      // Full initial history import.
      for (let page = 1; page <= MAX_INITIAL_PAGES; page++) {
        const res = await deps.client.listWorkouts(accessToken, { page, limit: 100 });
        for (const raw of res.workouts) {
          const w = mapLyftaWorkout(raw);
          if (!w || seenIds.has(w.providerId)) continue;
          seenIds.add(w.providerId);
          mapped.push(w);
          knownIds[w.providerId] = w.s;
        }
        if (res.workouts.length === 0 || (res.totalPages > 0 && page >= res.totalPages)) break;
      }
      windowStart = mapped.length ? Math.min(...mapped.map((w) => w.s)) : now - 365 * DAY_MS;
      lastFullReconcileAt = now;
    } else {
      // Routine recent sync (last 14 UTC days).
      const from = utcDate(now - RECENT_DAYS * DAY_MS);
      const to = utcDate(now + DAY_MS);
      for (let page = 1; page <= MAX_RECENT_PAGES; page++) {
        const res = await deps.client.listWorkouts(accessToken, { page, limit: 100, from, to });
        for (const raw of res.workouts) {
          const w = mapLyftaWorkout(raw);
          if (!w || seenIds.has(w.providerId)) continue;
          seenIds.add(w.providerId);
          mapped.push(w);
          knownIds[w.providerId] = w.s;
        }
        if (res.workouts.length === 0 || (res.totalPages > 0 && page >= res.totalPages)) break;
      }

      // Daily deletion reconciliation via lightweight summaries (up to 1,000 per page).
      const shouldReconcile = lastFullReconcileAt === null || now - lastFullReconcileAt >= RECONCILE_INTERVAL_MS;
      if (shouldReconcile) {
        const liveIds = new Set<string>();
        let completeSummary = true;
        for (let page = 1; page <= MAX_SUMMARY_PAGES; page++) {
          const res = await deps.client.listWorkoutSummaries(accessToken, { page, limit: 1000 });
          for (const item of res.workouts) {
            if (item && item.id !== undefined && item.id !== null) liveIds.add(String(item.id).trim());
          }
          if (res.workouts.length === 0 || (res.totalPages > 0 && page >= res.totalPages)) break;
          if (page === MAX_SUMMARY_PAGES && res.totalPages > MAX_SUMMARY_PAGES) completeSummary = false;
        }
        if (completeSummary) {
          removedIds = Object.keys(knownIds).filter((id) => !liveIds.has(id));
          for (const id of removedIds) delete knownIds[id];
          lastFullReconcileAt = now;
        }
      }
    }

    const res = await putRecords(deps.sources, {
      uid,
      provider: 'lyfta',
      label: 'Lyfta',
      connVersion: guard.connVersion,
      generation: guard.generation,
      workouts: mapped,
      removedIds: removedIds.length ? removedIds : undefined,
      window: { start: Math.min(windowStart, now), end: now },
    });

    if (res.workout === 'discarded') {
      log.info('lyfta sync discarded (connection changed)', { uid });
      return 'discarded';
    }

    const nextKnown = capKnownIds(knownIds);
    const updated = await deps.store.update(guard, {
      status: 'ok',
      errorCode: null,
      lastSyncAt: now,
      lastFullReconcileAt,
      initialDone: true,
      failures: 0,
      notBefore: now + ROUTINE_INTERVAL_MS,
      leaseUntil: 0,
      workouts: Object.keys(nextKnown).length,
      knownIds: nextKnown,
    });
    if (!updated) return 'discarded';
    log.info('lyfta sync ok', { uid, fetched: mapped.length, removed: removedIds.length, total: Object.keys(nextKnown).length });
    return 'ok';
  } catch (err) {
    const code: LyftaSyncError = err instanceof LyftaError ? err.code : 'internal';
    if (code === 'auth') {
      log.info('lyfta needs reconnect', { uid });
      await deps.store.update(guard, { status: 'needs_reconnect', errorCode: 'auth', leaseUntil: 0 });
      return 'needs_reconnect';
    }
    const failures = conn.failures + 1;
    const delay = backoffMs(failures, err instanceof LyftaError ? err.retryAfterSec : undefined);
    if (code === 'changed' || failures >= 3) {
      log.warn('lyfta problem', { uid, job: 'lyftaSync', check: code, failures, note: err instanceof LyftaError ? err.detail : undefined });
    } else {
      log.info('lyfta sync transient error', { uid, code, failures });
    }
    await deps.store.update(guard, {
      status: 'error',
      errorCode: code,
      failures,
      notBefore: now + delay,
      leaseUntil: 0,
    });
    return 'error';
  }
}

export async function revokeLyftaToken(
  deps: Pick<SyncDeps, 'crypter' | 'client' | 'config'>,
  uid: string,
  encryptedTokens: string,
): Promise<void> {
  try {
    const tokens = parseTokens(await deps.crypter.decrypt(uid, encryptedTokens));
    await deps.client.revoke(tokens.refreshToken ?? tokens.accessToken, deps.config.clientId, deps.config.clientSecret);
  } catch {
    // Best-effort revocation; local purge already ran.
  }
}
