/**
 * Sending completed Apple Health workouts to MapMyFitness v7.1 (docs/integrations/plans/mapmyfitness.md).
 *
 * Uses fail-closed pre-upload dedupe (GET /v7.1/workout/?user=<id>&started_after=...&started_before=...),
 * server-side FIT->JSON conversion via @garmin/fitsdk, serialized token refreshes under a 90 s Firestore lease,
 * and never auto-resends delivery_unknown.
 */
import type { Crypter } from '../finalsurge/crypto.js';
import { log } from '../log.js';
import { classifySource } from '../strava/classify.js';
import { checkFit, fitSport } from '../strava/fit.js';
import { RECENT_DAYS } from '../strava/store.js';
import { parseUploadRequest, type WorkoutFacts, type WorkoutLookup } from '../strava/upload.js';
import { MmfError, type MmfClient, type MmfRemoteWorkout, type MmfTokenSet } from './client.js';
import { convertFitToMapMyFitness, formatMmfIsoUtc, type MmfWorkoutPayload } from './convert.js';
import { DEFAULT_SEND, type DeliveryState, type MmfConnection, type MmfDelivery, type MmfGuard, type MmfStore, type SendSettings } from './store.js';

const DAY = 86_400_000;
const REFRESH_MARGIN_MS = 5 * 60_000;
const REFRESH_LEASE_MS = 90_000;
const DEDUPE_LOOKBACK_MS = 12 * 3_600_000;
const DEDUPE_PAD_MS = 5 * 60_000;
export const CLAIM_STALE_MS = 10 * 60_000;
export const AGAIN_STATES: ReadonlySet<DeliveryState> = new Set(['processed', 'duplicate', 'already_there', 'failed', 'delivery_unknown']);
const RETRY_STATES: ReadonlySet<DeliveryState> = new Set();

export type SkipWhy =
  | 'before_connect'
  | 'type_not_selected'
  | 'too_old'
  | 'strava_origin'
  | 'mmf_origin'
  | 'overlaps_mmf_copy'
  | 'manual_entry'
  | 'unknown_source'
  | 'unsupported_type'
  | 'file_rejected';

export type MmfDecision = { send: true; indoor: boolean } | { send: false; why: Exclude<SkipWhy, 'unsupported_type' | 'file_rejected'> };

const OVERLAP = 0.5;
const isMmfOrigin = (bid: string | null | undefined) => {
  const b = (bid ?? '').trim().toLowerCase();
  return (
    b.startsWith('com.mapmy')
    || b.startsWith('com.ua.')
    || b.startsWith('com.outside')
    || b.includes('mapmyfitness')
    || b.includes('underarmour')
  );
};
const overlaps = (a: WorkoutFacts, b: WorkoutFacts) => {
  const shortest = Math.min(a.e - a.s, b.e - b.s);
  return shortest > 0 && Math.min(a.e, b.e) - Math.max(a.s, b.s) > OVERLAP * shortest;
};
const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

export function decideMmf(
  target: WorkoutFacts,
  conn: Pick<MmfConnection, 'connectedAt'>,
  send: SendSettings,
  by: { manual: boolean; now: number; neighbours?: WorkoutFacts[] },
): MmfDecision {
  const source = classifySource(target.bid, target.metadata);
  if (source === 'stravaOrigin') return { send: false, why: 'strava_origin' };
  if (isMmfOrigin(target.bid)) return { send: false, why: 'mmf_origin' };
  if (source === 'manualEntry') return { send: false, why: 'manual_entry' };
  if (by.manual) {
    if (target.e <= by.now - RECENT_DAYS * DAY) return { send: false, why: 'too_old' };
  } else {
    if (target.e <= conn.connectedAt) return { send: false, why: 'before_connect' };
    if (send.mode === 'types' && !send.types.includes(target.actName)) return { send: false, why: 'type_not_selected' };
  }
  if (source === 'unknown') return { send: false, why: 'unknown_source' };
  if (by.neighbours?.some((n) => isMmfOrigin(n.bid) && overlaps(target, n))) {
    return { send: false, why: 'overlaps_mmf_copy' };
  }
  return { send: true, indoor: truthy(target.metadata.HKIndoorWorkout) };
}

export function matchExistingMmfWorkout(
  remote: MmfRemoteWorkout[],
  workoutId: string,
  targetStartMs: number,
  targetEndMs: number,
): 'duplicate' | 'already_there' | null {
  const ref = `krok-${workoutId}`;
  if (remote.some((w) => w.referenceKey === ref)) return 'duplicate';
  const targetDurMs = Math.max(0, targetEndMs - targetStartMs);
  for (const w of remote) {
    if (!Number.isFinite(w.startMs)) continue;
    if (Math.abs(w.startMs - targetStartMs) <= 2 * 60_000) return 'already_there';
    const wDurMs = w.durationSec > 0 ? w.durationSec * 1000 : targetDurMs;
    const shortest = Math.min(targetDurMs, wDurMs);
    if (shortest > 0) {
      const ov = Math.min(targetEndMs, w.startMs + wDurMs) - Math.max(targetStartMs, w.startMs);
      if (ov > OVERLAP * shortest) return 'already_there';
    }
  }
  return null;
}

export type MmfAnswer =
  | { result: 'sent'; state: DeliveryState }
  | { result: 'already'; state: DeliveryState }
  | { result: 'skipped'; why: SkipWhy }
  | { result: 'retry'; why: 'not_synced_yet' | 'rate_limited' | 'mmf_unavailable' | 'busy'; afterMs: number }
  | { result: 'reconnect' }
  | { result: 'disconnected' };

export interface MmfUploadDeps {
  store: MmfStore;
  crypter: Crypter;
  client: MmfClient;
  clientId: string;
  clientSecret: () => Promise<string>;
  lookup: WorkoutLookup;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
class RefreshBusyError extends Error {}
class ConnectionGoneError extends Error {}

export async function relayMmfUpload(deps: MmfUploadDeps, uid: string, value: unknown): Promise<MmfAnswer> {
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
  const decision = decideMmf(target, conn, conn.send ?? DEFAULT_SEND, { manual: req.manual, now: deps.now(), neighbours: found.neighbours });
  if (!decision.send) {
    log.info('mmf upload skipped', { uid, why: decision.why });
    return { result: 'skipped', why: decision.why };
  }
  if (!fitSport(target.actName, decision.indoor)) return { result: 'skipped', why: 'unsupported_type' };
  const fitCheck = checkFit(req.fit, { startMs: target.s, endMs: target.e, actName: target.actName, indoor: decision.indoor, distanceM: target.distM ?? null });
  if (!fitCheck.ok) {
    log.warn('mmf problem', { uid, job: 'mmfUpload', check: 'fit_rejected', note: fitCheck.problem });
    return { result: 'skipped', why: 'file_rejected' };
  }
  const payload: MmfWorkoutPayload | null = convertFitToMapMyFitness(req.fit, req.workoutId, target, decision.indoor);
  if (!payload) {
    log.warn('mmf problem', { uid, job: 'mmfUpload', check: 'fit_decode_failed' });
    return { result: 'skipped', why: 'file_rejected' };
  }

  const claimedAt = deps.now();
  const record: MmfDelivery = {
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

  const prior = claim.replaced && AGAIN_STATES.has(claim.replaced.state) ? claim.replaced : null;
  const settle = (patch: Partial<MmfDelivery>) => deps.store.updateDelivery(guard, req.workoutId, { ...patch, updatedAt: deps.now() });
  const rollbackClaim = () => (prior
    ? deps.store.restoreDelivery(guard, claimedAt, prior)
    : deps.store.releaseDelivery(guard, req.workoutId)).catch(() => false);

  let encryptedTokens = initialTokens;
  let tokens: MmfTokenSet;
  try {
    tokens = JSON.parse(await deps.crypter.decrypt(uid, encryptedTokens)) as MmfTokenSet;
    if (!tokens.userId) throw new MmfError('unauthorized', 'missing_user_id');
    if (deps.now() >= tokens.expiresAtMs - REFRESH_MARGIN_MS) {
      const refreshed = await refreshSerialized(deps, guard, uid, encryptedTokens);
      encryptedTokens = refreshed.encrypted;
      tokens = refreshed.tokens;
    }
  } catch (err) {
    await rollbackClaim();
    return failedBeforeSending(deps, guard, uid, err, encryptedTokens);
  }

  // Fail-closed pre-upload dedupe query: never blindly POST if listing fails.
  // Look back across overlapping workouts (at least 12h or workout duration + 5 min) through workout end.
  const payloadStartMs = Date.parse(payload.start_datetime);
  const effectiveStartMs = Number.isFinite(payloadStartMs) ? Math.min(target.s, payloadStartMs) : target.s;
  const effectiveEndMs = Math.max(target.e, effectiveStartMs);
  const targetDurMs = Math.max(0, effectiveEndMs - effectiveStartMs);
  const listParams = {
    userId: tokens.userId,
    startedAfterIso: formatMmfIsoUtc(effectiveStartMs - Math.max(DEDUPE_LOOKBACK_MS, targetDurMs + DEDUPE_PAD_MS)),
    startedBeforeIso: formatMmfIsoUtc(Math.max(effectiveStartMs + DEDUPE_PAD_MS, effectiveEndMs)),
  };
  let remote: MmfRemoteWorkout[];
  try {
    remote = await deps.client.listWorkouts(tokens.accessToken, deps.clientId, listParams);
  } catch (err) {
    if (err instanceof MmfError && err.code === 'unauthorized') {
      try {
        const refreshed = await refreshSerialized(deps, guard, uid, encryptedTokens);
        encryptedTokens = refreshed.encrypted;
        tokens = refreshed.tokens;
        remote = await deps.client.listWorkouts(tokens.accessToken, deps.clientId, { ...listParams, userId: tokens.userId });
      } catch (retryErr) {
        await rollbackClaim();
        return failedBeforeSending(deps, guard, uid, retryErr, encryptedTokens);
      }
    } else {
      await rollbackClaim();
      return failedBeforeSending(deps, guard, uid, err, encryptedTokens);
    }
  }

  const dup = matchExistingMmfWorkout(remote, req.workoutId, target.s, target.e);
  if (dup) {
    const now = deps.now();
    await settle({ state: dup, reason: null, handedAt: now });
    log.info('mmf upload', { uid, state: dup });
    return { result: 'sent', state: dup };
  }

  const handedAt = deps.now();
  try {
    await deps.client.createWorkout(tokens.accessToken, deps.clientId, payload);
  } catch (err) {
    if (err instanceof MmfError && err.code === 'unauthorized') {
      try {
        const refreshed = await refreshSerialized(deps, guard, uid, encryptedTokens);
        encryptedTokens = refreshed.encrypted;
        tokens = refreshed.tokens;
      } catch (refreshErr) {
        await rollbackClaim();
        return failedBeforeSending(deps, guard, uid, refreshErr, encryptedTokens);
      }
      try {
        await deps.client.createWorkout(tokens.accessToken, deps.clientId, payload);
      } catch (retryErr) {
        return handleUploadError(deps, guard, uid, rollbackClaim, handedAt, settle, retryErr, encryptedTokens);
      }
    } else {
      return handleUploadError(deps, guard, uid, rollbackClaim, handedAt, settle, err, encryptedTokens);
    }
  }

  await settle({ state: 'processed', reason: null, handedAt });
  log.info('mmf upload', { uid, state: 'processed' });
  return { result: 'sent', state: 'processed' };
}

async function handleUploadError(
  deps: MmfUploadDeps,
  guard: MmfGuard,
  uid: string,
  rollbackClaim: () => Promise<boolean>,
  handedAt: number,
  settle: (patch: Partial<MmfDelivery>) => Promise<boolean>,
  err: unknown,
  expectedCiphertext: string,
): Promise<MmfAnswer> {
  const code = err instanceof MmfError ? err.code : 'internal';
  if (code === 'unauthorized' || code === 'forbidden' || code === 'rate_limited') {
    await rollbackClaim();
    return failedBeforeSending(deps, guard, uid, err, expectedCiphertext);
  }
  if (code === 'rejected') {
    await settle({ state: 'failed', reason: 'rejected', handedAt });
    log.info('mmf upload', { uid, state: 'failed' });
    return { result: 'sent', state: 'failed' };
  }
  await settle({ state: 'delivery_unknown', reason: 'timeout', handedAt });
  log.warn('mmf problem', { uid, job: 'mmfUpload', check: 'delivery_unknown', code });
  return { result: 'sent', state: 'delivery_unknown' };
}

async function refreshSerialized(
  deps: MmfUploadDeps,
  guard: MmfGuard,
  uid: string,
  expectedCiphertext: string,
): Promise<{ encrypted: string; tokens: MmfTokenSet }> {
  const sleep = deps.sleep ?? defaultSleep;
  let currentCiphertext = expectedCiphertext;
  for (let attempt = 0; attempt < 10; attempt++) {
    const claim = await deps.store.claimRefresh(guard, currentCiphertext, deps.now(), REFRESH_LEASE_MS);
    if (claim.state === 'gone') throw new ConnectionGoneError();
    if (claim.state === 'reconnect') throw new MmfError('unauthorized', 'already_reconnect');
    if (claim.state === 'refreshed') {
      const tokens = JSON.parse(await deps.crypter.decrypt(uid, claim.tokens)) as MmfTokenSet;
      if (deps.now() < tokens.expiresAtMs - REFRESH_MARGIN_MS) {
        return { encrypted: claim.tokens, tokens };
      }
      currentCiphertext = claim.tokens;
      continue;
    }
    if (claim.state === 'claimed') {
      const current = JSON.parse(await deps.crypter.decrypt(uid, currentCiphertext)) as MmfTokenSet;
      if (!current.refreshToken) {
        await deps.store.update(guard, { refreshLeaseUntil: 0, updatedAt: deps.now() }, currentCiphertext).catch(() => false);
        throw new MmfError('unauthorized', 'missing_refresh_token');
      }
      try {
        const secret = await deps.clientSecret();
        const next = await deps.client.refreshToken({
          clientId: deps.clientId,
          clientSecret: secret,
          refreshToken: current.refreshToken,
          priorUserId: current.userId,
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
            throw new MmfError('unauthorized', 'already_reconnect');
          }
          if (latest.conn.tokens && latest.conn.tokens !== currentCiphertext) {
            const latestTokens = JSON.parse(await deps.crypter.decrypt(uid, latest.conn.tokens)) as MmfTokenSet;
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
  deps: MmfUploadDeps,
  guard: MmfGuard,
  uid: string,
  err: unknown,
  expectedCiphertext: string,
): Promise<MmfAnswer> {
  if (err instanceof ConnectionGoneError) {
    return { result: 'disconnected' };
  }
  if (err instanceof RefreshBusyError) {
    return { result: 'retry', why: 'busy', afterMs: 60_000 };
  }
  const code = err instanceof MmfError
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
      if (!latest || latest.conn.status === 'disconnecting' || latest.guard.connVersion !== guard.connVersion) {
        return { result: 'disconnected' };
      }
      if (latest.conn.status === 'ok' && latest.conn.tokens !== expectedCiphertext) {
        return { result: 'retry', why: 'busy', afterMs: 5_000 };
      }
    }
    log.info('mmf upload failed', { uid, code });
    return { result: 'reconnect' };
  }
  if (code === 'rate_limited') {
    const after = err instanceof MmfError && err.retryAfterMs ? err.retryAfterMs : 15 * 60_000;
    return { result: 'retry', why: 'rate_limited', afterMs: after };
  }
  if (code === 'changed' || code === 'crypto' || code === 'internal') {
    log.warn('mmf problem', { uid, job: 'mmfUpload', check: code });
  }
  return { result: 'retry', why: 'mmf_unavailable', afterMs: 10 * 60_000 };
}
