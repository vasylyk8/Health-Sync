/**
 * The upload relay (docs/STRAVA.md). The phone builds a FIT file at full resolution and hands it here with the
 * workout id; the server decides from its own copy of the workout whether it may go to Strava, claims it (so nothing
 * is sent twice), sends it, and checks the result. Runs as the Strava identity (the only one that can decrypt tokens).
 *
 * Delivery states: claimed -> posted -> processed | duplicate | failed | delivery_unknown. After 7 days Strava's answer
 * (processed, duplicate, failed) is forgotten and only KROK's own record remains: handed.
 * After the file left KROK, a lost answer is delivery_unknown and is never sent again automatically: Strava may have
 * it, and a second copy would be a duplicate on the athlete's feed. Failures before sending free the claim instead, so
 * the phone tries again later.
 */
import { gunzipSync } from 'node:zlib';
import { AccountError } from '../account.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { classifySource, type SourceClass } from './classify.js';
import { describeWorkout, type PastWorkout } from './describe.js';
import { checkFit, fitSport } from './fit.js';
import { StravaError, type StravaClient, type UploadState } from './client.js';
import { FINAL_STATES, RECENT_DAYS, UPLOAD_ID_MAX_MS, type ConnGuard, type Delivery, type StravaConnection, type StravaSettings, type StravaStore } from './store.js';
import { accessToken, StravaGone } from './tokens.js';
import { log } from '../log.js';

export const MAX_FIT_BYTES = 8 * 1024 * 1024;
const WORKOUT_ID_RE = /^[0-9A-Fa-f-]{36}$/;

/** What the server knows about a workout from the user's synced Apple Health data. */
export interface WorkoutFacts {
  id: string;
  s: number;
  e: number;
  actName: string;
  bid: string | null;
  metadata: Record<string, unknown>;
  /** Apple's total distance in metres, when the workout has one (the file must agree with it). */
  distM?: number | null;
  /** The workout's own time zone (Apple's HKTimeZone), for dates in the KROK line. */
  tz?: string | null;
}

export interface WorkoutLookup {
  /** The workout and the others overlapping its time (±1 hour), or null when it has not synced to the server yet. */
  find(uid: string, workoutId: string, startHint: number): Promise<{ target: WorkoutFacts; neighbours: WorkoutFacts[] } | null>;
  /** The person's earlier workouts (a year), for the title and the KROK line. */
  history?(uid: string, beforeMs: number): Promise<PastWorkout[]>;
}

/** How far back the person may send a workout by hand (as Strava's own Apple Health import). */
export const MANUAL_DAYS = RECENT_DAYS;

export type Decision =
  | { send: true; indoor: boolean; source: SourceClass }
  | { send: false; why: 'before_connect' | 'type_not_selected' | 'strava_origin' | 'manual_entry' | 'unknown_source' | 'overlaps_strava_copy' };

const OVERLAP = 0.5;
const overlaps = (a: WorkoutFacts, b: WorkoutFacts) => Math.min(a.e, b.e) - Math.max(a.s, b.s) > OVERLAP * Math.min(a.e - a.s, b.e - b.s);
const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

/**
 * The push rules, from the server's own copy of the workout (the phone applies the same rules first). A workout the
 * person sends by hand ("Past workouts") may be from before connecting (up to a year old) and of any type.
 */
export function decide(target: WorkoutFacts, neighbours: WorkoutFacts[], conn: Pick<StravaConnection, 'connectedAt'>, settings: StravaSettings,
  by: { manual: boolean; now: number } = { manual: false, now: Date.now() }): Decision {
  const source = classifySource(target.bid, target.metadata);
  if (source === 'stravaOrigin') return { send: false, why: 'strava_origin' };
  if (source === 'manualEntry') return { send: false, why: 'manual_entry' };
  if (by.manual) {
    if (target.e <= by.now - MANUAL_DAYS * 86_400_000) return { send: false, why: 'before_connect' };
  } else {
    if (target.e <= conn.connectedAt) return { send: false, why: 'before_connect' };
    if (settings.mode === 'types' && !settings.types.includes(target.actName)) return { send: false, why: 'type_not_selected' };
  }
  if (source === 'unknown') return { send: false, why: 'unknown_source' };
  for (const n of neighbours) {
    if (n.id === target.id || !overlaps(target, n)) continue;
    const c = classifySource(n.bid, n.metadata);
    // Strava already has this session (Strava wrote its copy to Apple Health).
    if (c === 'stravaOrigin') return { send: false, why: 'overlaps_strava_copy' };
  }
  return { send: true, indoor: truthy(target.metadata.HKIndoorWorkout), source };
}

/**
 * `again`: the person tapped "Sync again" on a workout KROK already handed to Strava (they may have deleted it there).
 * KROK cannot see Strava, so it sends the file once more; if Strava still has it, Strava answers "duplicate" and nothing
 * changes on the athlete's feed.
 */
export interface UploadRequest { workoutId: string; connGen: number; startHint: number; fit: Buffer; manual: boolean; again: boolean }

/** Deliveries "Sync again" may replace: Strava accepted (or already had) the workout. Never one in flight or unclear. */
export const AGAIN_STATES: ReadonlySet<Delivery['state']> = new Set(['processed', 'duplicate', 'handed']);

export function parseUploadRequest(value: unknown): UploadRequest {
  const bad = (m: string) => new AccountError('invalid-argument', m);
  if (typeof value !== 'object' || value === null) throw bad('Expected an object.');
  const v = value as Record<string, unknown>;
  if (typeof v.workoutId !== 'string' || !WORKOUT_ID_RE.test(v.workoutId)) throw bad('workoutId must be a workout UUID.');
  if (typeof v.connGen !== 'number' || !Number.isSafeInteger(v.connGen) || v.connGen < 1) throw bad('connGen is required.');
  if (typeof v.startHint !== 'number' || !Number.isFinite(v.startHint)) throw bad('startHint is required.');
  if (typeof v.fitGzip !== 'string' || v.fitGzip.length > MAX_FIT_BYTES * 1.4) throw bad('fitGzip is missing or too large.');
  if (v.manual !== undefined && typeof v.manual !== 'boolean') throw bad('manual must be true or false.');
  if (v.again !== undefined && typeof v.again !== 'boolean') throw bad('again must be true or false.');
  let fit: Buffer;
  try { fit = gunzipSync(Buffer.from(v.fitGzip, 'base64'), { maxOutputLength: MAX_FIT_BYTES }); } catch { throw bad('fitGzip is not a gzip file of acceptable size.'); }
  // A FIT file: 12- or 14-byte header with ".FIT" at bytes 8-11.
  if (fit.length < 14 || fit.toString('latin1', 8, 12) !== '.FIT') throw bad('The file is not a FIT file.');
  return { workoutId: v.workoutId.toUpperCase(), connGen: v.connGen, startHint: v.startHint, fit, manual: v.manual === true || v.again === true, again: v.again === true };
}

/** What the phone is told. `retry` = try again later; anything else is final for this workout. */
export type UploadAnswer =
  | { result: 'sent'; state: Delivery['state'] }
  | { result: 'already'; state: Delivery['state'] }
  | { result: 'skipped'; why: Exclude<Decision, { send: true }>['why'] | 'unsupported_type' | 'file_rejected' }
  | { result: 'retry'; why: 'not_synced_yet' | 'rate_limited' | 'strava_unavailable' | 'busy'; afterMs: number }
  | { result: 'reconnect' }
  | { result: 'disconnected' };

export interface UploadDeps {
  store: StravaStore;
  crypter: Crypter;
  client: StravaClient;
  lookup: WorkoutLookup;
  /** Queues a later status check (deterministic task name: a second queue of the same upload is a no-op). */
  enqueuePoll: (uid: string, workoutId: string, connGen: number, delaySeconds: number) => Promise<void>;
  userGeneration: (uid: string) => Promise<number | null>;
  /** KROK-owned analytics (no values, no ids beyond the account). */
  record?: (uid: string, name: 'strava_handed_over' | 'strava_pre_submit_failed', fields: Record<string, string>) => Promise<void>;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const latencyBucket = (ms: number) => (ms < 5 * 60_000 ? 'under_5m' : ms < 3_600_000 ? 'under_1h' : ms < 86_400_000 ? 'under_1d' : 'over_1d');

export async function relayUpload(deps: UploadDeps, uid: string, value: unknown): Promise<UploadAnswer> {
  const req = parseUploadRequest(value);
  const conn = await deps.store.getConnection(uid);
  if (!conn || conn.connGen !== req.connGen) return { result: 'disconnected' };
  if (conn.status === 'reconnect') return { result: 'reconnect' };
  const generation = await deps.userGeneration(uid);
  if (generation === null) return { result: 'disconnected' };
  const g: ConnGuard = { uid, generation, connGen: conn.connGen };

  const existing = await deps.store.getDelivery(uid, req.workoutId);
  if (existing && !(req.again && AGAIN_STATES.has(existing.state))) return { result: 'already', state: existing.state };

  const found = await deps.lookup.find(uid, req.workoutId, req.startHint);
  if (!found) return { result: 'retry', why: 'not_synced_yet', afterMs: 5 * 60_000 };
  const decision = decide(found.target, found.neighbours, conn, conn.settings, { manual: req.manual, now: deps.now() });
  if (!decision.send) {
    log.info('strava skipped', { uid, why: decision.why });
    return { result: 'skipped', why: decision.why };
  }

  // Garmin's decoder must read the file, and it must describe this workout (start, length, sport, distance).
  if (!fitSport(found.target.actName, decision.indoor)) return { result: 'skipped', why: 'unsupported_type' };
  const fitCheck = checkFit(req.fit, { startMs: found.target.s, endMs: found.target.e, actName: found.target.actName, indoor: decision.indoor, distanceM: found.target.distM ?? null });
  if (!fitCheck.ok) {
    log.warn('strava problem', { uid, check: 'fit_rejected', why: fitCheck.problem });
    return { result: 'skipped', why: 'file_rejected' };
  }

  // Title and KROK line from the user's own Apple Health data. Never logged; a problem here only means Strava's own title.
  let text: { name: string; description: string | null } | null = null;
  try {
    const history = deps.lookup.history ? await deps.lookup.history(uid, found.target.s) : [];
    const tz = found.target.tz ?? 'UTC';
    text = describeWorkout({ actName: found.target.actName, indoor: decision.indoor, startMs: found.target.s, endMs: found.target.e,
      distM: found.target.distM ?? null, track: fitCheck.track, history, timeZone: tz }, deps.now());
  } catch (err) {
    log.warn('strava problem', { uid, check: 'describe_failed', code: err instanceof Error ? err.name : 'internal' });
  }
  const description = text?.description && conn.settings.krokLine !== false ? text.description : undefined;

  const claim = await deps.store.claim(g, req.workoutId, deps.now(), req.again ? AGAIN_STATES : undefined);
  if (!claim) return { result: 'disconnected' };
  if (!claim.claimed) return { result: 'already', state: claim.existing.state };

  let token: string;
  try {
    token = await accessToken({ store: deps.store, crypter: deps.crypter, client: deps.client, now: deps.now, sleep: deps.sleep }, g);
  } catch (err) {
    await deps.store.releaseClaim(g, req.workoutId);
    return preSubmitFailure(deps, uid, err);
  }

  // From the moment the request leaves, Strava may have the file.
  const handedAt = deps.now();
  let first: UploadState;
  try {
    first = await deps.client.upload(token, req.fit, { externalId: `krok-${req.workoutId}`, trainer: decision.indoor, name: text?.name, description });
  } catch (err) {
    if (err instanceof StravaError && (err.code === 'unauthorized' || err.code === 'rate_limited')) {
      // Refused before Strava took the file: safe to try again.
      await deps.store.releaseClaim(g, req.workoutId);
      if (err.code === 'unauthorized') await deps.store.setStatus(g, 'reconnect');
      return preSubmitFailure(deps, uid, err);
    }
    if (err instanceof StravaError && err.code === 'bad_request') {
      await deps.store.updateDelivery(g, req.workoutId, { state: 'failed', reason: 'rejected', handedAt, updatedAt: deps.now(), tidyAt: handedAt + UPLOAD_ID_MAX_MS });
      log.info('strava upload', { uid, state: 'failed' });
      await deps.record?.(uid, 'strava_handed_over', { latency: latencyBucket(handedAt - found.target.e) }).catch(() => undefined);
      return { result: 'sent', state: 'failed' };
    }
    // No answer, or a server error: Strava may still have created the activity.
    await deps.store.updateDelivery(g, req.workoutId, { state: 'delivery_unknown', reason: 'timeout', handedAt, updatedAt: deps.now(), tidyAt: null });
    log.warn('strava problem', { uid, check: 'delivery_unknown', code: err instanceof StravaError ? err.code : 'internal' });
    await deps.record?.(uid, 'strava_handed_over', { latency: latencyBucket(handedAt - found.target.e) }).catch(() => undefined);
    return { result: 'sent', state: 'delivery_unknown' };
  }
  await deps.record?.(uid, 'strava_handed_over', { latency: latencyBucket(handedAt - found.target.e) }).catch(() => undefined);
  const state = await settle(deps, g, req.workoutId, first, handedAt, token);
  return { result: 'sent', state };
}

async function preSubmitFailure(deps: UploadDeps, uid: string, err: unknown): Promise<UploadAnswer> {
  if (err instanceof StravaGone) return err.why === 'reconnect' ? { result: 'reconnect' } : { result: 'disconnected' };
  if (err instanceof StravaError && err.code === 'unauthorized') return { result: 'reconnect' };
  const why = err instanceof StravaError && err.code === 'rate_limited' ? 'rate_limited' : 'strava_unavailable';
  const afterMs = err instanceof StravaError && err.retryAfterMs ? err.retryAfterMs : 10 * 60_000;
  await deps.record?.(uid, 'strava_pre_submit_failed', { reason: why === 'rate_limited' ? 'rate_limited' : err instanceof StravaError && err.code === 'network' ? 'network' : 'server' }).catch(() => undefined);
  log.info('strava upload deferred', { uid, why, code: err instanceof StravaError ? err.code : 'internal' });
  return { result: 'retry', why, afterMs };
}

/** Records the first answer and checks twice more in-process (Strava usually needs under 2 s), then hands off to a task. */
async function settle(deps: UploadDeps, g: ConnGuard, workoutId: string, first: UploadState, handedAt: number, token: string): Promise<Delivery['state']> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let st = first;
  if (st.state === 'processing') {
    // Stored before any wait: if this function stops now, the clean-up job still knows which upload to check.
    await deps.store.updateDelivery(g, workoutId, { state: 'posted', handedAt, updatedAt: deps.now(), upload: { id: st.uploadId, at: handedAt } });
    for (const wait of [2_000, 3_000]) {
      await sleep(wait);
      try { st = await deps.client.uploadStatus(token, st.uploadId); } catch { break; }
      if (st.state !== 'processing') break;
    }
  }
  if (st.state === 'processing') {
    await deps.enqueuePoll(g.uid, workoutId, g.connGen, 15).catch((err: { code?: string }) => log.warn('strava problem', { uid: g.uid, check: 'poll_enqueue_failed', code: err.code ?? 'internal' }));
    return 'posted';
  }
  await finish(deps.store, g, workoutId, st, handedAt, deps.now());
  return st.state;
}

async function finish(store: StravaStore, g: ConnGuard, workoutId: string, st: Exclude<UploadState, { state: 'processing' }>, handedAt: number, now: number) {
  await store.updateDelivery(g, workoutId, {
    state: st.state, reason: st.state === 'failed' ? st.reason : null, handedAt, updatedAt: now, upload: null, tidyAt: handedAt + UPLOAD_ID_MAX_MS,
  });
  log.info('strava upload', { uid: g.uid, state: st.state });
}

export const POLL_BACKOFF_S = [15, 45, 120, 300, 900, 1800];

export type PollDeps = Omit<UploadDeps, 'lookup' | 'record'>;

/**
 * One later check of an upload still processing (Cloud Task). Re-queues itself with backoff for up to about an hour,
 * then records delivery_unknown: KROK stops asking and the app says "Check Strava".
 */
export async function pollUpload(deps: PollDeps, uid: string, workoutId: string, connGen: number, attempt: number): Promise<void> {
  const d = await deps.store.getDelivery(uid, workoutId);
  if (!d || FINAL_STATES.has(d.state) || !d.upload) return;
  const generation = await deps.userGeneration(uid);
  if (generation === null) return;
  const g: ConnGuard = { uid, generation, connGen };
  const giveUp = async () => {
    await deps.store.updateDelivery(g, workoutId, { state: 'delivery_unknown', reason: 'timeout', updatedAt: deps.now(), upload: null, tidyAt: null });
    log.warn('strava problem', { uid, check: 'poll_gave_up' });
  };
  let st: UploadState;
  try {
    const token = await accessToken({ store: deps.store, crypter: deps.crypter, client: deps.client, now: deps.now, sleep: deps.sleep }, g);
    st = await deps.client.uploadStatus(token, d.upload.id);
  } catch (err) {
    // Disconnected or revoked: Strava has the file; KROK can no longer see the outcome.
    if (err instanceof StravaGone || (err instanceof StravaError && err.code === 'unauthorized')) return giveUp();
    st = { state: 'processing', uploadId: d.upload.id };
  }
  if (st.state !== 'processing') return finish(deps.store, g, workoutId, st, d.handedAt ?? d.claimedAt, deps.now());
  const next = POLL_BACKOFF_S[attempt + 1];
  if (next === undefined) return giveUp();
  await deps.enqueuePoll(uid, workoutId, connGen, next);
}

/**
 * Daily clean-up (each delivery says when it is due: tidyAt). Claims or posts left behind by a function that stopped
 * become delivery_unknown (KROK's own conclusion). Strava's answers (processed, duplicate, failed and its reason) and
 * upload ids are not kept past 7 days: they become "handed", KROK's own record that the file was handed over.
 */
export async function cleanUpDeliveries(store: StravaStore, userGeneration: (uid: string) => Promise<number | null>, now: number): Promise<number> {
  const due = await store.dueForTidy(now, 200);
  let n = 0;
  for (const { uid, delivery } of due) {
    const generation = await userGeneration(uid);
    if (generation === null) continue;
    const g: ConnGuard = { uid, generation, connGen: delivery.connGen };
    const unfinished = delivery.state === 'claimed' || delivery.state === 'posted';
    const fromStrava = delivery.state === 'processed' || delivery.state === 'duplicate' || delivery.state === 'failed';
    await store.updateDelivery(g, delivery.workoutId, unfinished ? { state: 'delivery_unknown', reason: 'timeout', updatedAt: now, upload: null, tidyAt: null }
      : fromStrava ? { state: 'handed', reason: null, updatedAt: now, upload: null, tidyAt: null }
        : { upload: null, updatedAt: now, tidyAt: null });
    n++;
  }
  return n;
}
