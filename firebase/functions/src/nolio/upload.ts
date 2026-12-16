/**
 * Sending completed Apple Health workouts to Nolio as FIT files via API v2 (docs/integrations/plans/nolio.md).
 *
 * Reuses KROK's FIT verification (`checkFit`, `fitSport`, `classifySource`), claims each workout atomically,
 * serializes token refresh (Nolio v2 rotates refresh tokens with no grace period), checks Nolio's realized
 * trainings & competitions for overlapping sessions before uploading (v2 has no `id_partner` dedupe), and
 * imports via `POST /api/v2/real/trainings/import/`. Never auto-resends `delivery_unknown`.
 */
import type { Crypter } from '../finalsurge/crypto.js';
import { STUB_START_MS, tzOffsetMs } from '../intervals/upload.js';
import { classifySource } from '../strava/classify.js';
import { checkFit, fitSport } from '../strava/fit.js';
import { RECENT_DAYS } from '../strava/store.js';
import { parseUploadRequest, type WorkoutFacts, type WorkoutLookup } from '../strava/upload.js';
import { log } from '../log.js';
import { NolioError, type NolioClient, type NolioExistingEvent, type NolioTokenSet } from './client.js';
import { DEFAULT_SEND, type DeliveryState, type NolioConnection, type NolioDelivery, type NolioGuard, type NolioStore, type SendSettings } from './store.js';

const DAY = 86_400_000;
const REFRESH_MARGIN_MS = 5 * 60_000;
const REFRESH_LEASE_MS = 90_000;
export const CLAIM_STALE_MS = 10 * 60_000;
export const AGAIN_STATES: ReadonlySet<DeliveryState> = new Set(['processed', 'duplicate', 'already_there', 'failed', 'delivery_unknown']);
/** Never auto-resend delivery_unknown; user can explicitly tap "Sync again" via AGAIN_STATES. */
const RETRY_STATES: ReadonlySet<DeliveryState> = new Set();

export type SkipWhy = 'before_connect' | 'type_not_selected' | 'too_old' | 'strava_origin' | 'manual_entry' | 'unknown_source' | 'unsupported_type' | 'file_rejected';

export type NolioDecision = { send: true; indoor: boolean } | { send: false; why: Exclude<SkipWhy, 'unsupported_type' | 'file_rejected'> };

const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function decideNolio(target: WorkoutFacts, conn: Pick<NolioConnection, 'connectedAt'>, send: SendSettings, by: { manual: boolean; now: number }): NolioDecision {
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

/**
 * Does Nolio already have this session? True when any realized training or competition starts within 2 minutes
 * (when duration is missing) or overlaps the workout by more than half of the shorter duration.
 */
export function alreadyOnNolio(target: WorkoutFacts, existing: NolioExistingEvent[]): boolean {
  const off = tzOffsetMs(target.tz, target.s);
  for (const e of existing) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.dateStart) || !e.hourStart || !/^\d{2}:\d{2}(:\d{2})?/.test(e.hourStart)) continue;
    const hms = e.hourStart.length === 5 ? `${e.hourStart}:00` : e.hourStart.slice(0, 8);
    const startMs = Date.parse(`${e.dateStart}T${hms}Z`) - off;
    if (!Number.isFinite(startMs)) continue;
    if (e.durationSec === null || e.durationSec <= 0) {
      if (Math.abs(startMs - target.s) <= STUB_START_MS) return true;
      continue;
    }
    const endMs = startMs + e.durationSec * 1000;
    const overlap = Math.min(endMs, target.e) - Math.max(startMs, target.s);
    if (overlap > 0.5 * Math.min(endMs - startMs, target.e - target.s)) return true;
  }
  return false;
}

export type NolioAnswer =
  | { result: 'sent'; state: DeliveryState }
  | { result: 'already'; state: DeliveryState }
  | { result: 'skipped'; why: SkipWhy }
  | { result: 'retry'; why: 'not_synced_yet' | 'rate_limited' | 'nolio_unavailable' | 'busy'; afterMs: number }
  | { result: 'reconnect' }
  | { result: 'disconnected' };

export interface NolioUploadDeps {
  store: NolioStore;
  crypter: Crypter;
  client: NolioClient;
  clientId: string;
  clientSecret: () => Promise<string>;
  lookup: WorkoutLookup;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
class RefreshBusyError extends Error {}

export async function relayNolioUpload(deps: NolioUploadDeps, uid: string, value: unknown): Promise<NolioAnswer> {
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
  const decision = decideNolio(target, conn, conn.send ?? DEFAULT_SEND, { manual: req.manual, now: deps.now() });
  if (!decision.send) {
    log.info('nolio upload skipped', { uid, why: decision.why });
    return { result: 'skipped', why: decision.why };
  }
  if (!fitSport(target.actName, decision.indoor)) return { result: 'skipped', why: 'unsupported_type' };
  const fitCheck = checkFit(req.fit, { startMs: target.s, endMs: target.e, actName: target.actName, indoor: decision.indoor, distanceM: target.distM ?? null });
  if (!fitCheck.ok) {
    log.warn('nolio problem', { uid, job: 'nolioUpload', check: 'fit_rejected', note: fitCheck.problem });
    return { result: 'skipped', why: 'file_rejected' };
  }

  const claimedAt = deps.now();
  const record: NolioDelivery = {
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

  const settle = (patch: Partial<NolioDelivery>) => deps.store.updateDelivery(guard, req.workoutId, { ...patch, updatedAt: deps.now() });

  let encryptedTokens = conn.tokens!;
  let tokens: NolioTokenSet;
  try {
    tokens = JSON.parse(await deps.crypter.decrypt(uid, encryptedTokens)) as NolioTokenSet;
    if (deps.now() >= tokens.expiresAtMs - REFRESH_MARGIN_MS) {
      const refreshed = await refreshSerialized(deps, guard, uid, encryptedTokens);
      encryptedTokens = refreshed.encrypted;
      tokens = refreshed.tokens;
    }
    const events = await deps.client.listRealizedEvents(tokens.accessToken, isoDay(target.s - DAY), isoDay(target.e + DAY));
    if (alreadyOnNolio(target, events)) {
      await settle({ state: 'already_there', reason: null });
      log.info('nolio upload', { uid, state: 'already_there' });
      return { result: 'sent', state: 'already_there' };
    }
  } catch (err) {
    if (err instanceof NolioError && err.code === 'unauthorized') {
      try {
        const refreshed = await refreshSerialized(deps, guard, uid, encryptedTokens);
        encryptedTokens = refreshed.encrypted;
        tokens = refreshed.tokens;
        const events = await deps.client.listRealizedEvents(tokens.accessToken, isoDay(target.s - DAY), isoDay(target.e + DAY));
        if (alreadyOnNolio(target, events)) {
          await settle({ state: 'already_there', reason: null });
          log.info('nolio upload', { uid, state: 'already_there' });
          return { result: 'sent', state: 'already_there' };
        }
      } catch (retryErr) {
        await deps.store.releaseDelivery(guard, req.workoutId).catch(() => false);
        return failedBeforeSending(deps, guard, uid, retryErr, encryptedTokens);
      }
    } else {
      await deps.store.releaseDelivery(guard, req.workoutId).catch(() => false);
      return failedBeforeSending(deps, guard, uid, err, encryptedTokens);
    }
  }

  const handedAt = deps.now();
  try {
    await deps.client.importFit(tokens.accessToken, req.fit, { title: target.actName });
  } catch (err) {
    if (err instanceof NolioError && err.code === 'unauthorized') {
      try {
        const refreshed = await refreshSerialized(deps, guard, uid, encryptedTokens);
        encryptedTokens = refreshed.encrypted;
        tokens = refreshed.tokens;
      } catch (refreshErr) {
        await deps.store.releaseDelivery(guard, req.workoutId).catch(() => false);
        return failedBeforeSending(deps, guard, uid, refreshErr, encryptedTokens);
      }
      try {
        await deps.client.importFit(tokens.accessToken, req.fit, { title: target.actName });
      } catch (retryErr) {
        return handleUploadError(deps, guard, uid, req.workoutId, handedAt, settle, retryErr, encryptedTokens);
      }
    } else {
      return handleUploadError(deps, guard, uid, req.workoutId, handedAt, settle, err, encryptedTokens);
    }
  }

  await settle({ state: 'processed', reason: null, handedAt });
  log.info('nolio upload', { uid, state: 'processed' });
  return { result: 'sent', state: 'processed' };
}

async function handleUploadError(
  deps: NolioUploadDeps,
  guard: NolioGuard,
  uid: string,
  workoutId: string,
  handedAt: number,
  settle: (patch: Partial<NolioDelivery>) => Promise<boolean>,
  err: unknown,
  expectedCiphertext: string,
): Promise<NolioAnswer> {
  const code = err instanceof NolioError ? err.code : 'internal';
  if (code === 'unauthorized' || code === 'forbidden' || code === 'rate_limited') {
    await deps.store.releaseDelivery(guard, workoutId).catch(() => false);
    return failedBeforeSending(deps, guard, uid, err, expectedCiphertext);
  }
  if (code === 'rejected') {
    await settle({ state: 'failed', reason: 'rejected', handedAt });
    log.info('nolio upload', { uid, state: 'failed' });
    return { result: 'sent', state: 'failed' };
  }
  await settle({ state: 'delivery_unknown', reason: 'timeout', handedAt });
  log.warn('nolio problem', { uid, job: 'nolioUpload', check: 'delivery_unknown', code });
  return { result: 'sent', state: 'delivery_unknown' };
}

async function refreshSerialized(
  deps: NolioUploadDeps,
  guard: NolioGuard,
  uid: string,
  expectedCiphertext: string,
): Promise<{ encrypted: string; tokens: NolioTokenSet }> {
  const sleep = deps.sleep ?? defaultSleep;
  let currentCiphertext = expectedCiphertext;
  for (let attempt = 0; attempt < 10; attempt++) {
    const claim = await deps.store.claimRefresh(guard, currentCiphertext, deps.now(), REFRESH_LEASE_MS);
    if (claim.state === 'gone') throw new NolioError('unauthorized', 'Nolio connection changed during refresh.');
    if (claim.state === 'refreshed') {
      const tokens = JSON.parse(await deps.crypter.decrypt(uid, claim.tokens)) as NolioTokenSet;
      if (deps.now() < tokens.expiresAtMs - REFRESH_MARGIN_MS) {
        return { encrypted: claim.tokens, tokens };
      }
      currentCiphertext = claim.tokens;
      continue;
    }
    if (claim.state === 'claimed') {
      const current = JSON.parse(await deps.crypter.decrypt(uid, currentCiphertext)) as NolioTokenSet;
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
  deps: NolioUploadDeps,
  guard: NolioGuard,
  uid: string,
  err: unknown,
  expectedCiphertext: string,
): Promise<NolioAnswer> {
  if (err instanceof RefreshBusyError) {
    return { result: 'retry', why: 'busy', afterMs: 60_000 };
  }
  const code = err instanceof NolioError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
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
    log.info('nolio upload failed', { uid, code });
    return { result: 'reconnect' };
  }
  if (code === 'rate_limited') {
    const after = err instanceof NolioError && err.retryAfterMs ? err.retryAfterMs : 15 * 60_000;
    return { result: 'retry', why: 'rate_limited', afterMs: after };
  }
  if (code === 'changed' || code === 'crypto' || code === 'internal') {
    log.warn('nolio problem', { uid, job: 'nolioUpload', check: code });
  }
  return { result: 'retry', why: 'nolio_unavailable', afterMs: 10 * 60_000 };
}
