/**
 * Sending completed Apple Health workouts to Ride with GPS as FIT files (docs/integrations/plans/ride-with-gps.md).
 *
 * Reuses KROK's FIT verification (`checkFit`, `fitSport`, `classifySource`), claims each workout atomically,
 * uploads via `POST /api/v1/trips.json`, polls `GET /api/v1/tasks/{id}.json` briefly, and persists delivery state.
 * Never auto-resends `delivery_unknown`.
 */
import type { Crypter } from '../finalsurge/crypto.js';
import { classifySource } from '../strava/classify.js';
import { checkFit, fitSport } from '../strava/fit.js';
import { RECENT_DAYS } from '../strava/store.js';
import { parseUploadRequest, type WorkoutFacts, type WorkoutLookup } from '../strava/upload.js';
import { log } from '../log.js';
import { RwgpsError, type RwgpsClient, type RwgpsTaskStatus, type RwgpsTokenSet } from './client.js';
import { DEFAULT_SEND, type DeliveryState, type RwgpsConnection, type RwgpsDelivery, type RwgpsGuard, type RwgpsStore, type SendSettings } from './store.js';

const DAY = 86_400_000;
export const CLAIM_STALE_MS = 10 * 60_000;
export const AGAIN_STATES: ReadonlySet<DeliveryState> = new Set(['processed', 'duplicate', 'already_there', 'failed', 'delivery_unknown']);
/** Never auto-resend delivery_unknown; user can explicitly tap "Sync again" via AGAIN_STATES. */
const RETRY_STATES: ReadonlySet<DeliveryState> = new Set();

export type SkipWhy = 'before_connect' | 'type_not_selected' | 'too_old' | 'strava_origin' | 'manual_entry' | 'unknown_source' | 'unsupported_type' | 'file_rejected';

export type RwgpsDecision = { send: true; indoor: boolean } | { send: false; why: Exclude<SkipWhy, 'unsupported_type' | 'file_rejected'> };

const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

export function decideRwgps(target: WorkoutFacts, conn: Pick<RwgpsConnection, 'connectedAt'>, send: SendSettings, by: { manual: boolean; now: number }): RwgpsDecision {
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

export type RwgpsAnswer =
  | { result: 'sent'; state: DeliveryState }
  | { result: 'already'; state: DeliveryState }
  | { result: 'skipped'; why: SkipWhy }
  | { result: 'retry'; why: 'not_synced_yet' | 'rate_limited' | 'rwgps_unavailable' | 'busy'; afterMs: number }
  | { result: 'reconnect' }
  | { result: 'disconnected' };

export interface RwgpsUploadDeps {
  store: RwgpsStore;
  crypter: Crypter;
  client: RwgpsClient;
  lookup: WorkoutLookup;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollAttempts?: number;
  pollDelayMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function relayRwgpsUpload(deps: RwgpsUploadDeps, uid: string, value: unknown): Promise<RwgpsAnswer> {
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
  const decision = decideRwgps(target, conn, conn.send ?? DEFAULT_SEND, { manual: req.manual, now: deps.now() });
  if (!decision.send) {
    log.info('rwgps upload skipped', { uid, why: decision.why });
    return { result: 'skipped', why: decision.why };
  }
  if (!fitSport(target.actName, decision.indoor)) return { result: 'skipped', why: 'unsupported_type' };
  const fitCheck = checkFit(req.fit, { startMs: target.s, endMs: target.e, actName: target.actName, indoor: decision.indoor, distanceM: target.distM ?? null });
  if (!fitCheck.ok) {
    log.warn('rwgps problem', { uid, job: 'rwgpsUpload', check: 'fit_rejected', note: fitCheck.problem });
    return { result: 'skipped', why: 'file_rejected' };
  }

  const claimedAt = deps.now();
  const record: RwgpsDelivery = {
    workoutId: req.workoutId,
    connVersion: guard.connVersion,
    state: 'claimed',
    reason: null,
    claimedAt,
    handedAt: null,
    tripId: null,
    updatedAt: claimedAt,
  };
  const claim = await deps.store.claimDelivery(guard, record, req.again ? AGAIN_STATES : RETRY_STATES, CLAIM_STALE_MS);
  if (!claim) return { result: 'disconnected' };
  if (!claim.claimed) {
    return claim.existing.state === 'claimed'
      ? { result: 'retry', why: 'busy', afterMs: CLAIM_STALE_MS }
      : { result: 'already', state: claim.existing.state };
  }

  const settle = (patch: Partial<RwgpsDelivery>) => deps.store.updateDelivery(guard, req.workoutId, { ...patch, updatedAt: deps.now() });

  let tokens: RwgpsTokenSet;
  try {
    tokens = JSON.parse(await deps.crypter.decrypt(uid, conn.tokens!)) as RwgpsTokenSet;
  } catch (err) {
    await deps.store.releaseDelivery(guard, req.workoutId).catch(() => false);
    return failedBeforeSending(deps, guard, uid, err);
  }

  const handedAt = deps.now();
  let task: RwgpsTaskStatus;
  try {
    task = await deps.client.uploadTrip(tokens.accessToken, req.fit, {
      filename: `krok-${req.workoutId}.fit`,
      name: target.actName,
    });
  } catch (err) {
    const code = err instanceof RwgpsError ? err.code : 'internal';
    if (code === 'unauthorized' || code === 'forbidden' || code === 'rate_limited') {
      await deps.store.releaseDelivery(guard, req.workoutId).catch(() => false);
      return failedBeforeSending(deps, guard, uid, err);
    }
    if (code === 'rejected') {
      await settle({ state: 'failed', reason: 'rejected', handedAt });
      log.info('rwgps upload', { uid, state: 'failed' });
      return { result: 'sent', state: 'failed' };
    }
    await settle({ state: 'delivery_unknown', reason: 'timeout', handedAt });
    log.warn('rwgps problem', { uid, job: 'rwgpsUpload', check: 'delivery_unknown', code });
    return { result: 'sent', state: 'delivery_unknown' };
  }

  // Persist delivery_unknown immediately once Ride with GPS accepts the upload (HTTP 202),
  // so a timeout or crash during polling can never leave the workout in reclaimable 'claimed' state.
  await settle({ state: 'delivery_unknown', reason: null, handedAt, tripId: task.tripId });

  const pollAttempts = deps.pollAttempts ?? 4;
  const pollDelayMs = deps.pollDelayMs ?? 2_500;
  const pollDeadline = deps.now() + 15_000;
  const sleep = deps.sleep ?? defaultSleep;
  let finalTask = task;
  for (let i = 0; i < pollAttempts && finalTask.status === 'pending' && deps.now() < pollDeadline; i++) {
    if (pollDelayMs > 0) await sleep(pollDelayMs);
    if (deps.now() >= pollDeadline) break;
    try {
      finalTask = await deps.client.taskStatus(tokens.accessToken, finalTask.id);
    } catch {
      break;
    }
  }

  let state: DeliveryState;
  let reason: string | null = null;
  if (finalTask.status !== 'completed') {
    state = 'delivery_unknown';
  } else if (finalTask.tripId !== null) {
    state = 'processed';
  } else if (finalTask.duplicate) {
    state = 'duplicate';
  } else {
    state = 'failed';
    reason = finalTask.errorCode ?? 'failed';
  }

  await settle({ state, reason, handedAt, tripId: finalTask.tripId });
  log.info('rwgps upload', { uid, state });
  return { result: 'sent', state };
}

async function failedBeforeSending(deps: RwgpsUploadDeps, guard: RwgpsGuard, uid: string, err: unknown): Promise<RwgpsAnswer> {
  const code = err instanceof RwgpsError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
  if (code === 'unauthorized' || code === 'forbidden') {
    await deps.store.update(guard, { status: 'reconnect', errorCode: code, updatedAt: deps.now() }).catch(() => false);
    log.info('rwgps upload failed', { uid, code });
    return { result: 'reconnect' };
  }
  if (code === 'rate_limited') {
    const after = err instanceof RwgpsError && err.retryAfterMs ? err.retryAfterMs : 15 * 60_000;
    return { result: 'retry', why: 'rate_limited', afterMs: after };
  }
  if (code === 'changed' || code === 'crypto' || code === 'internal') {
    log.warn('rwgps problem', { uid, job: 'rwgpsUpload', check: code });
  }
  return { result: 'retry', why: 'rwgps_unavailable', afterMs: 10 * 60_000 };
}
