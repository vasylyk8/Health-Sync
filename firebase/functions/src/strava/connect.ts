/**
 * Connecting KROK to Strava (docs/STRAVA.md). The phone asks for an authorize link, opens it in a browser sheet, and
 * Strava sends the athlete back to KROK's server (stravaCallback), which stores the tokens and sends the browser on to
 * the app's own link (krok-strava://done?status=...). Tokens never reach the phone.
 *
 * These run as the shared runtime account, which may encrypt but not decrypt; revoking runs in stravaRevokeTask.
 */
import { createHash, randomBytes } from 'node:crypto';
import { AccountError } from '../account.js';
import { isReviewerUid } from '../config.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { STRAVA_SCOPE, StravaError, type StravaClient } from './client.js';
import { openTokens, sealTokens } from './tokens.js';
import { athleteKeyOf, DEFAULT_SETTINGS, RECENT_DAYS, RECENT_MAX, STATE_TTL_MS, stateKey, type ConnStatus, type Delivery, type DeliveryState, type FailReason, type PushMode, type StravaSettings, type StravaStore } from './store.js';
import { log } from '../log.js';

export const APP_RETURN_URL = 'krok-strava://done';

/** Offered to everyone once STRAVA_ENABLED is on; before that only to the listed test accounts (sha256(uid) labels). */
export function stravaOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (uid.startsWith('synthetic-')) return false;
  if (enabled) return true;
  if (isReviewerUid(uid)) return false;
  const label = createHash('sha256').update(uid).digest('hex').slice(0, 8);
  return testers.split(',').map((t) => t.trim()).filter(Boolean).includes(label);
}

export interface StravaStatus {
  offered: boolean;
  connected: boolean;
  status: ConnStatus | null;
  connectedAt: number | null;
  /** The connection's number: the phone sends it with each upload, so a file built for an earlier connection is refused. */
  connGen: number | null;
  /** skipAppleNative is always false; app 1.2.3 cannot read settings without it. */
  settings: (StravaSettings & { skipAppleNative: false }) | null;
  /** The latest deliveries (newest first): KROK's own record, no Strava data. */
  recent: { workoutId: string; state: DeliveryState; reason: FailReason | null; handedAt: number | null; updatedAt: number }[];
  /** "Recent workouts" on the phone: how many days back, and at most how many workouts (RECENT_DAYS, RECENT_MAX). */
  recentDays: number;
  recentMax: number;
}

export async function stravaStatus(store: StravaStore, uid: string, offered: boolean): Promise<StravaStatus> {
  const c = await store.getConnection(uid);
  if (!c) return { offered, connected: false, status: null, connectedAt: null, connGen: null, settings: null, recent: [], recentDays: RECENT_DAYS, recentMax: RECENT_MAX };
  const recent = (await store.recentDeliveries(uid, 20)).map((d: Delivery) => ({ workoutId: d.workoutId, state: d.state, reason: d.reason, handedAt: d.handedAt, updatedAt: d.updatedAt }));
  return { offered: true, connected: true, status: c.status, connectedAt: c.connectedAt, connGen: c.connGen, settings: { mode: c.settings.mode, types: c.settings.types, krokLine: c.settings.krokLine ?? true, skipAppleNative: false }, recent, recentDays: RECENT_DAYS, recentMax: RECENT_MAX };
}

export interface ConnectStartDeps {
  store: StravaStore;
  client: StravaClient;
  /** The user's current account generation, or null when the account is missing or being deleted. */
  userGeneration: (uid: string) => Promise<number | null>;
  hit: (key: string, limit: number, windowMs: number) => Promise<boolean>;
  redirectUri: string;
  athleteCap: number;
  now?: () => number;
}

/** Returns the Strava authorize link, or why connecting is not possible now. */
export async function startStravaConnect(deps: ConnectStartDeps, uid: string, offered: boolean): Promise<{ url: string } | { blocked: 'capacity_full' }> {
  if (!offered) throw new AccountError('failed-precondition', 'Strava is not available yet.');
  if (!(await deps.hit(`strava_connect_${uid}`, 10, 3_600_000))) throw new AccountError('resource-exhausted', 'Too many attempts. Try again in an hour.');
  const userGen = await deps.userGeneration(uid);
  if (userGen === null) throw new AccountError('failed-precondition', 'This account is not ready or is being deleted.');
  // Strava shows its own error page to athlete 11 and never comes back to KROK: check KROK's count first.
  const already = await deps.store.getConnection(uid);
  if (!already && (await deps.store.countConnected()) >= deps.athleteCap) {
    log.info('strava connect blocked', { uid, reason: 'capacity_full' });
    return { blocked: 'capacity_full' };
  }
  const state = randomBytes(32).toString('base64url');
  const now = (deps.now ?? Date.now)();
  await deps.store.putState(stateKey(state), { uid, userGen, expireAt: now + STATE_TTL_MS });
  return { url: deps.client.authorizeUrl(deps.redirectUri, state) };
}

export type CallbackOutcome = 'ok' | 'cancelled' | 'expired' | 'missing_write_scope' | 'error';

export interface CallbackDeps {
  store: StravaStore;
  client: StravaClient;
  crypter: Crypter;
  now?: () => number;
}

const one = (v: unknown): string | null => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : null);

/** Handles Strava's redirect. Always answers with where to send the browser (the app link with an outcome). */
export async function handleStravaCallback(deps: CallbackDeps, query: Record<string, unknown>): Promise<{ outcome: CallbackOutcome; redirect: string }> {
  const done = (outcome: CallbackOutcome) => ({ outcome, redirect: `${APP_RETURN_URL}?status=${outcome}` });
  const now = (deps.now ?? Date.now)();
  const state = one(query.state);
  if (!state || state.length > 200) return done('expired');
  // Single use: taken (deleted) before anything else, so a replayed link finds nothing.
  const s = await deps.store.takeState(stateKey(state));
  if (!s || s.expireAt < now) return done('expired');
  const error = one(query.error);
  if (error) {
    log.info('strava connect failed', { uid: s.uid, reason: error === 'access_denied' ? 'cancelled' : 'error' });
    return done(error === 'access_denied' ? 'cancelled' : 'error');
  }
  const code = one(query.code);
  if (!code || code.length > 200) return done('error');
  let exchanged;
  try {
    exchanged = await deps.client.exchangeCode(code);
  } catch (err) {
    log.info('strava connect failed', { uid: s.uid, reason: 'exchange', code: err instanceof StravaError ? err.code : 'internal' });
    return done('error');
  }
  // The athlete can untick "upload activities" on Strava's page and still press Authorize.
  const granted = (one(query.scope) ?? exchanged.scope ?? '').split(/[,\s]+/);
  if (!granted.includes(STRAVA_SCOPE)) {
    await deps.client.revoke(exchanged.tokens).catch(() => undefined);
    log.info('strava connect failed', { uid: s.uid, reason: 'missing_write_scope' });
    return done('missing_write_scope');
  }
  const sealed = await sealTokens(deps.crypter, s.uid, exchanged.tokens);
  const g = await deps.store.connect(s.uid, s.userGen, sealed, now, exchanged.athleteId ? athleteKeyOf(exchanged.athleteId) : null);
  if (!g) {
    await deps.client.revoke(exchanged.tokens).catch(() => undefined);
    log.info('strava connect failed', { uid: s.uid, reason: 'account_changed' });
    return done('error');
  }
  log.info('strava connected', { uid: s.uid });
  return done('ok');
}

const MAX_TYPES = 120;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f]/;

export function parseSettings(value: unknown): StravaSettings {
  const bad = (m: string) => new AccountError('invalid-argument', m);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad('Expected an object.');
  const v = value as Record<string, unknown>;
  const mode = v.mode ?? DEFAULT_SETTINGS.mode;
  if (mode !== 'all' && mode !== 'types') throw bad('mode must be "all" or "types".');
  const types = v.types ?? [];
  if (!Array.isArray(types) || types.length > MAX_TYPES || !types.every((t) => typeof t === 'string' && t.length >= 1 && t.length <= 80 && !CONTROL.test(t))) {
    throw bad('types must be a list of workout type names.');
  }
  const krokLine = v.krokLine ?? DEFAULT_SETTINGS.krokLine;
  if (typeof krokLine !== 'boolean') throw bad('krokLine must be true or false.');
  // skipAppleNative (app 1.2.3) is ignored: Apple workouts are sent like any other.
  return { mode: mode as PushMode, types: [...new Set(types as string[])].sort(), krokLine };
}

export async function setStravaSettings(store: StravaStore, uid: string, value: unknown, now = Date.now()): Promise<StravaStatus> {
  const s = parseSettings(value);
  if (!(await store.setSettings(uid, s, now))) throw new AccountError('failed-precondition', 'Connect Strava first.');
  log.info('strava settings', { uid, mode: s.mode, count: s.types.length, krokLine: s.krokLine });
  return stravaStatus(store, uid, true);
}

/**
 * Queues the revoke at Strava (it needs the decrypting identity), then removes the connection. If queueing fails nothing
 * is removed and the caller is told to try again, so KROK never forgets tokens it has not revoked.
 */
export async function disconnectStrava(store: StravaStore, uid: string, enqueueRevoke: (uid: string, tokens: string) => Promise<void>): Promise<{ ok: true }> {
  const conn = await store.getConnection(uid);
  if (!conn) return { ok: true };
  try {
    await enqueueRevoke(uid, conn.tokens);
  } catch (err) {
    log.warn('strava problem', { uid, check: 'revoke_enqueue_failed', code: (err as { code?: string }).code ?? 'internal' });
    throw new AccountError('unavailable', 'Could not disconnect Strava right now. Try again in a minute.');
  }
  const removed = await store.disconnect(uid);
  // A token refresh between the read and the removal rotated the tokens: revoke the newer ones too.
  if (removed && removed !== conn.tokens) await enqueueRevoke(uid, removed).catch(() => log.warn('strava problem', { uid, check: 'revoke_enqueue_failed' }));
  log.info('strava disconnected', { uid });
  return { ok: true };
}

export interface RevokeDeps { client: StravaClient; crypter: Crypter }

/**
 * Revokes KROK's access at Strava. Throws on answers worth retrying (Cloud Tasks retries for up to a day); a token
 * Strava no longer accepts counts as revoked.
 */
export async function revokeStrava(deps: RevokeDeps, uid: string, tokens: string): Promise<'revoked' | 'gave_up'> {
  let t;
  try { t = await openTokens(deps.crypter, uid, tokens); } catch {
    log.warn('strava problem', { uid, check: 'revoke_unreadable' });
    return 'gave_up';
  }
  try {
    await deps.client.revoke(t);
    log.info('strava revoked', { uid });
    return 'revoked';
  } catch (err) {
    if (err instanceof StravaError && err.code === 'bad_request') { log.warn('strava problem', { uid, check: 'revoke_refused' }); return 'gave_up'; }
    throw err;
  }
}
