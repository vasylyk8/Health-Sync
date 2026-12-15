/**
 * Keeps a user's Concept2 Logbook workouts up to date (docs/integrations/plans/concept2.md).
 * Runs only in the dedicated sync function (`krok-concept2-sync`), the only identity that may decrypt tokens.
 *
 * Sync strategy:
 * - Initial import & weekly full-history reconciliation (every 7 days): paced listing of the last 2 years
 *   (`from=730d ago`, `number=250`, up to 20 pages, 250 ms spacing). When complete without hitting the page cap,
 *   diffs all returned IDs against `knownIds` to tombstone deleted workouts of any age.
 * - Routine sync (every 3 hours): lists the last 90 days (catches new, edited, and recent deleted workouts) plus
 *   `updated_after` (lastSyncAt - 1 day, GMT) to catch edits to workouts older than 90 days.
 * - Writes through `src/sources/store.ts` (`ext.concept2.workout`), fenced by `connVersion` and account `generation`.
 */
import type { Crypter } from '../finalsurge/crypto.js';
import type { SyncGuard } from '../finalsurge/store.js';
import { backoffMs } from '../finalsurge/sync.js';
import { putRecords, type SourceStoreDeps, type SourceWorkout } from '../sources/store.js';
import { Concept2Client, Concept2Error, type Concept2Result, type Concept2TokenGrant } from './client.js';
import { SCOPE } from './connect.js';
import { mapConcept2Result } from './map.js';
import type { Concept2Connection, Concept2Store, Concept2SyncError } from './store.js';
import { log } from '../log.js';

export const C2_SYNC = {
  historyDays: 730,
  routineDays: 90,
  fullReconcileDays: 7,
  pageSize: 250,
  maxPages: 20,
  maxKnownIds: 5_000,
  spacingMs: 250,
  leaseMs: 9 * 60_000,
  refreshBufferMs: 5 * 60_000,
} as const;

const DAY = 86_400_000;
const isoDayUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const gmtDateTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

export interface C2SyncDeps {
  store: Concept2Store;
  sources: SourceStoreDeps;
  crypter: Crypter;
  client: Concept2Client;
  clientId: string;
  clientSecret: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type C2Outcome = 'ok' | 'skipped' | 'reconnect' | 'error' | 'discarded';
export interface C2SyncResult {
  outcome: C2Outcome;
  code?: Concept2SyncError;
  upserts: number;
  removed: number;
  calls: number;
}

function parseTokens(raw: string): Concept2TokenGrant {
  const j = JSON.parse(raw) as Partial<Concept2TokenGrant>;
  if (typeof j.accessToken !== 'string' || typeof j.refreshToken !== 'string' || typeof j.expiresAt !== 'number') {
    throw Object.assign(new Error('Invalid stored Concept2 tokens'), { name: 'CryptoError' });
  }
  return { accessToken: j.accessToken, refreshToken: j.refreshToken, expiresAt: j.expiresAt };
}

function capKnownIds(map: Record<string, number>): Record<string, number> {
  const entries = Object.entries(map);
  if (entries.length <= C2_SYNC.maxKnownIds) return map;
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, C2_SYNC.maxKnownIds));
}

export async function syncConcept2User(deps: C2SyncDeps, uid: string): Promise<C2SyncResult> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = now();
  const base = { upserts: 0, removed: 0, calls: 0 };

  const leased = await deps.store.lease(uid, started, C2_SYNC.leaseMs);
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
    const result: C2SyncResult = { ...r, calls: client.calls - callsBefore };
    log.info('concept2 sync', {
      uid,
      result: result.outcome,
      count: result.upserts,
      removed: result.removed,
      op: conn.initialDone ? 'routine' : 'initial',
      ms: now() - started,
      records: result.calls,
    });
    const skipped = client.skipped - skippedBefore;
    if (skipped) log.warn('concept2 results skipped', { uid, job: 'concept2Sync', count: skipped });
    return result;
  } catch (err) {
    const code: Concept2SyncError = err instanceof Concept2Error
      ? err.code
      : (err as { name?: string }).name === 'CryptoError'
        ? 'crypto'
        : 'internal';
    const failures = conn.failures + 1;
    const wait = err instanceof Concept2Error && err.code === 'rate_limited'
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
    const fields = { uid, job: 'concept2Sync', code, count: failures, records: client.calls - callsBefore };
    const note = err instanceof Concept2Error ? err.detail : undefined;
    if (code === 'changed' || code === 'crypto' || code === 'internal') {
      log.warn('concept2 problem', { ...fields, check: code, note });
    } else {
      log.info('concept2 sync failed', fields);
    }
    return { outcome: reconnect ? 'reconnect' : 'error', code, ...base, calls: client.calls - callsBefore };
  }
}

async function fetchAllPages(
  client: Concept2Client,
  accessToken: string,
  opts: { from?: string; updatedAfter?: string },
  sleep: (ms: number) => Promise<void>,
): Promise<{ items: Concept2Result[]; complete: boolean }> {
  const items: Concept2Result[] = [];
  let page = 1;
  let complete = true;
  while (page <= C2_SYNC.maxPages) {
    const res = await client.listResults(accessToken, { ...opts, page, number: C2_SYNC.pageSize });
    items.push(...res.results);
    if (res.currentPage >= res.totalPages || res.results.length === 0) break;
    page++;
    if (page > C2_SYNC.maxPages) {
      complete = false;
      break;
    }
    await sleep(C2_SYNC.spacingMs);
  }
  return { items, complete };
}

async function run(
  deps: C2SyncDeps,
  guard: SyncGuard,
  conn: Concept2Connection,
  sleep: (ms: number) => Promise<void>,
  now: () => number,
): Promise<Omit<C2SyncResult, 'calls'>> {
  const t = now();
  let grant = parseTokens(await deps.crypter.decrypt(guard.uid, conn.tokens!));

  // Refresh proactively if within 5 minutes of expiry; persist rotated refresh token immediately before listing.
  if (grant.expiresAt <= t + C2_SYNC.refreshBufferMs) {
    if (!deps.clientId || !deps.clientSecret) {
      throw new Concept2Error('unavailable', 'Concept2 client credentials are not configured.', undefined, 'client_secret');
    }
    grant = await deps.client.refreshToken({
      clientId: deps.clientId,
      clientSecret: deps.clientSecret,
      refreshToken: grant.refreshToken,
      scope: conn.scope.join(',') || SCOPE,
    });
    const encrypted = await deps.crypter.encrypt(guard.uid, JSON.stringify(grant));
    const saved = await deps.store.update(guard, { tokens: encrypted });
    if (!saved) return { outcome: 'discarded', upserts: 0, removed: 0 };
  }

  const fullReconcile = !conn.initialDone
    || !conn.lastFullReconcileAt
    || t - conn.lastFullReconcileAt >= C2_SYNC.fullReconcileDays * DAY;

  const skippedBefore = deps.client.skipped;
  const byId = new Map<string, SourceWorkout>();
  const removedIds: string[] = [];
  const nextKnown: Record<string, number> = { ...(conn.knownIds ?? {}) };
  let windowStart: number;
  let unmapped = 0;

  if (fullReconcile) {
    windowStart = t - C2_SYNC.historyDays * DAY;
    const { items, complete } = await fetchAllPages(deps.client, grant.accessToken, { from: isoDayUtc(windowStart) }, sleep);
    if (!items.length && deps.client.skipped > skippedBefore) {
      throw new Concept2Error('changed', 'No Concept2 result could be parsed.', undefined, 'results: none readable');
    }
    const seen = new Set<string>();
    for (const raw of items) {
      const w = mapConcept2Result(raw);
      if (!w) { unmapped++; continue; }
      byId.set(w.providerId, w);
      seen.add(w.providerId);
      nextKnown[w.providerId] = w.e;
    }
    const hadUnreadable = deps.client.skipped > skippedBefore || unmapped > 0;
    if (complete && !hadUnreadable) {
      for (const id of Object.keys(conn.knownIds ?? {})) {
        if (!seen.has(id)) {
          removedIds.push(id);
          delete nextKnown[id];
        }
      }
    }
  } else {
    windowStart = t - C2_SYNC.routineDays * DAY;
    const recent = await fetchAllPages(deps.client, grant.accessToken, { from: isoDayUtc(windowStart) }, sleep);
    const seenRecent = new Set<string>();
    for (const raw of recent.items) {
      const w = mapConcept2Result(raw);
      if (!w) { unmapped++; continue; }
      byId.set(w.providerId, w);
      seenRecent.add(w.providerId);
      nextKnown[w.providerId] = w.e;
    }
    // Fetch updated_after BEFORE computing deletions so a recent workout edited to an older date is never tombstoned.
    if (conn.lastSyncAt) {
      await sleep(C2_SYNC.spacingMs);
      const updated = await fetchAllPages(
        deps.client,
        grant.accessToken,
        { updatedAfter: gmtDateTime(conn.lastSyncAt - DAY) },
        sleep,
      );
      for (const raw of updated.items) {
        const w = mapConcept2Result(raw);
        if (!w) { unmapped++; continue; }
        byId.set(w.providerId, w);
        nextKnown[w.providerId] = w.e;
      }
    }
    // Catch deletions in the 90-day window only when the listing completed cleanly with zero unreadable results.
    const hadUnreadable = deps.client.skipped > skippedBefore || unmapped > 0;
    if (recent.complete && !hadUnreadable) {
      // Leave a 1-day margin inside windowStart so timezone boundary workouts aren't falsely tombstoned.
      const cutoff = windowStart + DAY;
      for (const [id, endMs] of Object.entries(conn.knownIds ?? {})) {
        if (endMs >= cutoff && !seenRecent.has(id) && !byId.has(id)) {
          removedIds.push(id);
          delete nextKnown[id];
        }
      }
    }
  }

  const workouts = [...byId.values()];
  const res = await putRecords(deps.sources, {
    uid: guard.uid,
    provider: 'concept2',
    label: 'Concept2',
    connVersion: guard.connVersion,
    generation: guard.generation,
    workouts,
    removedIds: removedIds.length ? removedIds : undefined,
    window: { start: windowStart, end: t },
  });
  if (res.workout === 'discarded') return { outcome: 'discarded', upserts: 0, removed: 0 };

  const cappedKnown = capKnownIds(nextKnown);
  const doneAt = now();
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
    knownIds: cappedKnown,
  });
  if (!updated) return { outcome: 'discarded', upserts: 0, removed: 0 };
  return { outcome: 'ok', upserts: workouts.length, removed: removedIds.length };
}
