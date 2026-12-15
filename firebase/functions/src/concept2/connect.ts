/**
 * Connecting Concept2 Logbook with OAuth2 (docs/integrations/plans/concept2.md). KROK never sees the user's password.
 *
 *   1. The app calls startConcept2Connect: KROK creates a single-use state (stored hashed for 10 minutes) and returns
 *      Concept2's authorize URL with scope `results:read` ONLY (no user:read / profile PII).
 *   2. The user signs in at Concept2, which redirects to /connect/concept2/callback.
 *   3. The callback consumes state once, exchanges code for access+refresh tokens, encrypts them (Cloud KMS key
 *      `krok/concept2-token`, purpose `krok-concept2`, bound to uid), stores the connection, and enqueues the initial sync.
 *      Redirects to `krok-connect://concept2?status=ok|denied|error` (never any secret in the URL).
 *   4. The app calls concept2ConnectResult to read the outcome.
 *
 * These run as the shared runtime account, which may encrypt tokens but never decrypt them.
 */
import { createHash, randomBytes } from 'node:crypto';
import { AccountError } from '../account.js';
import { isReviewerUid } from '../config.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { purgeProvider, type SourceStoreDeps } from '../sources/store.js';
import { Concept2Client, Concept2Error } from './client.js';
import {
  ATTEMPT_MS,
  type Concept2AttemptStatus,
  type Concept2Status,
  type Concept2Store,
  type Concept2SyncError,
} from './store.js';
import { log } from '../log.js';

export const SCOPE = 'results:read';
export const AUTHORIZE_URL = 'https://log.concept2.com/oauth/authorize';
export const APP_RETURN = 'krok-connect://concept2';

export interface Concept2Config {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface Concept2StatusView {
  offered: boolean;
  connected: boolean;
  status: Concept2Status | null;
  errorCode: Concept2SyncError | null;
  lastSyncAt: number | null;
  workouts: number;
}

/**
 * Offered to everyone once CONCEPT2_ENABLED is on; before that only to listed test accounts (first 8 hex chars of
 * sha256(uid)). Never offered to the review account (which uses sample data) or the synthetic monitor.
 */
export function concept2OfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (isReviewerUid(uid) || uid.startsWith('synthetic-')) return false;
  if (enabled) return true;
  const label = createHash('sha256').update(uid).digest('hex').slice(0, 8);
  return testers.split(',').map((t) => t.trim()).filter(Boolean).includes(label);
}

const b64url = (b: Buffer) => b.toString('base64url');
export const stateHash = (state: string) => createHash('sha256').update(state).digest('hex');

export interface StartDeps {
  store: Concept2Store;
  config: Concept2Config;
  hit: (key: string, limit: number, windowMs: number) => Promise<boolean>;
  now?: () => number;
  random?: (n: number) => Buffer;
}

export async function startConcept2Connect(
  deps: StartDeps,
  uid: string,
  offered: boolean,
): Promise<{ authorizeUrl: string; attempt: string; expiresAt: number }> {
  if (!offered) throw new AccountError('failed-precondition', 'Concept2 is not available yet.');
  if (!deps.config.clientId || !deps.config.redirectUri) throw new AccountError('unavailable', 'Concept2 is not set up yet.');
  if (!(await deps.hit(`concept2_connect_${uid}`, 20, 3_600_000))) {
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
    scope: SCOPE,
    response_type: 'code',
    state,
  });
  log.info('concept2 connect started', { uid });
  return { authorizeUrl: `${AUTHORIZE_URL}?${qs}`, attempt: h, expiresAt: now + ATTEMPT_MS };
}

export interface CallbackDeps {
  store: Concept2Store;
  sources: Pick<SourceStoreDeps, 'meta' | 'data'>;
  crypter: Crypter;
  client: Concept2Client;
  config: Concept2Config;
  enqueueSync: (uid: string) => Promise<void>;
  now?: () => number;
}

const back = (status: 'ok' | 'denied' | 'error') => `${APP_RETURN}?status=${status}`;
const one = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');

/** Handles Concept2's OAuth redirect. Returns the app callback URL (never includes secrets). */
export async function concept2Callback(deps: CallbackDeps, query: Record<string, unknown>): Promise<string> {
  const now = (deps.now ?? Date.now)();
  const state = one(query.state);
  if (!state || state.length > 200) return back('error');
  const h = stateHash(state);
  const attempt = await deps.store.takeAttempt(h, now);
  if (!attempt) {
    log.info('concept2 connect failed', { code: 'state' });
    return back('error');
  }
  const uid = attempt.uid;
  const finish = async (status: Concept2AttemptStatus, error: string | null) => {
    await deps.store.finishAttempt(h, status, error);
  };

  if (one(query.error)) {
    log.info('concept2 connect failed', { uid, code: 'denied' });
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
      scope: SCOPE,
    });
  } catch (err) {
    const c = err instanceof Concept2Error ? err.code : 'internal';
    log.info('concept2 connect failed', { uid, code: c });
    if (c === 'changed') {
      log.warn('concept2 problem', { uid, job: 'concept2Callback', check: 'changed', note: err instanceof Concept2Error ? err.detail : undefined });
    }
    await finish('error', 'try_again');
    return back('error');
  }

  try {
    const tokens = await deps.crypter.encrypt(uid, JSON.stringify(grant));
    const res = await deps.store.connect(uid, { tokens, scope: [SCOPE] }, now);
    if (!res) {
      await finish('error', 'account');
      return back('error');
    }
    if (res.prevVersion > 0) {
      await purgeProvider(deps.sources, uid, 'concept2', res.prevVersion).catch((err: { code?: string }) =>
        log.warn('concept2 problem', { uid, job: 'concept2Callback', check: 'purge_prev_failed', code: err.code ?? 'internal' }),
      );
    }
  } catch (err) {
    log.warn('concept2 problem', { uid, job: 'concept2Callback', check: (err as { name?: string }).name === 'CryptoError' ? 'crypto' : 'internal' });
    await finish('error', 'try_again');
    return back('error');
  }

  log.info('concept2 connected', { uid });
  await deps.enqueueSync(uid).catch((err: { code?: string }) =>
    log.warn('concept2 problem', { uid, job: 'concept2Callback', check: 'enqueue_failed', code: err.code ?? 'internal' }),
  );
  await finish('ok', null);
  return back('ok');
}

export async function concept2ConnectResult(
  store: Concept2Store,
  uid: string,
  value: unknown,
  offered: boolean,
  now: () => number = Date.now,
): Promise<{ status: Concept2AttemptStatus | 'expired'; error: string | null; concept2: Concept2StatusView }> {
  const attempt = (value as { attempt?: unknown } | null)?.attempt;
  if (typeof attempt !== 'string' || !/^[0-9a-f]{64}$/.test(attempt)) {
    throw new AccountError('invalid-argument', 'attempt is required.');
  }
  const a = await store.getAttempt(attempt);
  if (!a || a.uid !== uid) throw new AccountError('not-found', 'No such sign-in.');
  const status = a.status === 'pending' && a.expiresAt < now() ? 'expired' : a.status;
  return { status, error: a.error, concept2: await concept2Status(store, uid, offered) };
}

export async function disconnectConcept2(
  deps: { store: Concept2Store; sources: Pick<SourceStoreDeps, 'meta' | 'data'>; now?: () => number },
  uid: string,
): Promise<{ ok: true }> {
  const d = await deps.store.beginDisconnect(uid, (deps.now ?? Date.now)());
  if (d) {
    // connVersion was atomically bumped in beginDisconnect, fencing any in-flight sync before purgeProvider runs.
    await purgeProvider(deps.sources, uid, 'concept2', d.oldVersion);
    await deps.store.finishDisconnect(uid, d.disconnectVersion);
    log.info('concept2 disconnected', { uid });
  }
  return { ok: true };
}

export async function concept2Status(store: Concept2Store, uid: string, offered: boolean): Promise<Concept2StatusView> {
  const c = await store.getConnection(uid);
  if (!c || c.status === 'disconnecting' || c.status === 'disconnected') {
    return { offered, connected: false, status: null, errorCode: null, lastSyncAt: null, workouts: 0 };
  }
  return {
    offered: true,
    connected: true,
    status: c.status,
    errorCode: c.errorCode,
    lastSyncAt: c.lastSyncAt,
    workouts: c.workouts,
  };
}
