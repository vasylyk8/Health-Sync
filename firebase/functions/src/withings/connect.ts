/**
 * Connecting Withings with OAuth2 (docs/integrations/plans/withings.md). KROK never sees the user's password.
 *
 *   1. The app calls startWithingsConnect: KROK creates a single-use state (stored hashed for 10 minutes) and returns
 *      Withings' authorize URL with scopes `user.metrics,user.activity,user.sleepevents` ONLY (no user.info / profile PII).
 *   2. The user signs in at Withings, which redirects to /connect/withings/callback.
 *   3. The callback consumes state once, exchanges the 30-second code for access+refresh tokens + userid, encrypts them
 *      (Cloud KMS key `krok/withings-token`, purpose `krok-withings`, bound to uid), stores the connection, and enqueues
 *      the initial sync. Redirects to `krok-connect://withings?status=ok|denied|error` (never any secret in the URL).
 *   4. The app calls withingsConnectResult to read the outcome.
 *
 * These run as the shared runtime account, which may encrypt tokens but never decrypt them.
 */
import { createHash, randomBytes } from 'node:crypto';
import { AccountError } from '../account.js';
import { isReviewerUid } from '../config.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { purgeProvider, type SourceStoreDeps } from '../sources/store.js';
import { WithingsClient, WithingsError } from './client.js';
import {
  ATTEMPT_MS,
  type WithingsAttemptStatus,
  type WithingsStatus,
  type WithingsStore,
  type WithingsSyncError,
} from './store.js';
import { log } from '../log.js';

export const SCOPES = ['user.metrics', 'user.activity', 'user.sleepevents'] as const;
export const SCOPE = SCOPES.join(',');
export const AUTHORIZE_URL = 'https://account.withings.com/oauth2_user/authorize2';
export const APP_RETURN = 'krok-connect://withings';

export interface WithingsConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface WithingsStatusView {
  offered: boolean;
  connected: boolean;
  status: WithingsStatus | null;
  errorCode: WithingsSyncError | null;
  lastSyncAt: number | null;
  workouts: number;
  days: number;
}

/**
 * Offered to everyone once WITHINGS_ENABLED is on; before that only to listed test accounts (first 8 hex chars of
 * sha256(uid)). Never offered to the review account (which uses sample data) or the synthetic monitor.
 */
export function withingsOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (isReviewerUid(uid) || uid.startsWith('synthetic-')) return false;
  if (enabled) return true;
  const label = createHash('sha256').update(uid).digest('hex').slice(0, 8);
  return testers.split(',').map((t) => t.trim()).filter(Boolean).includes(label);
}

const b64url = (b: Buffer) => b.toString('base64url');
export const stateHash = (state: string) => createHash('sha256').update(state).digest('hex');

export interface StartDeps {
  store: WithingsStore;
  config: WithingsConfig;
  hit: (key: string, limit: number, windowMs: number) => Promise<boolean>;
  now?: () => number;
  random?: (n: number) => Buffer;
}

export async function startWithingsConnect(
  deps: StartDeps,
  uid: string,
  offered: boolean,
): Promise<{ authorizeUrl: string; attempt: string; expiresAt: number }> {
  if (!offered) throw new AccountError('failed-precondition', 'Withings is not available yet.');
  if (!deps.config.clientId || !deps.config.redirectUri) throw new AccountError('unavailable', 'Withings is not set up yet.');
  if (!(await deps.hit(`withings_connect_${uid}`, 20, 3_600_000))) {
    throw new AccountError('resource-exhausted', 'Too many attempts. Try again in an hour.');
  }
  const random = deps.random ?? randomBytes;
  const state = b64url(random(32));
  const now = (deps.now ?? Date.now)();
  const h = stateHash(state);
  await deps.store.createAttempt(h, { uid, createdAt: now, expiresAt: now + ATTEMPT_MS, status: 'pending', error: null });
  const qs = new URLSearchParams({
    response_type: 'code',
    client_id: deps.config.clientId,
    redirect_uri: deps.config.redirectUri,
    scope: SCOPE,
    state,
  });
  log.info('withings connect started', { uid });
  return { authorizeUrl: `${AUTHORIZE_URL}?${qs}`, attempt: h, expiresAt: now + ATTEMPT_MS };
}

export interface CallbackDeps {
  store: WithingsStore;
  sources: Pick<SourceStoreDeps, 'meta' | 'data'>;
  crypter: Crypter;
  client: WithingsClient;
  config: WithingsConfig;
  enqueueSync: (uid: string) => Promise<void>;
  now?: () => number;
}

const back = (status: 'ok' | 'denied' | 'error') => `${APP_RETURN}?status=${status}`;
const one = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');

/** Handles Withings' OAuth redirect. Returns the app callback URL (never includes secrets). */
export async function withingsCallback(deps: CallbackDeps, query: Record<string, unknown>): Promise<string> {
  const now = (deps.now ?? Date.now)();
  const state = one(query.state);
  if (!state || state.length > 200) return back('error');
  const h = stateHash(state);
  const attempt = await deps.store.takeAttempt(h, now);
  if (!attempt) {
    log.info('withings connect failed', { code: 'state' });
    return back('error');
  }
  const uid = attempt.uid;
  const finish = async (status: WithingsAttemptStatus, error: string | null) => {
    await deps.store.finishAttempt(h, status, error);
  };

  if (one(query.error)) {
    log.info('withings connect failed', { uid, code: 'denied' });
    await finish('denied', 'denied');
    return back('denied');
  }
  const code = one(query.code);
  if (!code || code.length > 500) {
    await finish('error', 'try_again');
    return back('error');
  }

  let grant;
  try {
    grant = await deps.client.exchangeCode({
      clientId: deps.config.clientId,
      clientSecret: deps.config.clientSecret,
      redirectUri: deps.config.redirectUri,
      code,
    });
  } catch (err) {
    const c = err instanceof WithingsError ? err.code : 'internal';
    log.info('withings connect failed', { uid, code: c });
    if (c === 'changed') {
      log.warn('withings problem', { uid, job: 'withingsCallback', check: 'changed', note: err instanceof WithingsError ? err.detail : undefined });
    }
    await finish('error', 'try_again');
    return back('error');
  }

  try {
    const tokens = await deps.crypter.encrypt(uid, JSON.stringify(grant));
    const res = await deps.store.connect(uid, { tokens, scope: [...SCOPES] }, now);
    if (!res) {
      await finish('error', 'account');
      return back('error');
    }
    if (res.prevVersion > 0) {
      await purgeProvider(deps.sources, uid, 'withings', res.prevVersion).catch((err: { code?: string }) =>
        log.warn('withings problem', { uid, job: 'withingsCallback', check: 'purge_prev_failed', code: err.code ?? 'internal' }),
      );
    }
  } catch (err) {
    log.warn('withings problem', { uid, job: 'withingsCallback', check: (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal' });
    await finish('error', 'try_again');
    return back('error');
  }

  log.info('withings connected', { uid });
  await deps.enqueueSync(uid).catch((err: { code?: string }) =>
    log.warn('withings problem', { uid, job: 'withingsCallback', check: 'enqueue_failed', code: err.code ?? 'internal' }),
  );
  await finish('ok', null);
  return back('ok');
}

export async function withingsConnectResult(
  store: WithingsStore,
  uid: string,
  value: unknown,
  offered: boolean,
  now: () => number = Date.now,
): Promise<{ status: WithingsAttemptStatus | 'expired'; error: string | null; withings: WithingsStatusView }> {
  const attempt = (value as { attempt?: unknown } | null)?.attempt;
  if (typeof attempt !== 'string' || !/^[0-9a-f]{64}$/.test(attempt)) {
    throw new AccountError('invalid-argument', 'attempt is required.');
  }
  const a = await store.getAttempt(attempt);
  if (!a || a.uid !== uid) throw new AccountError('not-found', 'No such sign-in.');
  const status = a.status === 'pending' && a.expiresAt < now() ? 'expired' : a.status;
  return { status, error: a.error, withings: await withingsStatus(store, uid, offered) };
}

export async function disconnectWithings(
  deps: {
    store: WithingsStore;
    sources: Pick<SourceStoreDeps, 'meta' | 'data'>;
    enqueueRevoke: (uid: string) => Promise<void>;
    now?: () => number;
  },
  uid: string,
): Promise<{ ok: true }> {
  const d = await deps.store.beginDisconnect(uid, (deps.now ?? Date.now)());
  if (d) {
    // connVersion was atomically bumped in beginDisconnect, fencing any in-flight sync before purgeProvider runs.
    await purgeProvider(deps.sources, uid, 'withings', d.oldVersion);
    if (d.hasTokens) {
      try {
        await deps.enqueueRevoke(uid);
      } catch (err) {
        log.warn('withings problem', { uid, job: 'disconnectWithings', check: 'enqueue_revoke_failed', code: (err as { code?: string }).code ?? 'internal' });
        await deps.store.finishDisconnect(uid, d.disconnectVersion);
      }
    } else {
      await deps.store.finishDisconnect(uid, d.disconnectVersion);
    }
    log.info('withings disconnected', { uid });
  }
  return { ok: true };
}

/** Account deletion: queue token revocation at Withings before users/{uid} is deleted. */
export async function withingsBeforeDelete(
  deps: { store: WithingsStore; enqueueRevokeToken: (uid: string, tokens: string) => Promise<void> },
  uid: string,
): Promise<void> {
  const c = await deps.store.getConnection(uid);
  if (c?.tokens && !c.sample) {
    await deps.enqueueRevokeToken(uid, c.tokens);
  }
}

export async function withingsStatus(store: WithingsStore, uid: string, offered: boolean): Promise<WithingsStatusView> {
  const c = await store.getConnection(uid);
  if (!c || c.status === 'disconnecting' || c.status === 'disconnected') {
    return { offered, connected: false, status: null, errorCode: null, lastSyncAt: null, workouts: 0, days: 0 };
  }
  return {
    offered: true,
    connected: true,
    status: c.status,
    errorCode: c.errorCode,
    lastSyncAt: c.lastSyncAt,
    workouts: c.workouts,
    days: c.days,
  };
}
