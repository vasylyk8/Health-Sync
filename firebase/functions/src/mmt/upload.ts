/**
 * Sending completed Apple Health workouts to Map My Tracks as FIT files (docs/integrations/plans/map-my-tracks.md).
 *
 * Map My Tracks API v3 enforces single-use refresh token rotation with zero grace, uses HTTP 403 for both
 * upload validation errors and auth denial, and has no activity-listing endpoint (dedupe relies on atomic per-workout
 * delivery claims, skipping workouts originating from Map My Tracks bundles, and never auto-resending delivery_unknown).
 */
import type { Crypter } from '../finalsurge/crypto.js';
import { log } from '../log.js';
import { classifySource } from '../strava/classify.js';
import { checkFit, fitSport } from '../strava/fit.js';
import { RECENT_DAYS } from '../strava/store.js';
import { parseUploadRequest, type WorkoutFacts, type WorkoutLookup } from '../strava/upload.js';
import { mapActivityType, MmtError, type MmtClient, type MmtTokenSet } from './client.js';
import { DEFAULT_SEND, type DeliveryState, type MmtConnection, type MmtDelivery, type MmtGuard, type MmtStore, type SendSettings } from './store.js';

const DAY = 86_400_000;
const REFRESH_MARGIN_MS = 5 * 60_000;
const REFRESH_LEASE_MS = 90_000;
export const CLAIM_STALE_MS = 10 * 60_000;
export const AGAIN_STATES: ReadonlySet<DeliveryState> = new Set(['processed', 'duplicate', 'already_there', 'failed', 'delivery_unknown']);
const RETRY_STATES: ReadonlySet<DeliveryState> = new Set();

export type SkipWhy =
  | 'before_connect'
  | 'type_not_selected'
  | 'too_old'
  | 'strava_origin'
  | 'mmt_origin'
  | 'overlaps_mmt_copy'
  | 'manual_entry'
  | 'unknown_source'
  | 'unsupported_type'
  | 'file_rejected';

export type MmtDecision = { send: true; indoor: boolean } | { send: false; why: Exclude<SkipWhy, 'unsupported_type' | 'file_rejected'> };

const OVERLAP = 0.5;
const isMmtOrigin = (bid: string | null | undefined) => {
  const b = (bid ?? '').toLowerCase();
  return b.includes('mapmytracks') || b.includes('tinderhouse');
};
const overlaps = (a: WorkoutFacts, b: WorkoutFacts) => {
  const shortest = Math.min(a.e - a.s, b.e - b.s);
  return shortest > 0 && Math.min(a.e, b.e) - Math.max(a.s, b.s) > OVERLAP * shortest;
};
const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

export function decideMmt(
  target: WorkoutFacts,
  conn: Pick<MmtConnection, 'connectedAt'>,
  send: SendSettings,
  by: { manual: boolean; now: number; neighbours?: WorkoutFacts[] },
): MmtDecision {
  const source = classifySource(target.bid, target.metadata);
  if (source === 'stravaOrigin') return { send: false, why: 'strava_origin' };
  if (isMmtOrigin(target.bid)) return { send: false, why: 'mmt_origin' };
  if (source === 'manualEntry') return { send: false, why: 'manual_entry' };
  if (by.manual) {
    if (target.e <= by.now - RECENT_DAYS * DAY) return { send: false, why: 'too_old' };
  } else {
    if (target.e <= conn.connectedAt) return { send: false, why: 'before_connect' };
    if (send.mode === 'types' && !send.types.includes(target.actName)) return { send: false, why: 'type_not_selected' };
  }
  if (source === 'unknown') return { send: false, why: 'unknown_source' };
  if (by.neighbours?.some((n) => isMmtOrigin(n.bid) && overlaps(target, n))) {
    return { send: false, why: 'overlaps_mmt_copy' };
  }
  return { send: true, indoor: truthy(target.metadata.HKIndoorWorkout) };
}

export type MmtAnswer =
  | { result: 'sent'; state: DeliveryState }
  | { result: 'already'; state: DeliveryState }
  | { result: 'skipped'; why: SkipWhy }
  | { result: 'retry'; why: 'not_synced_yet' | 'rate_limited' | 'mmt_unavailable' | 'busy'; afterMs: number }
  | { result: 'reconnect' }
  | { result: 'disconnected' };

export interface MmtUploadDeps {
  store: MmtStore;
  crypter: Crypter;
  client: MmtClient;
  clientId: string;
  clientSecret: () => Promise<string>;
  lookup: WorkoutLookup;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
class RefreshBusyError extends Error {}
class ConnectionGoneError extends Error {}

export async function relayMmtUpload(deps: MmtUploadDeps, uid: string, value: unknown): Promise<MmtAnswer> {
  const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const req = parseUploadRequest({ ...v, connGen: v.connVersion });
  const cur = await deps.store.current(uid);
  if (!cur || cur.conn.status === 'disconnecting' || cur.conn.connVersion !== req.connGen || !cur.conn.tokens) {
    return { result: 'disconnected' };
  }
  const { guard, conn } = cur;
  const initialTokens = cur.conn.tokens;
  if (conn.status === 'reconnect') return { result: 'reconnect' };

  const existing = await deps.store.getDelivery(uid, req.workoutId);
  if (existing && !(req.again ? AGAIN_STATES : RETRY_STATES).has(existing.state)
    && !(existing.state === 'claimed' && deps.now() - existing.claimedAt > CLAIM_STALE_MS)) {
    return existing.state === 'claimed'
      ? { result: 'retry', why: 'busy', afterMs: CLAIM_STALE_MS }
      : { result: 'already', state: existing.state };
  }

  const found = await deps.lookup.find(uid, req.workoutId, req.startHint);
  if (!found) return { result: 'retry', why: 'not_synced_yet', afterMs: 5 * 60_000 };
  const target = found.target;
  const decision = decideMmt(target, conn, conn.send ?? DEFAULT_SEND, { manual: req.manual, now: deps.now(), neighbours: found.neighbours });
  if (!decision.send) {
    log.info('mmt upload skipped', { uid, why: decision.why });
    return { result: 'skipped', why: decision.why };
  }
  if (!fitSport(target.actName, decision.indoor)) return { result: 'skipped', why: 'unsupported_type' };
  const fitCheck = checkFit(req.fit, { startMs: target.s, endMs: target.e, actName: target.actName, indoor: decision.indoor, distanceM: target.distM ?? null });
  if (!fitCheck.ok) {
    log.warn('mmt problem', { uid, job: 'mmtUpload', check: 'fit_rejected', note: fitCheck.problem });
    return { result: 'skipped', why: 'file_rejected' };
  }

  const claimedAt = deps.now();
  const record: MmtDelivery = {
    workoutId: req.workoutId,
    connVersion: guard.connVersion,
    state: 'claimed',
    reason: null,
    claimedAt,
    handedAt: null,
    updatedAt: claimedAt,
  };
  const claim = await deps.store.claimDelivery(guard, record, req.again ? AGAIN_STATES : RETRY_STATES, CLAIM_STALE_MS);
  if (!claim) return { result: 'disconnected' };
  if (!claim.claimed) {
    return claim.existing.state === 'claimed'
      ? { result: 'retry', why: 'busy', afterMs: CLAIM_STALE_MS }
      : { result: 'already', state: claim.existing.state };
  }

  const settle = (patch: Partial<MmtDelivery>) => deps.store.updateDelivery(guard, req.workoutId, { ...patch, updatedAt: deps.now() });

  let encryptedTokens = initialTokens;
  let tokens: MmtTokenSet;
  try {
    tokens = JSON.parse(await deps.crypter.decrypt(uid, encryptedTokens)) as MmtTokenSet;
    if (deps.now() >= tokens.expiresAtMs - REFRESH_MARGIN_MS) {
      const refreshed = await refreshSerialized(deps, guard, uid, encryptedTokens);
      encryptedTokens = refreshed.encrypted;
      tokens = refreshed.tokens;
    }
  } catch (err) {
    await deps.store.releaseDelivery(guard, req.workoutId).catch(() => false);
    return failedBeforeSending(deps, guard, uid, err, encryptedTokens);
  }

  const handedAt = deps.now();
  const filename = `${req.workoutId.toLowerCase()}.fit`;
  const activityType = mapActivityType(target.actName, decision.indoor);
  let outcome: { kind: 'processed' | 'duplicate'; remoteId?: string };
  try {
    outcome = await deps.client.uploadActivity(tokens.accessToken, req.fit, {
      activityType,
      filename,
      activityName: target.actName,
    });
  } catch (err) {
    if (err instanceof MmtError && err.code === 'unauthorized') {
      try {
        const refreshed = await refreshSerialized(deps, guard, uid, encryptedTokens);
        encryptedTokens = refreshed.encrypted;
        tokens = refreshed.tokens;
      } catch (refreshErr) {
        await deps.store.releaseDelivery(guard, req.workoutId).catch(() => false);
        return failedBeforeSending(deps, guard, uid, refreshErr, encryptedTokens);
      }
      try {
        outcome = await deps.client.uploadActivity(tokens.accessToken, req.fit, {
          activityType,
          filename,
          activityName: target.actName,
        });
      } catch (retryErr) {
        return handleUploadError(deps, guard, uid, req.workoutId, handedAt, settle, retryErr, encryptedTokens);
      }
    } else {
      return handleUploadError(deps, guard, uid, req.workoutId, handedAt, settle, err, encryptedTokens);
    }
  }

  await settle({ state: outcome.kind, reason: null, handedAt });
  log.info('mmt upload', { uid, state: outcome.kind });
  return { result: 'sent', state: outcome.kind };
}

async function handleUploadError(
  deps: MmtUploadDeps,
  guard: MmtGuard,
  uid: string,
  workoutId: string,
  handedAt: number,
  settle: (patch: Partial<MmtDelivery>) => Promise<boolean>,
  err: unknown,
  expectedCiphertext: string,
): Promise<MmtAnswer> {
  const code = err instanceof MmtError ? err.code : 'internal';
  if (code === 'unauthorized' || code === 'forbidden' || code === 'rate_limited') {
    await deps.store.releaseDelivery(guard, workoutId).catch(() => false);
    return failedBeforeSending(deps, guard, uid, err, expectedCiphertext);
  }
  if (code === 'rejected') {
    await settle({ state: 'failed', reason: 'rejected', handedAt });
    log.info('mmt upload', { uid, state: 'failed' });
    return { result: 'sent', state: 'failed' };
  }
  await settle({ state: 'delivery_unknown', reason: 'timeout', handedAt });
  log.warn('mmt problem', { uid, job: 'mmtUpload', check: 'delivery_unknown', code });
  return { result: 'sent', state: 'delivery_unknown' };
}

async function refreshSerialized(
  deps: MmtUploadDeps,
  guard: MmtGuard,
  uid: string,
  expectedCiphertext: string,
): Promise<{ encrypted: string; tokens: MmtTokenSet }> {
  const sleep = deps.sleep ?? defaultSleep;
  let currentCiphertext = expectedCiphertext;
  for (let attempt = 0; attempt < 10; attempt++) {
    const claim = await deps.store.claimRefresh(guard, currentCiphertext, deps.now(), REFRESH_LEASE_MS);
    if (claim.state === 'gone') throw new ConnectionGoneError();
    if (claim.state === 'reconnect') throw new MmtError('unauthorized', 'already_reconnect');
    if (claim.state === 'refreshed') {
      const tokens = JSON.parse(await deps.crypter.decrypt(uid, claim.tokens)) as MmtTokenSet;
      if (deps.now() < tokens.expiresAtMs - REFRESH_MARGIN_MS) {
        return { encrypted: claim.tokens, tokens };
      }
      currentCiphertext = claim.tokens;
      continue;
    }
    if (claim.state === 'claimed') {
      const current = JSON.parse(await deps.crypter.decrypt(uid, currentCiphertext)) as MmtTokenSet;
      if (!current.refreshToken) {
        await deps.store.update(guard, { refreshLeaseUntil: 0, updatedAt: deps.now() }, currentCiphertext).catch(() => false);
        throw new MmtError('unauthorized', 'missing_refresh_token');
      }
      try {
        const secret = await deps.clientSecret();
        const next = await deps.client.refreshToken({
          clientId: deps.clientId,
          clientSecret: secret,
          refreshToken: current.refreshToken,
          now: deps.now(),
        });
        const encrypted = await deps.crypter.encrypt(uid, JSON.stringify(next));
        const saved = await deps.store.update(guard, { tokens: encrypted, refreshLeaseUntil: 0, updatedAt: deps.now() }, currentCiphertext);
        if (!saved) {
          const latest = await deps.store.current(uid).catch(() => null);
          if (!latest || latest.conn.status === 'disconnecting' || latest.guard.connVersion !== guard.connVersion) {
            throw new ConnectionGoneError();
          }
          if (latest.conn.status === 'reconnect') {
            throw new MmtError('unauthorized', 'already_reconnect');
          }
          if (latest.conn.tokens && latest.conn.tokens !== currentCiphertext) {
            const latestTokens = JSON.parse(await deps.crypter.decrypt(uid, latest.conn.tokens)) as MmtTokenSet;
            if (deps.now() < latestTokens.expiresAtMs - REFRESH_MARGIN_MS) {
              return { encrypted: latest.conn.tokens, tokens: latestTokens };
            }
            currentCiphertext = latest.conn.tokens;
            continue;
          }
        }
        return { encrypted, tokens: next };
      } catch (err) {
        await deps.store.update(guard, { refreshLeaseUntil: 0, updatedAt: deps.now() }, currentCiphertext).catch(() => false);
        throw err;
      }
    }
    if (attempt < 9) await sleep(500);
  }
  throw new RefreshBusyError();
}

async function failedBeforeSending(
  deps: MmtUploadDeps,
  guard: MmtGuard,
  uid: string,
  err: unknown,
  expectedCiphertext: string,
): Promise<MmtAnswer> {
  if (err instanceof ConnectionGoneError) {
    return { result: 'disconnected' };
  }
  if (err instanceof RefreshBusyError) {
    return { result: 'retry', why: 'busy', afterMs: 60_000 };
  }
  const code = err instanceof MmtError
    ? (err.code === 'bad_request' ? 'unauthorized' : err.code)
    : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
  if (code === 'unauthorized' || code === 'forbidden') {
    const marked = await deps.store.update(
      guard,
      { status: 'reconnect', errorCode: code, updatedAt: deps.now() },
      expectedCiphertext,
    ).catch(() => false);
    if (!marked) {
      const latest = await deps.store.current(uid).catch(() => null);
      if (latest && latest.guard.connVersion === guard.connVersion && latest.conn.status === 'ok' && latest.conn.tokens !== expectedCiphertext) {
        return { result: 'retry', why: 'busy', afterMs: 5_000 };
      }
    }
    log.info('mmt upload failed', { uid, code });
    return { result: 'reconnect' };
  }
  if (code === 'rate_limited') {
    const after = err instanceof MmtError && err.retryAfterMs ? err.retryAfterMs : 15 * 60_000;
    return { result: 'retry', why: 'rate_limited', afterMs: after };
  }
  if (code === 'changed' || code === 'crypto' || code === 'internal') {
    log.warn('mmt problem', { uid, job: 'mmtUpload', check: code });
  }
  return { result: 'retry', why: 'mmt_unavailable', afterMs: 10 * 60_000 };
}
