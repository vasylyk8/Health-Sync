/**
 * Connecting Google Health with Google OAuth 2.0 + PKCE (docs/integrations/plans/google-health.md).
 * KROK never sees the user's Google password.
 *
 *   1. The app calls startGoogleHealthConnect: a single-use state (stored hashed for 10 minutes) and a PKCE S256
 *      verifier; returns Google's consent URL with the three read-only Google Health scopes, access_type=offline and
 *      prompt=consent (so Google always returns a refresh token).
 *   2. The user signs in and approves at Google, which redirects to /connect/googlehealth/callback.
 *   3. The callback consumes the state once, exchanges the code (with the verifier), keeps only the scopes the user
 *      actually granted (Google lets people untick some), checks a Google Health account is linked, encrypts the tokens
 *      (Cloud KMS), stores the connection and queues the first sync. Redirects to krok-connect://googlehealth?status=...
 *   4. The app reads the outcome with googleHealthConnectResult (only the account that started it can).
 */
import { createHash, randomBytes } from 'node:crypto';
import { AccountError } from '../account.js';
import { isReviewerUid } from '../config.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { log } from '../log.js';
import { purgeProvider, type SourceStoreDeps } from '../sources/store.js';
import { GoogleHealthClient, GoogleHealthError } from './client.js';
import { ATTEMPT_MS, type GoogleHealthAttemptStatus, type GoogleHealthStatus, type GoogleHealthStore, type GoogleHealthSyncError } from './store.js';

const SCOPE_BASE = 'https://www.googleapis.com/auth/googlehealth.';
export const SCOPES = {
  activity: `${SCOPE_BASE}activity_and_fitness.readonly`,
  metrics: `${SCOPE_BASE}health_metrics_and_measurements.readonly`,
  sleep: `${SCOPE_BASE}sleep.readonly`,
} as const;
export const ALL_SCOPES: readonly string[] = Object.values(SCOPES);
export const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const APP_RETURN = 'krok-connect://googlehealth';

export interface GoogleHealthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface GoogleHealthStatusView {
  offered: boolean;
  connected: boolean;
  status: GoogleHealthStatus | null;
  errorCode: GoogleHealthSyncError | null;
  lastSyncAt: number | null;
  workouts: number;
  days: number;
  /** Which kinds of data the user let KROK read: activity, metrics, sleep. */
  granted: string[];
}

/**
 * Offered to everyone once GOOGLE_HEALTH_ENABLED is on; before that only to listed test accounts (first 8 hex chars of
 * sha256(uid)). Never offered to the review account or the synthetic monitor.
 */
export function googleHealthOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (isReviewerUid(uid) || uid.startsWith('synthetic-')) return false;
  if (enabled) return true;
  const label = createHash('sha256').update(uid).digest('hex').slice(0, 8);
  return testers.split(',').map((t) => t.trim()).filter(Boolean).includes(label);
}

const b64url = (b: Buffer) => b.toString('base64url');
export const stateHash = (state: string) => createHash('sha256').update(state).digest('hex');

/** Short names of the granted scopes (activity, metrics, sleep), for the app. */
export const grantedKinds = (scope: string[]) =>
  (Object.entries(SCOPES) as [string, string][]).filter(([, s]) => scope.includes(s)).map(([k]) => k);

export interface StartDeps {
  store: GoogleHealthStore;
  config: Pick<GoogleHealthConfig, 'clientId' | 'redirectUri'>;
  hit: (key: string, limit: number, windowMs: number) => Promise<boolean>;
  now?: () => number;
  random?: (n: number) => Buffer;
}

export async function startGoogleHealthConnect(deps: StartDeps, uid: string, offered: boolean): Promise<{ authorizeUrl: string; attempt: string; expiresAt: number }> {
  if (!offered) throw new AccountError('failed-precondition', 'Google Health is not available yet.');
  if (!deps.config.clientId || !deps.config.redirectUri) throw new AccountError('unavailable', 'Google Health is not set up yet.');
  if (!(await deps.hit(`googlehealth_connect_${uid}`, 20, 3_600_000))) throw new AccountError('resource-exhausted', 'Too many attempts. Try again in an hour.');
  const random = deps.random ?? randomBytes;
  const state = b64url(random(32));
  const verifier = b64url(random(48));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const now = (deps.now ?? Date.now)();
  const h = stateHash(state);
  await deps.store.createAttempt(h, { uid, verifier, createdAt: now, expiresAt: now + ATTEMPT_MS, status: 'pending', error: null });
  const qs = new URLSearchParams({
    client_id: deps.config.clientId,
    redirect_uri: deps.config.redirectUri,
    response_type: 'code',
    scope: ALL_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  log.info('googlehealth connect started', { uid });
  return { authorizeUrl: `${AUTHORIZE_URL}?${qs}`, attempt: h, expiresAt: now + ATTEMPT_MS };
}

export interface CallbackDeps {
  store: GoogleHealthStore;
  crypter: Crypter;
  client: GoogleHealthClient;
  config: GoogleHealthConfig;
  enqueueSync: (uid: string) => Promise<void>;
  purgeOld?: (uid: string, oldVersion: number) => Promise<void>;
  now?: () => number;
}

const back = (status: 'ok' | 'denied' | 'error') => `${APP_RETURN}?status=${status}`;
const one = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');

export async function googleHealthCallback(deps: CallbackDeps, query: Record<string, unknown>): Promise<string> {
  const now = (deps.now ?? Date.now)();
  const state = one(query.state);
  if (!state || state.length > 200) return back('error');
  const h = stateHash(state);
  const attempt = await deps.store.takeAttempt(h, now);
  if (!attempt) {
    log.info('googlehealth connect failed', { code: 'state' });
    return back('error');
  }
  const uid = attempt.uid;
  const finish = async (status: GoogleHealthAttemptStatus, error: string | null) => { await deps.store.finishAttempt(h, status, error); };

  if (one(query.error)) {
    log.info('googlehealth connect failed', { uid, code: 'denied' });
    await finish('denied', 'denied');
    return back('denied');
  }
  const code = one(query.code);
  if (!code || code.length > 1000 || !deps.config.clientSecret) {
    await finish('error', 'try_again');
    return back('error');
  }

  let grant;
  try {
    grant = await deps.client.exchangeCode({ ...deps.config, code, verifier: attempt.verifier });
  } catch (err) {
    const c = err instanceof GoogleHealthError ? err.code : 'internal';
    log.info('googlehealth connect failed', { uid, code: c });
    if (c === 'changed') log.warn('googlehealth problem', { uid, job: 'googleHealthCallback', check: 'changed', note: err instanceof GoogleHealthError ? err.detail : undefined });
    await finish('error', 'try_again');
    return back('error');
  }
  const revoke = () => deps.client.revoke(grant.refreshToken ?? grant.accessToken).catch(() => undefined);

  // Google lets people untick scopes: keep only the Google Health ones actually granted, and refuse when none is.
  const scope = grant.scope.filter((s) => ALL_SCOPES.includes(s));
  if (scope.length === 0 || !grant.refreshToken) {
    log.info('googlehealth connect failed', { uid, code: scope.length === 0 ? 'no_scope' : 'no_refresh_token' });
    await revoke();
    await finish('error', scope.length === 0 ? 'no_scope' : 'try_again');
    return back('error');
  }

  try {
    await deps.client.identity(grant.accessToken);
  } catch (err) {
    const c = err instanceof GoogleHealthError ? err.code : 'internal';
    log.info('googlehealth connect failed', { uid, code: c });
    await revoke();
    await finish('error', c === 'not_linked' ? 'not_linked' : 'try_again');
    return back('error');
  }

  try {
    const tokens = await deps.crypter.encrypt(uid, JSON.stringify({ accessToken: grant.accessToken, refreshToken: grant.refreshToken, expiresAt: now + grant.expiresIn * 1000 }));
    const res = await deps.store.connect(uid, { tokens, scope }, now);
    if (!res) {
      await revoke();
      await finish('error', 'account');
      return back('error');
    }
    if (res.prevVersion > 0 && deps.purgeOld) await deps.purgeOld(uid, res.prevVersion).catch(() => undefined);
    await deps.enqueueSync(uid).catch((err) => {
      log.warn('googlehealth problem', { uid, job: 'googleHealthCallback', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' });
    });
    await finish('ok', null);
    log.info('googlehealth connected', { uid, count: scope.length });
    return back('ok');
  } catch (err) {
    log.warn('googlehealth problem', { uid, job: 'googleHealthCallback', check: 'store_failed', code: (err as { code?: string }).code ?? 'internal' });
    await revoke();
    await finish('error', 'try_again');
    return back('error');
  }
}

export async function googleHealthConnectResult(
  store: GoogleHealthStore,
  uid: string,
  data: unknown,
  offered: boolean,
): Promise<{ status: GoogleHealthAttemptStatus; error: string | null; googleHealth: GoogleHealthStatusView }> {
  const attemptId = typeof (data as { attempt?: unknown })?.attempt === 'string' ? (data as { attempt: string }).attempt : '';
  if (!/^[a-f0-9]{64}$/.test(attemptId)) throw new AccountError('invalid-argument', 'Missing connect attempt.');
  const a = await store.getAttempt(attemptId);
  if (!a || a.uid !== uid) throw new AccountError('not-found', 'Connect attempt not found.');
  return { status: a.status, error: a.error, googleHealth: await googleHealthStatus(store, uid, offered) };
}

export async function googleHealthStatus(store: GoogleHealthStore, uid: string, offered: boolean): Promise<GoogleHealthStatusView> {
  const conn = await store.getConnection(uid);
  if (!conn || conn.status === 'disconnecting' || conn.status === 'disconnected') {
    return { offered, connected: false, status: null, errorCode: null, lastSyncAt: null, workouts: 0, days: 0, granted: [] };
  }
  return {
    offered: true,
    connected: true,
    status: conn.status,
    errorCode: conn.errorCode,
    lastSyncAt: conn.lastSyncAt,
    workouts: conn.workouts,
    days: conn.days ?? 0,
    granted: grantedKinds(conn.scope),
  };
}

export interface DisconnectDeps {
  store: GoogleHealthStore;
  sources: Pick<SourceStoreDeps, 'meta' | 'data'>;
  enqueueRevokeToken: (uid: string, encryptedTokens: string) => Promise<void>;
  now?: () => number;
}

/** Disconnect: fences any running sync (connVersion bump), deletes every Google Health record, then revokes at Google. */
export async function disconnectGoogleHealth(deps: DisconnectDeps, uid: string): Promise<{ ok: true }> {
  const now = (deps.now ?? Date.now)();
  const began = await deps.store.beginDisconnect(uid, now);
  if (!began) return { ok: true };
  if (began.tokens) {
    await deps.enqueueRevokeToken(uid, began.tokens).catch((err) =>
      log.warn('googlehealth problem', { uid, job: 'disconnectGoogleHealth', check: 'enqueue_revoke_failed', code: (err as { code?: string }).code ?? 'internal' }));
  }
  await purgeProvider(deps.sources, uid, 'googlehealth', began.oldVersion);
  await deps.store.finishDisconnect(uid, began.disconnectVersion);
  log.info('googlehealth disconnected', { uid });
  return { ok: true };
}

/** Account deletion: queue the revoke at Google with the encrypted tokens before users/{uid} is deleted. */
export async function googleHealthBeforeDelete(deps: Pick<DisconnectDeps, 'store' | 'enqueueRevokeToken'>, uid: string): Promise<void> {
  const began = await deps.store.beginDisconnect(uid, Date.now()).catch(() => null);
  if (began?.tokens) await deps.enqueueRevokeToken(uid, began.tokens).catch(() => undefined);
}
