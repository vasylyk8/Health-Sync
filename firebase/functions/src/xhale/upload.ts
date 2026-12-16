/**
 * Sending completed Apple Health workouts to Train xHale as FIT files (docs/integrations/plans/xhale.md).
 *
 * Train xHale natively detects identical files on POST /api/uploads/ (201 = created, 200 = identical already uploaded),
 * verifies tokens with a serialized refresh lease, and never auto-resends delivery_unknown.
 */
import type { Crypter } from '../finalsurge/crypto.js';
import { log } from '../log.js';
import { classifySource } from '../strava/classify.js';
import { checkFit, fitSport } from '../strava/fit.js';
import { RECENT_DAYS } from '../strava/store.js';
import { parseUploadRequest, type WorkoutFacts, type WorkoutLookup } from '../strava/upload.js';
import { XhaleError, type XhaleClient, type XhaleTokenSet } from './client.js';
import { DEFAULT_SEND, type DeliveryState, type SendSettings, type XhaleConnection, type XhaleDelivery, type XhaleGuard, type XhaleStore } from './store.js';

const DAY = 86_400_000;
const REFRESH_MARGIN_MS = 5 * 60_000;
const REFRESH_LEASE_MS = 90_000;
export const CLAIM_STALE_MS = 10 * 60_000;
export const AGAIN_STATES: ReadonlySet<DeliveryState> = new Set(['processed', 'duplicate', 'already_there', 'failed', 'delivery_unknown']);
const RETRY_STATES: ReadonlySet<DeliveryState> = new Set();

export type SkipWhy = 'before_connect' | 'type_not_selected' | 'too_old' | 'strava_origin' | 'manual_entry' | 'unknown_source' | 'unsupported_type' | 'file_rejected';

export type XhaleDecision = { send: true; indoor: boolean } | { send: false; why: Exclude<SkipWhy, 'unsupported_type' | 'file_rejected'> };

const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

export function decideXhale(target: WorkoutFacts, conn: Pick<XhaleConnection, 'connectedAt'>, send: SendSettings, by: { manual: boolean; now: number }): XhaleDecision {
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

export type XhaleAnswer =
  | { result: 'sent'; state: DeliveryState }
  | { result: 'already'; state: DeliveryState }
  | { result: 'skipped'; why: SkipWhy }
  | { result: 'retry'; why: 'not_synced_yet' | 'rate_limited' | 'xhale_unavailable' | 'busy'; afterMs: number }
  | { result: 'reconnect' }
  | { result: 'disconnected' };

export interface XhaleUploadDeps {
  store: XhaleStore;
  crypter: Crypter;
  client: XhaleClient;
  clientId: string;
  clientSecret: () => Promise<string>;
  lookup: WorkoutLookup;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
class RefreshBusyError extends Error {}

export async function relayXhaleUpload(deps: XhaleUploadDeps, uid: string, value: unknown): Promise<XhaleAnswer> {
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
  const decision = decideXhale(target, conn, conn.send ?? DEFAULT_SEND, { manual: req.manual, now: deps.now() });
  if (!decision.send) {
    log.info('xhale upload skipped', { uid, why: decision.why });
    return { result: 'skipped', why: decision.why };
  }
  if (!fitSport(target.actName, decision.indoor)) return { result: 'skipped', why: 'unsupported_type' };
  const fitCheck = checkFit(req.fit, { startMs: target.s, endMs: target.e, actName: target.actName, indoor: decision.indoor, distanceM: target.distM ?? null });
  if (!fitCheck.ok) {
    log.warn('xhale problem', { uid, job: 'xhaleUpload', check: 'fit_rejected', note: fitCheck.problem });
    return { result: 'skipped', why: 'file_rejected' };
  }

  const claimedAt = deps.now();
  const record: XhaleDelivery = {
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

  const settle = (patch: Partial<XhaleDelivery>) => deps.store.updateDelivery(guard, req.workoutId, { ...patch, updatedAt: deps.now() });

  let encryptedTokens = initialTokens;
  let tokens: XhaleTokenSet;
  try {
    tokens = JSON.parse(await deps.crypter.decrypt(uid, encryptedTokens)) as XhaleTokenSet;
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
  let outcome: { kind: 'processed' | 'duplicate'; remoteId?: string };
  try {
    outcome = await deps.client.uploadFit(tokens.accessToken, req.fit, filename);
  } catch (err) {
    if (err instanceof XhaleError && err.code === 'unauthorized') {
      try {
        const refreshed = await refreshSerialized(deps, guard, uid, encryptedTokens);
        encryptedTokens = refreshed.encrypted;
        tokens = refreshed.tokens;
      } catch (refreshErr) {
        await deps.store.releaseDelivery(guard, req.workoutId).catch(() => false);
        return failedBeforeSending(deps, guard, uid, refreshErr, encryptedTokens);
      }
      try {
        outcome = await deps.client.uploadFit(tokens.accessToken, req.fit, filename);
      } catch (retryErr) {
        return handleUploadError(deps, guard, uid, req.workoutId, handedAt, settle, retryErr, encryptedTokens);
      }
    } else {
      return handleUploadError(deps, guard, uid, req.workoutId, handedAt, settle, err, encryptedTokens);
    }
  }

  await settle({ state: outcome.kind, reason: null, handedAt });
  log.info('xhale upload', { uid, state: outcome.kind });
  return { result: 'sent', state: outcome.kind };
}

async function handleUploadError(
  deps: XhaleUploadDeps,
  guard: XhaleGuard,
  uid: string,
  workoutId: string,
  handedAt: number,
  settle: (patch: Partial<XhaleDelivery>) => Promise<boolean>,
  err: unknown,
  expectedCiphertext: string,
): Promise<XhaleAnswer> {
  const code = err instanceof XhaleError ? err.code : 'internal';
  if (code === 'unauthorized' || code === 'forbidden' || code === 'rate_limited') {
    await deps.store.releaseDelivery(guard, workoutId).catch(() => false);
    return failedBeforeSending(deps, guard, uid, err, expectedCiphertext);
  }
  if (code === 'rejected') {
    await settle({ state: 'failed', reason: 'rejected', handedAt });
    log.info('xhale upload', { uid, state: 'failed' });
    return { result: 'sent', state: 'failed' };
  }
  await settle({ state: 'delivery_unknown', reason: 'timeout', handedAt });
  log.warn('xhale problem', { uid, job: 'xhaleUpload', check: 'delivery_unknown', code });
  return { result: 'sent', state: 'delivery_unknown' };
}

async function refreshSerialized(
  deps: XhaleUploadDeps,
  guard: XhaleGuard,
  uid: string,
  expectedCiphertext: string,
): Promise<{ encrypted: string; tokens: XhaleTokenSet }> {
  const sleep = deps.sleep ?? defaultSleep;
  let currentCiphertext = expectedCiphertext;
  for (let attempt = 0; attempt < 10; attempt++) {
    const claim = await deps.store.claimRefresh(guard, currentCiphertext, deps.now(), REFRESH_LEASE_MS);
    if (claim.state === 'gone') throw new XhaleError('unauthorized', 'Xhale connection changed during refresh.');
    if (claim.state === 'refreshed') {
      const tokens = JSON.parse(await deps.crypter.decrypt(uid, claim.tokens)) as XhaleTokenSet;
      if (deps.now() < tokens.expiresAtMs - REFRESH_MARGIN_MS) {
        return { encrypted: claim.tokens, tokens };
      }
      currentCiphertext = claim.tokens;
      continue;
    }
    if (claim.state === 'claimed') {
      const current = JSON.parse(await deps.crypter.decrypt(uid, currentCiphertext)) as XhaleTokenSet;
      try {
        const secret = await deps.clientSecret();
        const next = await deps.client.refreshToken({
          clientId: deps.clientId,
          clientSecret: secret,
          refreshToken: current.refreshToken,
          now: deps.now(),
        });
        const encrypted = await deps.crypter.encrypt(uid, JSON.stringify(next));
        await deps.store.update(guard, { tokens: encrypted, refreshLeaseUntil: 0, updatedAt: deps.now() }, currentCiphertext);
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
  deps: XhaleUploadDeps,
  guard: XhaleGuard,
  uid: string,
  err: unknown,
  expectedCiphertext: string,
): Promise<XhaleAnswer> {
  if (err instanceof RefreshBusyError) {
    return { result: 'retry', why: 'busy', afterMs: 60_000 };
  }
  const code = err instanceof XhaleError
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
    log.info('xhale upload failed', { uid, code });
    return { result: 'reconnect' };
  }
  if (code === 'rate_limited') {
    const after = err instanceof XhaleError && err.retryAfterMs ? err.retryAfterMs : 15 * 60_000;
    return { result: 'retry', why: 'rate_limited', afterMs: after };
  }
  if (code === 'changed' || code === 'crypto' || code === 'internal') {
    log.warn('xhale problem', { uid, job: 'xhaleUpload', check: code });
  }
  return { result: 'retry', why: 'xhale_unavailable', afterMs: 10 * 60_000 };
}
