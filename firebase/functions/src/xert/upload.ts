/**
 * Sending completed Apple Health workouts to Xert as FIT files (docs/integrations/plans/xert.md).
 *
 * Reuses KROK's FIT verification (`checkFit`, `fitSport`, `classifySource`), claims each workout atomically,
 * refreshes OAuth tokens when near expiry (persisting rotated refresh tokens immediately), uploads with
 * `external_id = "krok-<workoutId>"` for idempotency, and polls briefly for terminal status.
 */
import type { Crypter } from '../finalsurge/crypto.js';
import { classifySource } from '../strava/classify.js';
import { checkFit, fitSport } from '../strava/fit.js';
import { RECENT_DAYS } from '../strava/store.js';
import { parseUploadRequest, type WorkoutFacts, type WorkoutLookup } from '../strava/upload.js';
import { log } from '../log.js';
import { XertError, type XertClient, type XertTokenSet, type XertUploadStatus } from './client.js';
import { DEFAULT_SEND, type DeliveryState, type SendSettings, type XertConnection, type XertDelivery, type XertGuard, type XertStore } from './store.js';

const DAY = 86_400_000;
const REFRESH_MARGIN_MS = 5 * 60_000;
export const CLAIM_STALE_MS = 10 * 60_000;
export const AGAIN_STATES: ReadonlySet<DeliveryState> = new Set(['processed', 'duplicate', 'already_there', 'failed', 'delivery_unknown']);
/** Never auto-resend delivery_unknown; user can explicitly tap "Sync again" via AGAIN_STATES. */
const RETRY_STATES: ReadonlySet<DeliveryState> = new Set();

export type SkipWhy = 'before_connect' | 'type_not_selected' | 'too_old' | 'strava_origin' | 'manual_entry' | 'unknown_source' | 'unsupported_type' | 'file_rejected';

export type XertDecision = { send: true; indoor: boolean } | { send: false; why: Exclude<SkipWhy, 'unsupported_type' | 'file_rejected'> };

const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

export function decideXert(target: WorkoutFacts, conn: Pick<XertConnection, 'connectedAt'>, send: SendSettings, by: { manual: boolean; now: number }): XertDecision {
  const source = classifySource(target.bid, target.metadata);
  if (source === 'stravaOrigin') return { send: false, why: 'strava_origin' };
  if (source === 'manualEntry') return { send: false, why: 'manual_entry' };
  if (by.manual) {
    if (target.e <= by.now - RECENT_DAYS * DAY) return { send: false, why: 'too_old' };
  } else {
    if (target.e <= conn.connectedAt) return { send: false, why: 'before_connect' };
    if (send.mode === 'types' && !send.types.includes(target.actName)) return { send: false, why: 'type_not_selected' };
  }
  if (source === 'unknown') return { send: false, why: 'unknown_source' };
  return { send: true, indoor: truthy(target.metadata.HKIndoorWorkout) };
}

export type XertAnswer =
  | { result: 'sent'; state: DeliveryState }
  | { result: 'already'; state: DeliveryState }
  | { result: 'skipped'; why: SkipWhy }
  | { result: 'retry'; why: 'not_synced_yet' | 'rate_limited' | 'xert_unavailable' | 'busy'; afterMs: number }
  | { result: 'reconnect' }
  | { result: 'disconnected' };

export interface XertUploadDeps {
  store: XertStore;
  crypter: Crypter;
  client: XertClient;
  clientId: string;
  clientSecret: () => Promise<string>;
  lookup: WorkoutLookup;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollAttempts?: number;
  pollDelayMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function relayXertUpload(deps: XertUploadDeps, uid: string, value: unknown): Promise<XertAnswer> {
  const v = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const req = parseUploadRequest({ ...v, connGen: v.connVersion });
  const cur = await deps.store.current(uid);
  if (!cur || cur.conn.status === 'disconnecting' || cur.conn.connVersion !== req.connGen || !cur.conn.tokens) {
    return { result: 'disconnected' };
  }
  const { guard, conn } = cur;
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
  const decision = decideXert(target, conn, conn.send ?? DEFAULT_SEND, { manual: req.manual, now: deps.now() });
  if (!decision.send) {
    log.info('xert upload skipped', { uid, why: decision.why });
    return { result: 'skipped', why: decision.why };
  }
  if (!fitSport(target.actName, decision.indoor)) return { result: 'skipped', why: 'unsupported_type' };
  const fitCheck = checkFit(req.fit, { startMs: target.s, endMs: target.e, actName: target.actName, indoor: decision.indoor, distanceM: target.distM ?? null });
  if (!fitCheck.ok) {
    log.warn('xert problem', { uid, job: 'xertUpload', check: 'fit_rejected', note: fitCheck.problem });
    return { result: 'skipped', why: 'file_rejected' };
  }

  const claimedAt = deps.now();
  const record: XertDelivery = {
    workoutId: req.workoutId,
    connVersion: guard.connVersion,
    state: 'claimed',
    reason: null,
    claimedAt,
    handedAt: null,
    activityPath: null,
    updatedAt: claimedAt,
  };
  const claim = await deps.store.claimDelivery(guard, record, req.again ? AGAIN_STATES : RETRY_STATES, CLAIM_STALE_MS);
  if (!claim) return { result: 'disconnected' };
  if (!claim.claimed) {
    return claim.existing.state === 'claimed'
      ? { result: 'retry', why: 'busy', afterMs: CLAIM_STALE_MS }
      : { result: 'already', state: claim.existing.state };
  }

  const settle = (patch: Partial<XertDelivery>) => deps.store.updateDelivery(guard, req.workoutId, { ...patch, updatedAt: deps.now() });

  let tokens: XertTokenSet;
  try {
    tokens = JSON.parse(await deps.crypter.decrypt(uid, conn.tokens!)) as XertTokenSet;
    if (deps.now() >= tokens.expiresAtMs - REFRESH_MARGIN_MS) {
      tokens = await refreshAndPersist(deps, guard, uid, tokens);
    }
  } catch (err) {
    await deps.store.releaseDelivery(guard, req.workoutId).catch(() => false);
    return failedBeforeSending(deps, guard, uid, err);
  }

  const handedAt = deps.now();
  const externalId = `krok-${req.workoutId}`;
  let uploadRes: XertUploadStatus;
  try {
    uploadRes = await deps.client.uploadFit(tokens.accessToken, req.fit, { externalId, name: target.actName });
  } catch (err) {
    if (err instanceof XertError && err.code === 'unauthorized') {
      // Xert rejected the access token before accepting the file: refresh once, then retry upload.
      try {
        tokens = await refreshAndPersist(deps, guard, uid, tokens);
      } catch (refreshErr) {
        await deps.store.releaseDelivery(guard, req.workoutId).catch(() => false);
        return failedBeforeSending(deps, guard, uid, refreshErr);
      }
      try {
        uploadRes = await deps.client.uploadFit(tokens.accessToken, req.fit, { externalId, name: target.actName });
      } catch (retryErr) {
        return handleUploadError(deps, guard, uid, req.workoutId, handedAt, settle, retryErr);
      }
    } else {
      return handleUploadError(deps, guard, uid, req.workoutId, handedAt, settle, err);
    }
  }

  // Poll briefly if Xert hasn't finished processing synchronously.
  const pollAttempts = deps.pollAttempts ?? 4;
  const pollDelayMs = deps.pollDelayMs ?? 2_500;
  const sleep = deps.sleep ?? defaultSleep;
  let finalRes = uploadRes;
  for (let i = 0; i < pollAttempts && finalRes.status === 'pending'; i++) {
    if (pollDelayMs > 0) await sleep(pollDelayMs);
    try {
      finalRes = await deps.client.uploadStatus(tokens.accessToken, finalRes.path);
    } catch {
      break;
    }
  }

  const state: DeliveryState =
    finalRes.status === 'completed' ? 'processed'
      : finalRes.status === 'duplicate' ? 'duplicate'
        : finalRes.status === 'failed' ? 'failed'
          : 'delivery_unknown';
  await settle({ state, reason: finalRes.status === 'failed' ? (finalRes.reason ?? 'failed') : null, handedAt, activityPath: finalRes.path });
  log.info('xert upload', { uid, state });
  return { result: 'sent', state };
}

async function handleUploadError(
  deps: XertUploadDeps,
  guard: XertGuard,
  uid: string,
  workoutId: string,
  handedAt: number,
  settle: (patch: Partial<XertDelivery>) => Promise<boolean>,
  err: unknown,
): Promise<XertAnswer> {
  const code = err instanceof XertError ? err.code : 'internal';
  if (code === 'unauthorized' || code === 'forbidden' || code === 'rate_limited' || code === 'conflict') {
    await deps.store.releaseDelivery(guard, workoutId).catch(() => false);
    if (code === 'conflict') return { result: 'retry', why: 'busy', afterMs: 60_000 };
    return failedBeforeSending(deps, guard, uid, err);
  }
  if (code === 'rejected') {
    await settle({ state: 'failed', reason: 'rejected', handedAt });
    log.info('xert upload', { uid, state: 'failed' });
    return { result: 'sent', state: 'failed' };
  }
  await settle({ state: 'delivery_unknown', reason: 'timeout', handedAt });
  log.warn('xert problem', { uid, job: 'xertUpload', check: 'delivery_unknown', code });
  return { result: 'sent', state: 'delivery_unknown' };
}

async function refreshAndPersist(deps: XertUploadDeps, guard: XertGuard, uid: string, tokens: XertTokenSet): Promise<XertTokenSet> {
  const secret = await deps.clientSecret();
  const next = await deps.client.refreshToken({
    clientId: deps.clientId,
    clientSecret: secret,
    refreshToken: tokens.refreshToken,
    now: deps.now(),
  });
  const encrypted = await deps.crypter.encrypt(uid, JSON.stringify(next));
  await deps.store.update(guard, { tokens: encrypted, updatedAt: deps.now() });
  return next;
}

async function failedBeforeSending(deps: XertUploadDeps, guard: XertGuard, uid: string, err: unknown): Promise<XertAnswer> {
  const code = err instanceof XertError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
  if (code === 'unauthorized' || code === 'forbidden') {
    await deps.store.update(guard, { status: 'reconnect', errorCode: code, updatedAt: deps.now() }).catch(() => false);
    log.info('xert upload failed', { uid, code });
    return { result: 'reconnect' };
  }
  if (code === 'rate_limited') {
    const after = err instanceof XertError && err.retryAfterMs ? err.retryAfterMs : 15 * 60_000;
    return { result: 'retry', why: 'rate_limited', afterMs: after };
  }
  if (code === 'changed' || code === 'crypto' || code === 'internal') {
    log.warn('xert problem', { uid, job: 'xertUpload', check: code });
  }
  return { result: 'retry', why: 'xert_unavailable', afterMs: 10 * 60_000 };
}
