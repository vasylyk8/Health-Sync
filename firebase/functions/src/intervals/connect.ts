/**
 * Connecting Intervals.icu with OAuth (docs/INTERVALS.md). KROK never sees the athlete's Intervals.icu password.
 *
 *   1. The app calls startIntervalsConnect: KROK makes a single-use state and a PKCE verifier, stores them for
 *      10 minutes, and returns Intervals.icu's sign-in page address (scopes CALENDAR:READ for the plan, ACTIVITY:WRITE for sending
 *      workouts; the athlete may untick either).
 *   2. The athlete signs in and approves at Intervals.icu, which sends the browser to /connect/intervals/callback.
 *   3. The callback consumes the state once, exchanges the code (with the verifier and KROK's client secret), checks
 *      the scope, stores the token encrypted and starts the first import. It ends on krok-connect://intervals?status=...
 *      which closes the app's sign-in sheet. Nothing secret is ever put in that address.
 *   4. The app reads the result with intervalsConnectResult (only the account that started it can).
 *
 * These run as the shared runtime account, which may encrypt but never decrypt.
 */
import { createHash, randomBytes } from 'node:crypto';
import { AccountError } from '../account.js';
import { isReviewerUid } from '../config.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { IntervalsClient, IntervalsError } from './client.js';
import { ATTEMPT_MS, canReadPlan, canSend, canSendWellness, DEFAULT_SEND, DEFAULT_WELLNESS, READ_SCOPE, SEND_SCOPE, WELLNESS_SCOPE, type SendSettings, type WellnessSettings, type DeliveryState, type AttemptStatus, type IntervalsStatus, type IntervalsStore, type IntervalsSyncError } from './store.js';
import { RECENT_DAYS, RECENT_MAX } from '../strava/store.js';
import { parseSendSettings } from './upload.js';
import { hasAnyWellnessEnabled, parseWellnessSettings } from './wellness.js';
import { log } from '../log.js';

/** Read the coach's plan; send workouts (WRITE implies read: used only for the duplicate check before sending). */
export const SCOPE = `${READ_SCOPE},${SEND_SCOPE}`;
export const SCOPE_WITH_WELLNESS = `${READ_SCOPE},${SEND_SCOPE},${WELLNESS_SCOPE}`;
export const AUTHORIZE_URL = 'https://intervals.icu/oauth/authorize';
export const APP_RETURN = 'krok-connect://intervals';

export interface IntervalsConfig { clientId: string; clientSecret: string; redirectUri: string }

export interface IntervalsStatusView {
  offered: boolean;
  connected: boolean;
  status: IntervalsStatus | null;
  errorCode: IntervalsSyncError | null;
  lastSyncAt: number | null;
  planned: number;
  /** Which halves the athlete allowed at sign-in. */
  canReadPlan?: boolean;
  canSend?: boolean;
  /** Daily wellness export (docs/integrations/plans/wellness-to-coach-platforms.md). */
  wellnessOffered?: boolean;
  canSendWellness?: boolean;
  wellness?: WellnessSettings;
  lastWellnessSyncAt?: number | null;
  /** Only workouts that ended after this are sent automatically. */
  connectedAt?: number;
  /** Sent with each upload, so a send for an older connection is refused. */
  connVersion?: number;
  send?: SendSettings;
  /** Recent workouts list: how far back and how many (as Strava's). */
  recentDays?: number;
  recentMax?: number;
  /** KROK's own record of the latest sends (no measurements). */
  recent?: { workoutId: string; state: DeliveryState; reason: string | null; handedAt: number | null; updatedAt: number }[];
}

/**
 * Offered to everyone once INTERVALS_ENABLED is on; before that only to the listed test accounts (first 8 hex characters
 * of sha256(uid)). Not to the review account until it has a sample plan, nor to the synthetic monitor.
 */
export function intervalsOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (isReviewerUid(uid) || uid.startsWith('synthetic-')) return false;
  if (enabled) return true;
  const label = createHash('sha256').update(uid).digest('hex').slice(0, 8);
  return testers.split(',').map((t) => t.trim()).filter(Boolean).includes(label);
}

const b64url = (b: Buffer) => b.toString('base64url');
export const stateHash = (state: string) => createHash('sha256').update(state).digest('hex');

export interface StartDeps {
  store: IntervalsStore;
  config: IntervalsConfig;
  hit: (key: string, limit: number, windowMs: number) => Promise<boolean>;
  now?: () => number;
  random?: (n: number) => Buffer;
}

export async function startIntervalsConnect(deps: StartDeps, uid: string, offered: boolean, wellnessOffered = false): Promise<{ authorizeUrl: string; attempt: string; expiresAt: number }> {
  if (!offered) throw new AccountError('failed-precondition', 'Intervals.icu is not available yet.');
  if (!deps.config.clientId || !deps.config.redirectUri) throw new AccountError('unavailable', 'Intervals.icu is not set up yet.');
  if (!(await deps.hit(`intervals_connect_${uid}`, 20, 3_600_000))) throw new AccountError('resource-exhausted', 'Too many attempts. Try again in an hour.');
  const random = deps.random ?? randomBytes;
  const state = b64url(random(32));
  const verifier = b64url(random(48));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const now = (deps.now ?? Date.now)();
  const h = stateHash(state);
  await deps.store.createAttempt(h, { uid, verifier, createdAt: now, expiresAt: now + ATTEMPT_MS, status: 'pending', error: null });
  const qs = new URLSearchParams({
    client_id: deps.config.clientId, redirect_uri: deps.config.redirectUri, scope: wellnessOffered ? SCOPE_WITH_WELLNESS : SCOPE, state,
    code_challenge: challenge, code_challenge_method: 'S256', response_type: 'code',
  });
  log.info('intervals connect started', { uid });
  return { authorizeUrl: `${AUTHORIZE_URL}?${qs}`, attempt: h, expiresAt: now + ATTEMPT_MS };
}

export interface CallbackDeps {
  store: IntervalsStore;
  crypter: Crypter;
  client: IntervalsClient;
  config: IntervalsConfig;
  enqueueSync: (uid: string) => Promise<void>;
  now?: () => number;
}

const back = (status: 'ok' | 'denied' | 'error') => `${APP_RETURN}?status=${status}`;
const one = (v: unknown): string => typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '';

/** Handles Intervals.icu's redirect. Returns where to send the browser (always the app; never a secret in it). */
export async function intervalsCallback(deps: CallbackDeps, query: Record<string, unknown>): Promise<string> {
  const now = (deps.now ?? Date.now)();
  const state = one(query.state);
  if (!state || state.length > 200) return back('error');
  const h = stateHash(state);
  // Single use: a replayed or expired state gets nothing.
  const attempt = await deps.store.takeAttempt(h, now);
  if (!attempt) { log.info('intervals connect failed', { code: 'state' }); return back('error'); }
  const uid = attempt.uid;
  const finish = async (status: AttemptStatus, error: string | null) => { await deps.store.finishAttempt(h, status, error); };

  if (one(query.error)) {
    log.info('intervals connect failed', { uid, code: 'denied' });
    await finish('denied', 'denied');
    return back('denied');
  }
  const code = one(query.code);
  if (!code || code.length > 500) { await finish('error', 'try_again'); return back('error'); }

  let grant;
  try {
    grant = await deps.client.exchangeCode({ clientId: deps.config.clientId, clientSecret: deps.config.clientSecret, code, verifier: attempt.verifier });
  } catch (err) {
    const c = err instanceof IntervalsError ? err.code : 'internal';
    log.info('intervals connect failed', { uid, code: c });
    if (c === 'changed') log.warn('intervals problem', { uid, job: 'intervalsCallback', check: 'changed', note: err instanceof IntervalsError ? err.detail : undefined });
    await finish('error', 'try_again');
    return back('error');
  }
  // At least one of the features must be allowed; the granted list decides what KROK does with the connection.
  if (!canReadPlan({ scope: grant.scope }) && !canSend({ scope: grant.scope }) && !canSendWellness({ scope: grant.scope })) {
    log.info('intervals connect failed', { uid, code: 'wrong_scope' });
    await deps.client.revoke(grant.accessToken).catch(() => undefined);
    await finish('error', 'wrong_scope');
    return back('error');
  }
  try {
    const token = await deps.crypter.encrypt(uid, grant.accessToken);
    const res = await deps.store.connect(uid, { token, athleteId: grant.athleteId, scope: grant.scope }, now);
    if (!res) {
      await deps.client.revoke(grant.accessToken).catch(() => undefined);
      await finish('error', 'account');
      return back('error');
    }
  } catch (err) {
    log.warn('intervals problem', { uid, job: 'intervalsCallback', check: (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal' });
    await deps.client.revoke(grant.accessToken).catch(() => undefined);
    await finish('error', 'try_again');
    return back('error');
  }
  log.info('intervals connected', { uid });
  await deps.enqueueSync(uid).catch((err: { code?: string }) => log.warn('intervals problem', { uid, job: 'intervalsCallback', check: 'enqueue_failed', code: err.code ?? 'internal' }));
  await finish('ok', null);
  return back('ok');
}

/** The result of a sign-in the app started; only the account that started it can read it. */
export async function intervalsConnectResult(store: IntervalsStore, uid: string, value: unknown, offered: boolean, wellnessOffered = false): Promise<{ status: AttemptStatus | 'expired'; error: string | null; intervals: IntervalsStatusView }> {
  const attempt = (value as { attempt?: unknown } | null)?.attempt;
  if (typeof attempt !== 'string' || !/^[0-9a-f]{64}$/.test(attempt)) throw new AccountError('invalid-argument', 'attempt is required.');
  const a = await store.getAttempt(attempt);
  if (!a || a.uid !== uid) throw new AccountError('not-found', 'No such sign-in.');
  const status = a.status === 'pending' && a.expiresAt < Date.now() ? 'expired' : a.status;
  return { status, error: a.error, intervals: await intervalsStatus(store, uid, offered, wellnessOffered) };
}

export async function disconnectIntervals(deps: { store: IntervalsStore; enqueueRevoke: (uid: string) => Promise<void>; now?: () => number }, uid: string): Promise<{ ok: true }> {
  // Hidden from the AI and its plans deleted now; the token is revoked at Intervals.icu by the sync identity.
  if (await deps.store.beginDisconnect(uid, (deps.now ?? Date.now)())) {
    log.info('intervals disconnected', { uid });
    await deps.enqueueRevoke(uid).catch((err: { code?: string }) => log.warn('intervals problem', { uid, job: 'disconnectIntervals', check: 'enqueue_failed', code: err.code ?? 'internal' }));
  }
  return { ok: true };
}

/** Saves which new workouts are sent ("all", or only the listed Apple activity types). */
export async function setIntervalsSettings(store: IntervalsStore, uid: string, value: unknown, now = Date.now()): Promise<{ ok: true; send: SendSettings }> {
  const send = parseSendSettings(value);
  if (!(await store.setSendSettings(uid, send, now))) throw new AccountError('failed-precondition', 'Intervals.icu is not connected.');
  log.info('intervals settings', { uid, op: send.mode, count: send.types.length });
  return { ok: true, send };
}

/** Saves which daily wellness metrics (RHR, HRV SDNN, SpO2) are sent to Intervals.icu (all off by default). */
export async function setIntervalsWellness(
  deps: { store: IntervalsStore; enqueueSync?: (uid: string) => Promise<void>; now?: () => number },
  uid: string,
  value: unknown,
  wellnessOffered: boolean,
): Promise<{ ok: true; wellness: WellnessSettings }> {
  if (!wellnessOffered) throw new AccountError('failed-precondition', 'Daily wellness export is not available yet.');
  const wellness = parseWellnessSettings(value);
  const now = (deps.now ?? Date.now)();
  if (!(await deps.store.setWellnessSettings(uid, wellness, now))) {
    throw new AccountError('failed-precondition', 'Intervals.icu is not connected.');
  }
  log.info('intervals wellness settings', { uid, rhr: wellness.restingHr, hrv: wellness.hrv, spo2: wellness.spo2 });
  if (hasAnyWellnessEnabled(wellness) && deps.enqueueSync) {
    await deps.enqueueSync(uid).catch((err: { code?: string }) =>
      log.warn('intervals problem', { uid, job: 'setIntervalsWellness', check: 'enqueue_failed', code: err.code ?? 'internal' }),
    );
  }
  return { ok: true, wellness };
}

/**
 * Account deletion (runs before the purge): queue the revoke at Intervals.icu with the encrypted token, because the
 * connection is deleted with the account. Throws when it cannot be queued, so the purge retries and the token stays.
 */
export async function intervalsBeforeDelete(deps: { store: IntervalsStore; enqueueRevokeToken: (uid: string, token: string) => Promise<void> }, uid: string): Promise<void> {
  const c = await deps.store.getConnection(uid);
  if (!c?.token) return;
  await deps.enqueueRevokeToken(uid, c.token);
  log.info('intervals revoke queued for deletion', { uid });
}

export async function intervalsStatus(store: IntervalsStore, uid: string, offered: boolean, wellnessOffered = false): Promise<IntervalsStatusView> {
  const c = await store.getConnection(uid);
  if (!c || c.status === 'disconnecting') return { offered, connected: false, status: null, errorCode: null, lastSyncAt: null, planned: 0, wellnessOffered };
  return {
    offered: true, connected: true, status: c.status, errorCode: c.errorCode, lastSyncAt: c.lastSyncAt, planned: c.planned,
    canReadPlan: canReadPlan(c), canSend: canSend(c),
    wellnessOffered,
    canSendWellness: canSendWellness(c),
    wellness: c.wellness ?? DEFAULT_WELLNESS,
    lastWellnessSyncAt: c.lastWellnessSyncAt ?? null,
    connectedAt: c.connectedAt, connVersion: c.connVersion, send: c.send ?? DEFAULT_SEND,
    recentDays: RECENT_DAYS, recentMax: RECENT_MAX,
    recent: (await store.recentDeliveries(uid, 20)).map((d) => ({ workoutId: d.workoutId, state: d.state, reason: d.reason, handedAt: d.handedAt, updatedAt: d.updatedAt })),
  };
}
