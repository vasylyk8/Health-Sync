/**
 * Connecting Polar with official OAuth (both Full history v4 and Live sync v3) and handling
 * Polar v3 webhooks (docs/integrations/plans/polar.md).
 *
 * KROK never sees the user's Polar password. Tokens are encrypted with Cloud KMS (purpose "krok-polar",
 * bound to uid) by the runtime account; only krok-polar-sync may decrypt them.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { AccountError } from '../account.js';
import { isReviewerUid } from '../config.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { purgeProvider, type SourceStoreDeps } from '../sources/store.js';
import { POLAR_V3_AUTH_BASE, POLAR_V4_AUTH_BASE, PolarClient, PolarError } from './client.js';
import {
  POLAR_ATTEMPT_MS,
  type PolarApiKind,
  type PolarAttemptStatus,
  type PolarStatus,
  type PolarStore,
  type PolarSubStatus,
  type PolarSyncError,
} from './store.js';
import { log } from '../log.js';

/** Strictly scoped v4 permissions: never request profile:read (email/photo) or tests:read (ECG). */
export const POLAR_V4_SCOPES = [
  'training_sessions:read',
  'sleep:read',
  'nightly_recharge:read',
  'activity:read',
  'calendar:read',
  'temperature_measurement:read',
  'sports:read',
] as const;

export const POLAR_V3_SCOPE = 'accesslink.read_all';
export const POLAR_APP_RETURN = 'krok-connect://polar';

export interface PolarConfig {
  v4ClientId: string;
  v4ClientSecret: string;
  v3ClientId: string;
  v3ClientSecret: string;
  redirectUri: string;
}

export interface PolarSubView {
  connected: boolean;
  status: PolarSubStatus | null;
}

export interface PolarStatusView {
  offered: boolean;
  connected: boolean;
  status: PolarStatus | null;
  errorCode: PolarSyncError | null;
  lastSyncAt: number | null;
  workouts: number;
  history: PolarSubView;
  live: PolarSubView;
}

/**
 * Offered to everyone once POLAR_ENABLED is on; before that only to listed test accounts.
 * Never offered as a live connection to the synthetic monitor; reviewer account gets seeded sample data.
 */
export function polarOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (isReviewerUid(uid) || uid.startsWith('synthetic-')) return false;
  if (enabled) return true;
  const label = createHash('sha256').update(uid).digest('hex').slice(0, 8);
  return testers.split(',').map((t) => t.trim()).filter(Boolean).includes(label);
}

const b64url = (b: Buffer) => b.toString('base64url');
export const polarStateHash = (state: string) => createHash('sha256').update(state).digest('hex');
export const polarUserKey = (xUserId: string) => createHash('sha256').update(`polar-v3:${xUserId}`).digest('hex');
export const polarMemberId = (uid: string) => createHash('sha256').update(`krok-polar-member:${uid}`).digest('hex').slice(0, 32);

export interface PolarStartDeps {
  store: PolarStore;
  config: Pick<PolarConfig, 'v4ClientId' | 'v3ClientId' | 'redirectUri'>;
  hit: (key: string, limit: number, windowMs: number) => Promise<boolean>;
  now?: () => number;
  random?: (n: number) => Buffer;
}

export async function startPolarConnect(
  deps: PolarStartDeps,
  uid: string,
  value: unknown,
  offered: boolean,
): Promise<{ authorizeUrl: string; attempt: string; api: PolarApiKind; expiresAt: number }> {
  if (!offered) throw new AccountError('failed-precondition', 'Polar is not available yet.');
  const rawApi = (value as { api?: unknown } | null)?.api;
  const api: PolarApiKind = rawApi === 'v3' ? 'v3' : rawApi === 'v4' || rawApi === undefined ? 'v4' : (() => {
    throw new AccountError('invalid-argument', 'api must be "v4" or "v3".');
  })();
  const clientId = api === 'v4' ? deps.config.v4ClientId : deps.config.v3ClientId;
  if (!clientId || !deps.config.redirectUri) throw new AccountError('unavailable', 'Polar is not set up yet.');
  if (!(await deps.hit(`polar_connect_${uid}`, 20, 3_600_000))) {
    throw new AccountError('resource-exhausted', 'Too many attempts. Try again in an hour.');
  }
  const random = deps.random ?? randomBytes;
  const state = b64url(random(32));
  const now = (deps.now ?? Date.now)();
  const h = polarStateHash(state);
  await deps.store.createAttempt(h, { uid, api, createdAt: now, expiresAt: now + POLAR_ATTEMPT_MS, status: 'pending', error: null });

  const qs = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: deps.config.redirectUri,
    scope: api === 'v4' ? POLAR_V4_SCOPES.join(' ') : POLAR_V3_SCOPE,
    state,
  });
  const base = api === 'v4' ? `${POLAR_V4_AUTH_BASE}/oauth/authorize` : `${POLAR_V3_AUTH_BASE}/oauth2/authorization`;
  log.info('polar connect started', { uid, api });
  return { authorizeUrl: `${base}?${qs}`, attempt: h, api, expiresAt: now + POLAR_ATTEMPT_MS };
}

export interface PolarCallbackDeps {
  store: PolarStore;
  crypter: Crypter;
  client: PolarClient;
  config: PolarConfig;
  enqueueSync: (uid: string) => Promise<void>;
  now?: () => number;
}

const back = (status: 'ok' | 'denied' | 'error', api?: PolarApiKind) =>
  `${POLAR_APP_RETURN}?status=${status}${api ? `&api=${api}` : ''}`;
const one = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');

/** Handles Polar's redirect for both v4 (Full history) and v3 (Live sync). Never puts secrets in the return URL. */
export async function polarCallback(deps: PolarCallbackDeps, query: Record<string, unknown>): Promise<string> {
  const now = (deps.now ?? Date.now)();
  const state = one(query.state);
  if (!state || state.length > 200) return back('error');
  const h = polarStateHash(state);
  const attempt = await deps.store.takeAttempt(h, now);
  if (!attempt) {
    log.info('polar connect failed', { code: 'state' });
    return back('error');
  }
  const { uid, api } = attempt;
  const finish = async (status: PolarAttemptStatus, error: string | null) => { await deps.store.finishAttempt(h, status, error); };

  if (one(query.error)) {
    log.info('polar connect failed', { uid, api, code: 'denied' });
    await finish('denied', 'denied');
    return back('denied', api);
  }
  const code = one(query.code);
  if (!code || code.length > 500) {
    await finish('error', 'try_again');
    return back('error', api);
  }

  if (api === 'v4') {
    let grant;
    try {
      grant = await deps.client.exchangeV4Code({
        clientId: deps.config.v4ClientId,
        clientSecret: deps.config.v4ClientSecret,
        code,
        redirectUri: deps.config.redirectUri,
      });
    } catch (err) {
      const c = err instanceof PolarError ? err.code : 'internal';
      log.info('polar connect failed', { uid, api, code: c });
      if (c === 'changed') log.warn('polar problem', { uid, job: 'polarCallback', check: 'changed', note: err instanceof PolarError ? err.detail : undefined });
      await finish('error', 'try_again');
      return back('error', api);
    }
    const scopes = grant.scope.map((s) => s.toLowerCase());
    if (scopes.length && !scopes.includes('training_sessions:read')) {
      log.info('polar connect failed', { uid, api, code: 'wrong_scope' });
      await deps.client.revokeV4Token({ clientId: deps.config.v4ClientId, clientSecret: deps.config.v4ClientSecret, token: grant.refreshToken }).catch(() => undefined);
      await finish('error', 'wrong_scope');
      return back('error', api);
    }
    try {
      const payload = JSON.stringify({ accessToken: grant.accessToken, refreshToken: grant.refreshToken, expiresAt: now + grant.expiresIn * 1000 });
      const token = await deps.crypter.encrypt(uid, payload);
      const res = await deps.store.connectV4(uid, { token, scope: grant.scope }, now);
      if (!res) {
        await finish('error', 'account');
        return back('error', api);
      }
    } catch (err) {
      log.warn('polar problem', { uid, job: 'polarCallback', check: (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal' });
      await finish('error', 'try_again');
      return back('error', api);
    }
  } else {
    let grant;
    try {
      grant = await deps.client.exchangeV3Code({
        clientId: deps.config.v3ClientId,
        clientSecret: deps.config.v3ClientSecret,
        code,
        redirectUri: deps.config.redirectUri,
      });
      await deps.client.registerV3User(grant.accessToken, polarMemberId(uid));
    } catch (err) {
      const c = err instanceof PolarError ? err.code : 'internal';
      log.info('polar connect failed', { uid, api, code: c });
      if (c === 'changed') log.warn('polar problem', { uid, job: 'polarCallback', check: 'changed', note: err instanceof PolarError ? err.detail : undefined });
      await finish('error', 'try_again');
      return back('error', api);
    }
    try {
      const payload = JSON.stringify({ accessToken: grant.accessToken, xUserId: grant.xUserId });
      const token = await deps.crypter.encrypt(uid, payload);
      const res = await deps.store.connectV3(uid, { token, userKey: polarUserKey(grant.xUserId) }, now);
      if (!res) {
        await deps.client.deregisterV3User(grant.accessToken, grant.xUserId).catch(() => undefined);
        await finish('error', 'account');
        return back('error', api);
      }
    } catch (err) {
      log.warn('polar problem', { uid, job: 'polarCallback', check: (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal' });
      await finish('error', 'try_again');
      return back('error', api);
    }
  }

  log.info('polar connected', { uid, api });
  await deps.enqueueSync(uid).catch((err: { code?: string }) =>
    log.warn('polar problem', { uid, job: 'polarCallback', check: 'enqueue_failed', code: err.code ?? 'internal' }),
  );
  await finish('ok', null);
  return back('ok', api);
}

export async function polarConnectResult(
  store: PolarStore,
  uid: string,
  value: unknown,
  offered: boolean,
): Promise<{ status: PolarAttemptStatus | 'expired'; api: PolarApiKind; error: string | null; polar: PolarStatusView }> {
  const attempt = (value as { attempt?: unknown } | null)?.attempt;
  if (typeof attempt !== 'string' || !/^[0-9a-f]{64}$/.test(attempt)) {
    throw new AccountError('invalid-argument', 'attempt is required.');
  }
  const a = await store.getAttempt(attempt);
  if (!a || a.uid !== uid) throw new AccountError('not-found', 'No such sign-in.');
  const status = a.status === 'pending' && a.expiresAt < Date.now() ? 'expired' : a.status;
  return { status, api: a.api, error: a.error, polar: await polarStatus(store, uid, offered) };
}

export async function disconnectPolar(
  deps: {
    store: PolarStore;
    sources: Pick<SourceStoreDeps, 'meta' | 'data'>;
    enqueueRevoke: (uid: string, tokens?: { v4Token: string | null; v3Token: string | null }) => Promise<void>;
    now?: () => number;
    /** Account deletion passes true so a queueing failure retries before the connection doc is deleted. */
    throwOnQueueError?: boolean;
  },
  uid: string,
): Promise<{ ok: true }> {
  const res = await deps.store.beginDisconnect(uid, (deps.now ?? Date.now)());
  if (res) {
    // Delete all stored Polar workouts and daily rows for this connection version immediately.
    await purgeProvider(deps.sources, uid, 'polar', res.connVersion);
    log.info('polar disconnected', { uid });
    try {
      await deps.enqueueRevoke(uid, { v4Token: res.v4Token, v3Token: res.v3Token });
    } catch (err) {
      if (deps.throwOnQueueError) throw err;
      log.warn('polar problem', { uid, job: 'disconnectPolar', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' });
    }
  }
  return { ok: true };
}

export async function polarStatus(store: PolarStore, uid: string, offered: boolean): Promise<PolarStatusView> {
  const c = await store.getConnection(uid);
  const none: PolarSubView = { connected: false, status: null };
  if (!c || c.status === 'disconnecting' || (!c.v4 && !c.v3)) {
    return { offered, connected: false, status: null, errorCode: null, lastSyncAt: null, workouts: 0, history: none, live: none };
  }
  return {
    offered: true,
    connected: true,
    status: c.status,
    errorCode: c.errorCode,
    lastSyncAt: c.lastSyncAt,
    workouts: c.workouts,
    history: c.v4 ? { connected: true, status: c.v4.status } : none,
    live: c.v3 ? { connected: true, status: c.v3.status } : none,
  };
}

/** Verifies Polar AccessLink v3 webhook HMAC-SHA256 signature (timing-safe). */
export function verifyPolarWebhookSignature(rawBody: Buffer | string, signature: string | undefined, secret: string): boolean {
  if (!signature || !secret) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature.trim().toLowerCase(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface PolarWebhookDeps {
  store: PolarStore;
  secret: string;
  enqueueSync: (uid: string) => Promise<void>;
}

/** Handles Polar v3 webhook POSTs: PING verification and live event dispatch. */
export async function handlePolarWebhook(
  deps: PolarWebhookDeps,
  headers: Record<string, string | string[] | undefined>,
  rawBody: Buffer,
): Promise<{ status: number; body: string }> {
  const header = (name: string) => {
    const v = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  };
  const eventHeader = (header('polar-webhook-event') ?? '').toUpperCase();
  if (eventHeader === 'PING') {
    log.info('polar webhook ping');
    return { status: 200, body: 'ok' };
  }
  if (!verifyPolarWebhookSignature(rawBody, header('polar-webhook-signature'), deps.secret)) {
    log.warn('polar webhook rejected', { reason: 'bad_signature' });
    return { status: 401, body: 'invalid signature' };
  }
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
  } catch {
    return { status: 400, body: 'invalid json' };
  }
  const userId = payload.user_id;
  if (typeof userId !== 'number' && typeof userId !== 'string') return { status: 200, body: 'ignored' };
  const uid = await deps.store.findUidByV3UserKey(polarUserKey(String(userId)));
  if (!uid) return { status: 200, body: 'unknown user' };
  await deps.enqueueSync(uid).catch((err: { code?: string }) =>
    log.warn('polar problem', { uid, job: 'polarWebhook', check: 'enqueue_failed', code: err.code ?? 'internal' }),
  );
  log.info('polar webhook queued', { uid, event: typeof payload.event === 'string' ? payload.event : eventHeader || 'unknown' });
  return { status: 200, body: 'ok' };
}
