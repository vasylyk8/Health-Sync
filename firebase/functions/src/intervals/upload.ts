/**
 * Sending workouts to Intervals.icu (docs/INTERVALS.md, plan docs/integrations/plans/intervals-icu.md).
 *
 * The phone builds the FIT file (the same encoder as for Strava) and hands it here with the workout id. The server
 * decides from its own synced copy of the workout whether it may go, checks the file describes that workout, claims it
 * (one send at a time), asks Intervals.icu whether it already has the session (from the watch, Strava, another app or
 * KROK earlier), and only then uploads it with external_id "krok-<workoutId>". Runs as the Intervals.icu identity, the
 * only one that can decrypt tokens.
 *
 * Nothing Intervals.icu returns is stored except the new activity's id and KROK's own delivery state; nothing of it is
 * logged or reaches the AI tools.
 */
import { AccountError } from '../account.js';
import type { Crypter } from '../finalsurge/crypto.js';
import type { SyncGuard } from '../finalsurge/store.js';
import { classifySource } from '../strava/classify.js';
import { checkFit, fitSport } from '../strava/fit.js';
import { RECENT_DAYS, RECENT_MAX } from '../strava/store.js';
import { parseUploadRequest, type WorkoutFacts, type WorkoutLookup } from '../strava/upload.js';
import { IntervalsError, type ExistingActivity, type IntervalsClient } from './client.js';
import { canSend, DEFAULT_SEND, type DeliveryState, type IcuDelivery, type IntervalsConnection, type IntervalsStore, type SendSettings } from './store.js';
import { log } from '../log.js';

export { RECENT_DAYS, RECENT_MAX };
const DAY = 86_400_000;
/** A claim older than this was left by a function that stopped; the duplicate check makes taking it over safe. */
export const CLAIM_STALE_MS = 10 * 60_000;
/** A placeholder without a length (Strava's stubs) is the same session when it starts this close. */
export const STUB_START_MS = 2 * 60_000;
/** Warn (intervals problem) when less than this share of the app's daily allowance is left. */
export const RATE_WARN_LEFT = 0.3;
/** States "Sync again" may replace. Never a claim in flight. */
export const AGAIN_STATES: ReadonlySet<DeliveryState> = new Set(['processed', 'duplicate', 'already_there', 'failed', 'delivery_unknown']);
/** States a fresh automatic send may replace: a lost answer is re-checked (the duplicate check finds it if it arrived). */
const RETRY_STATES: ReadonlySet<DeliveryState> = new Set(['delivery_unknown']);
const MAX_TYPES = 120;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

export type SkipWhy = 'before_connect' | 'type_not_selected' | 'too_old' | 'strava_origin' | 'manual_entry' | 'unknown_source' | 'unsupported_type' | 'file_rejected';

export type IcuDecision = { send: true; indoor: boolean } | { send: false; why: Exclude<SkipWhy, 'unsupported_type' | 'file_rejected'> };

const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

/** The send rules, from the server's own copy of the workout (the phone applies the same ones first). */
export function decideIcu(target: WorkoutFacts, conn: Pick<IntervalsConnection, 'connectedAt'>, send: SendSettings, by: { manual: boolean; now: number }): IcuDecision {
  const source = classifySource(target.bid, target.metadata);
  // Strava's own copies stay Strava's (and reach Intervals.icu through Strava if the person links them there).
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

/** Offset of a time zone from UTC at a moment, ms (0 when the zone is unknown). */
export function tzOffsetMs(tz: string | null | undefined, at: number): number {
  if (!tz) return 0;
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(at)).map((p) => [p.type, p.value]));
    const asUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
    return asUtc - Math.floor(at / 1000) * 1000;
  } catch { return 0; }
}

/**
 * Does Intervals.icu already have this session? Yes when an activity is KROK's own copy of this workout, overlaps it by
 * more than half of the shorter of the two, or (a placeholder without a length) starts within two minutes of it.
 */
export function alreadyThere(target: WorkoutFacts, existing: ExistingActivity[]): boolean {
  const own = `krok-${target.id}`.toUpperCase();
  const off = tzOffsetMs(target.tz, target.s);
  for (const a of existing) {
    if (a.externalId && a.externalId.toUpperCase() === own) return true;
    let start = a.startMs;
    if (start === null && a.startLocal && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(a.startLocal)) start = Date.parse(`${a.startLocal.slice(0, 19)}Z`) - off;
    if (start === null || !Number.isFinite(start)) continue;
    if (a.elapsedS === null) {
      if (Math.abs(start - target.s) <= STUB_START_MS) return true;
      continue;
    }
    const end = start + a.elapsedS * 1000;
    const overlap = Math.min(end, target.e) - Math.max(start, target.s);
    if (overlap > 0.5 * Math.min(end - start, target.e - target.s)) return true;
  }
  return false;
}

export function parseSendSettings(value: unknown): SendSettings {
  const bad = (m: string) => new AccountError('invalid-argument', m);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad('Expected an object.');
  const v = value as Record<string, unknown>;
  const mode = v.mode ?? DEFAULT_SEND.mode;
  if (mode !== 'all' && mode !== 'types') throw bad('mode must be "all" or "types".');
  const types = v.types ?? [];
  if (!Array.isArray(types) || types.length > MAX_TYPES || !types.every((t) => typeof t === 'string' && t.length >= 1 && t.length <= 80 && !CONTROL.test(t))) {
    throw bad('types must be a list of workout type names.');
  }
  return { mode, types: [...new Set(types as string[])].sort() };
}

/** What the phone is told. `retry` = try again later; anything else is final for this workout (until "Sync again"). */
export type IcuAnswer =
  | { result: 'sent'; state: DeliveryState }
  | { result: 'already'; state: DeliveryState }
  | { result: 'skipped'; why: SkipWhy }
  | { result: 'retry'; why: 'not_synced_yet' | 'rate_limited' | 'intervals_unavailable' | 'busy'; afterMs: number }
  | { result: 'reconnect' }
  | { result: 'not_allowed' }
  | { result: 'disconnected' };

export interface IcuUploadDeps {
  store: IntervalsStore;
  crypter: Crypter;
  client: IntervalsClient;
  lookup: WorkoutLookup;
  now: () => number;
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function relayIntervalsUpload(deps: IcuUploadDeps, uid: string, value: unknown): Promise<IcuAnswer> {
  // Same request as Strava's, with the Intervals.icu connection version in place of Strava's connGen.
  const v = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const req = parseUploadRequest({ ...v, connGen: v.connVersion });
  const cur = await deps.store.current(uid);
  if (!cur || cur.conn.status === 'disconnecting' || cur.conn.connVersion !== req.connGen || !cur.conn.token) return { result: 'disconnected' };
  const { guard, conn } = cur;
  if (conn.status === 'reconnect') return { result: 'reconnect' };
  if (!canSend(conn)) return { result: 'not_allowed' };

  const existing = await deps.store.getDelivery(uid, req.workoutId);
  if (existing && existing.athleteId === conn.athleteId && !(req.again ? AGAIN_STATES : RETRY_STATES).has(existing.state)
    && !(existing.state === 'claimed' && deps.now() - existing.claimedAt > CLAIM_STALE_MS)) {
    return existing.state === 'claimed' ? { result: 'retry', why: 'busy', afterMs: CLAIM_STALE_MS } : { result: 'already', state: existing.state };
  }

  const found = await deps.lookup.find(uid, req.workoutId, req.startHint);
  if (!found) return { result: 'retry', why: 'not_synced_yet', afterMs: 5 * 60_000 };
  const target = found.target;
  const decision = decideIcu(target, conn, conn.send ?? DEFAULT_SEND, { manual: req.manual, now: deps.now() });
  if (!decision.send) {
    log.info('intervals upload skipped', { uid, why: decision.why });
    return { result: 'skipped', why: decision.why };
  }
  if (!fitSport(target.actName, decision.indoor)) return { result: 'skipped', why: 'unsupported_type' };
  const fitCheck = checkFit(req.fit, { startMs: target.s, endMs: target.e, actName: target.actName, indoor: decision.indoor, distanceM: target.distM ?? null });
  if (!fitCheck.ok) {
    log.warn('intervals problem', { uid, job: 'intervalsUpload', check: 'fit_rejected', note: fitCheck.problem });
    return { result: 'skipped', why: 'file_rejected' };
  }

  const claimedAt = deps.now();
  const record: IcuDelivery = { workoutId: req.workoutId, connVersion: guard.connVersion, athleteId: conn.athleteId, state: 'claimed', reason: null, claimedAt, handedAt: null, activityId: null, updatedAt: claimedAt };
  const claim = await deps.store.claimDelivery(guard, record, req.again ? AGAIN_STATES : RETRY_STATES, CLAIM_STALE_MS);
  if (!claim) return { result: 'disconnected' };
  if (!claim.claimed) return claim.existing.state === 'claimed' ? { result: 'retry', why: 'busy', afterMs: CLAIM_STALE_MS } : { result: 'already', state: claim.existing.state };

  const settle = (patch: Partial<IcuDelivery>) => deps.store.updateDelivery(guard, req.workoutId, { ...patch, updatedAt: deps.now() });
  const client = deps.client;
  let token: string;
  try {
    token = await deps.crypter.decrypt(uid, conn.token!);
    // Before anything leaves KROK: does Intervals.icu already have this session?
    const around = await client.activitiesAround(token, isoDay(target.s - DAY), isoDay(target.e + DAY));
    if (alreadyThere(target, around)) {
      await settle({ state: 'already_there', reason: null });
      log.info('intervals upload', { uid, state: 'already_there' });
      return { result: 'sent', state: 'already_there' };
    }
  } catch (err) {
    // Nothing was sent: free the claim so the phone tries again later.
    await settle({ state: 'delivery_unknown', reason: 'not_sent' }).catch(() => false);
    return failedBeforeSending(deps, guard, uid, err);
  } finally {
    warnRate(uid, client);
  }

  const handedAt = deps.now();
  try {
    const r = await client.uploadActivity(token, req.fit, { externalId: `krok-${req.workoutId}` });
    const state: DeliveryState = r.created ? 'processed' : 'duplicate';
    await settle({ state, reason: null, handedAt, activityId: r.activityId });
    log.info('intervals upload', { uid, state });
    return { result: 'sent', state };
  } catch (err) {
    const code = err instanceof IntervalsError ? err.code : 'internal';
    if (code === 'unauthorized' || code === 'forbidden' || code === 'rate_limited') {
      // Refused before Intervals.icu took the file: safe to try again.
      await settle({ state: 'delivery_unknown', reason: 'not_sent' }).catch(() => false);
      return failedBeforeSending(deps, guard, uid, err);
    }
    if (code === 'rejected') {
      await settle({ state: 'failed', reason: 'rejected', handedAt });
      log.info('intervals upload', { uid, state: 'failed', note: err instanceof IntervalsError ? err.detail : undefined });
      return { result: 'sent', state: 'failed' };
    }
    // No answer or a server error: Intervals.icu may have it. The next try runs the duplicate check first.
    await settle({ state: 'delivery_unknown', reason: 'timeout', handedAt });
    log.warn('intervals problem', { uid, job: 'intervalsUpload', check: 'delivery_unknown', code });
    return { result: 'sent', state: 'delivery_unknown' };
  } finally {
    warnRate(uid, client);
  }
}

function warnRate(uid: string, client: IntervalsClient) {
  if (client.dailyLeft !== null && client.dailyLeft < RATE_WARN_LEFT) {
    log.warn('intervals problem', { uid, job: 'intervalsUpload', check: 'rate_usage', count: Math.round((1 - client.dailyLeft) * 100) });
  }
}

async function failedBeforeSending(deps: IcuUploadDeps, guard: SyncGuard, uid: string, err: unknown): Promise<IcuAnswer> {
  const code = err instanceof IntervalsError ? err.code : (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal';
  if (code === 'unauthorized' || code === 'forbidden') {
    // Revoked at Intervals.icu, or ACTIVITY:WRITE taken away: the person signs in again.
    await deps.store.update(guard, { status: 'reconnect', errorCode: code }).catch(() => false);
    log.info('intervals upload failed', { uid, code });
    return { result: 'reconnect' };
  }
  if (code === 'rate_limited') {
    const after = err instanceof IntervalsError && err.retryAfterMs ? err.retryAfterMs : 15 * 60_000;
    log.info('intervals upload deferred', { uid, code });
    return { result: 'retry', why: 'rate_limited', afterMs: after };
  }
  if (code === 'changed' || code === 'crypto' || code === 'internal') {
    log.warn('intervals problem', { uid, job: 'intervalsUpload', check: code, note: err instanceof IntervalsError ? err.detail : undefined });
  } else {
    log.info('intervals upload deferred', { uid, code });
  }
  return { result: 'retry', why: 'intervals_unavailable', afterMs: 10 * 60_000 };
}
