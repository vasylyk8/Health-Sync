/**
 * Connecting Wahoo with official OAuth 2.0 (docs/integrations/plans/wahoo.md).
 *
 *   1. App calls startWahooConnect: KROK creates a single-use state (stored hashed for 10 min) and returns
 *      Wahoo's authorize URL with scopes `user_read workouts_read power_zones_read offline_data`.
 *   2. User signs in at Wahoo -> redirects to /connect/wahoo/callback.
 *   3. Callback consumes state once, exchanges code for access+refresh tokens, calls GET /v1/user for numeric id
 *      (for webhook routing; never stores PII), encrypts tokens (KMS key `krok/wahoo-token`, purpose `krok-wahoo`,
 *      bound to uid), stores connection, and enqueues initial sync. Redirects to `krok-connect://wahoo?status=...`.
 *   4. App calls wahooConnectResult to read the outcome.
 */
import { createHash, randomBytes } from 'node:crypto';
import { AccountError } from '../account.js';
import { isReviewerUid } from '../config.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { purgeProvider, type SourceStoreDeps } from '../sources/store.js';
import { WAHOO_BASE, WahooClient, WahooError } from './client.js';
import {
  ATTEMPT_MS,
  type WahooAttemptStatus,
  type WahooStatus,
  type WahooStore,
  type WahooSyncError,
} from './store.js';
import { log } from '../log.js';

export const SCOPES = ['user_read', 'workouts_read', 'power_zones_read', 'offline_data'] as const;
export const SCOPE_STRING = SCOPES.join(' ');
export const AUTHORIZE_URL = `${WAHOO_BASE}/oauth/authorize`;
export const APP_RETURN = 'krok-connect://wahoo';

export interface WahooConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface WahooStatusView {
  offered: boolean;
  connected: boolean;
  status: WahooStatus | null;
  errorCode: WahooSyncError | null;
  lastSyncAt: number | null;
  workouts: number;
  days: number;
}

/**
 * Offered to everyone once WAHOO_ENABLED is on; before that only to listed test accounts (first 8 hex chars of
 * sha256(uid)). Never offered to the review account (which uses sample data) or the synthetic monitor.
 */
export function wahooOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (isReviewerUid(uid) || uid.startsWith('synthetic-')) return false;
  if (enabled) return true;
  const label = createHash('sha256').update(uid).digest('hex').slice(0, 8);
  return testers.split(',').map((t) => t.trim()).filter(Boolean).includes(label);
}

const b64url = (b: Buffer) => b.toString('base64url');
export const stateHash = (state: string) => createHash('sha256').update(state).digest('hex');

export interface StartDeps {
  store: WahooStore;
  config: WahooConfig;
  hit: (key: string, limit: number, windowMs: number) => Promise<boolean>;
  now?: () => number;
  random?: (n: number) => Buffer;
}

export async function startWahooConnect(
  deps: StartDeps,
  uid: string,
  offered: boolean,
): Promise<{ authorizeUrl: string; attempt: string; expiresAt: number }> {
  if (!offered) throw new AccountError('failed-precondition', 'Wahoo is not available yet.');
  if (!deps.config.clientId || !deps.config.redirectUri) throw new AccountError('unavailable', 'Wahoo is not set up yet.');
  if (!(await deps.hit(`wahoo_connect_${uid}`, 20, 3_600_000))) {
    throw new AccountError('resource-exhausted', 'Too many attempts. Try again in an hour.');
  }
  const random = deps.random ?? randomBytes;
  const state = b64url(random(32));
  const now = (deps.now ?? Date.now)();
  const h = stateHash(state);
  await deps.store.createAttempt(h, { uid, createdAt: now, expiresAt: now + ATTEMPT_MS, status: 'pending', error: null });
  const qs = new URLSearchParams({
    client_id: deps.config.clientId,
    redirect_uri: deps.config.redirectUri,
    scope: SCOPE_STRING,
    response_type: 'code',
    state,
  });
  log.info('wahoo connect started', { uid });
  return { authorizeUrl: `${AUTHORIZE_URL}?${qs}`, attempt: h, expiresAt: now + ATTEMPT_MS };
}

export interface CallbackDeps {
  store: WahooStore;
  sources: Pick<SourceStoreDeps, 'meta' | 'data'>;
  crypter: Crypter;
  client: WahooClient;
  config: WahooConfig;
  enqueueSync: (uid: string) => Promise<void>;
  now?: () => number;
}

const back = (status: 'ok' | 'denied' | 'error') => `${APP_RETURN}?status=${status}`;
const one = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');

export async function wahooCallback(deps: CallbackDeps, query: Record<string, unknown>): Promise<string> {
  const now = (deps.now ?? Date.now)();
  const state = one(query.state);
  if (!state || state.length > 200) return back('error');
  const h = stateHash(state);
  const attempt = await deps.store.takeAttempt(h, now);
  if (!attempt) {
    log.info('wahoo connect failed', { code: 'state' });
    return back('error');
  }
  const uid = attempt.uid;
  const finish = async (status: WahooAttemptStatus, error: string | null) => {
    await deps.store.finishAttempt(h, status, error);
  };

  if (one(query.error)) {
    log.info('wahoo connect failed', { uid, code: 'denied' });
    await finish('denied', 'denied');
    return back('denied');
  }
  const code = one(query.code);
  if (!code || code.length > 500) {
    await finish('error', 'try_again');
    return back('error');
  }

  let grant;
  let user;
  try {
    grant = await deps.client.exchangeCode({
      clientId: deps.config.clientId,
      clientSecret: deps.config.clientSecret,
      redirectUri: deps.config.redirectUri,
      code,
    });
    user = await deps.client.getUser(grant.accessToken);
  } catch (err) {
    const c = err instanceof WahooError ? err.code : 'internal';
    log.info('wahoo connect failed', { uid, code: c });
    if (c === 'changed') {
      log.warn('wahoo problem', { uid, job: 'wahooCallback', check: 'changed', note: err instanceof WahooError ? err.detail : undefined });
    }
    await finish('error', 'try_again');
    return back('error');
  }

  try {
    const tokens = await deps.crypter.encrypt(uid, JSON.stringify(grant));
    const res = await deps.store.connect(uid, { tokens, providerUserId: String(user.id), scope: [...SCOPES] }, now);
    if (!res) {
      await finish('error', 'account');
      return back('error');
    }
    if (res.prevVersion > 0) {
      await purgeProvider(deps.sources, uid, 'wahoo', res.prevVersion).catch((err: { code?: string }) =>
        log.warn('wahoo problem', { uid, job: 'wahooCallback', check: 'purge_prev_failed', code: err.code ?? 'internal' }),
      );
    }
  } catch (err) {
    log.warn('wahoo problem', { uid, job: 'wahooCallback', check: (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal' });
    await finish('error', 'try_again');
    return back('error');
  }

  log.info('wahoo connected', { uid });
  await deps.enqueueSync(uid).catch((err: { code?: string }) =>
    log.warn('wahoo problem', { uid, job: 'wahooCallback', check: 'enqueue_failed', code: err.code ?? 'internal' }),
  );
  await finish('ok', null);
  return back('ok');
}

export async function wahooConnectResult(
  store: WahooStore,
  uid: string,
  value: unknown,
  offered: boolean,
  now: () => number = Date.now,
): Promise<{ status: WahooAttemptStatus | 'expired'; error: string | null; wahoo: WahooStatusView }> {
  const attempt = (value as { attempt?: unknown } | null)?.attempt;
  if (typeof attempt !== 'string' || !/^[0-9a-f]{64}$/.test(attempt)) {
    throw new AccountError('invalid-argument', 'attempt is required.');
  }
  const a = await store.getAttempt(attempt);
  if (!a || a.uid !== uid) throw new AccountError('not-found', 'No such sign-in.');
  const status = a.status === 'pending' && a.expiresAt < now() ? 'expired' : a.status;
  return { status, error: a.error, wahoo: await wahooStatus(store, uid, offered) };
}

export async function disconnectWahoo(
  deps: {
    store: WahooStore;
    sources: Pick<SourceStoreDeps, 'meta' | 'data'>;
    enqueueRevoke: (uid: string, disconnectVersion: number) => Promise<void>;
    now?: () => number;
  },
  uid: string,
): Promise<{ disconnected: true }> {
  const now = (deps.now ?? Date.now)();
  const res = await deps.store.beginDisconnect(uid, now);
  if (!res) return { disconnected: true };
  await purgeProvider(deps.sources, uid, 'wahoo', res.oldVersion);
  if (res.hasTokens) {
    await deps.enqueueRevoke(uid, res.disconnectVersion).catch((err: { code?: string }) =>
      log.warn('wahoo problem', { uid, job: 'disconnectWahoo', check: 'enqueue_revoke_failed', code: err.code ?? 'internal' }),
    );
  } else {
    await deps.store.finishDisconnect(uid, res.disconnectVersion);
  }
  log.info('wahoo disconnected', { uid });
  return { disconnected: true };
}

/** Called before account deletion so the decrypt-only sync identity can revoke Wahoo permissions. */
export async function wahooBeforeDelete(
  deps: { store: WahooStore; enqueueRevokeToken: (uid: string, tokens: string) => Promise<void> },
  uid: string,
): Promise<void> {
  const conn = await deps.store.getConnection(uid);
  if (!conn || !conn.tokens || conn.sample || conn.status === 'disconnected') return;
  await deps.enqueueRevokeToken(uid, conn.tokens).catch((err: { code?: string }) =>
    log.warn('wahoo problem', { uid, job: 'wahooBeforeDelete', check: 'enqueue_revoke_failed', code: err.code ?? 'internal' }),
  );
}

export async function wahooStatus(store: WahooStore, uid: string, offered: boolean): Promise<WahooStatusView> {
  const c = await store.getConnection(uid);
  if (!c || c.status === 'disconnecting' || c.status === 'disconnected') {
    return { offered, connected: false, status: null, errorCode: null, lastSyncAt: null, workouts: 0, days: 0 };
  }
  return {
    offered,
    connected: true,
    status: c.status,
    errorCode: c.errorCode,
    lastSyncAt: c.lastSyncAt,
    workouts: c.workouts,
    days: c.days,
  };
}
