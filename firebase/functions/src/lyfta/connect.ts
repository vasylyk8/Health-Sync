/**
 * Connecting Lyfta with OAuth 2.0 + PKCE (docs/integrations/plans/lyfta.md).
 * KROK never sees the user's Lyfta password.
 *
 *   1. App calls startLyftaConnect -> single-use hashed state + PKCE S256 verifier, returns Lyfta authorize URL (scope training:read).
 *   2. User signs in and approves at Lyfta -> redirected to /connect/lyfta/callback.
 *   3. Callback consumes state once, exchanges code with PKCE verifier, verifies training:read scope, encrypts tokens with
 *      KMS, creates connection, enqueues initial sync, and redirects to krok-connect://lyfta?status=...
 *   4. App reads the result via lyftaConnectResult (only the account that started it can).
 */
import { createHash, randomBytes } from 'node:crypto';
import { AccountError } from '../account.js';
import { isReviewerUid } from '../config.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { log } from '../log.js';
import { purgeProvider, type SourceStoreDeps } from '../sources/store.js';
import { LYFTA_OAUTH_BASE, LyftaClient, LyftaError } from './client.js';
import { ATTEMPT_MS, type LyftaAttemptStatus, type LyftaStatus, type LyftaStore, type LyftaSyncError } from './store.js';

export const SCOPE = 'training:read';
export const AUTHORIZE_URL = `${LYFTA_OAUTH_BASE}/oauth/authorize`;
export const APP_RETURN = 'krok-connect://lyfta';

export interface LyftaConfig {
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
}

export interface LyftaStatusView {
  offered: boolean;
  connected: boolean;
  status: LyftaStatus | null;
  errorCode: LyftaSyncError | null;
  lastSyncAt: number | null;
  workouts: number;
}

/**
 * Offered to everyone once LYFTA_ENABLED is on; before that only to listed test accounts (first 8 hex chars of sha256(uid)).
 * Never offered to the reviewer account or synthetic monitor.
 */
export function lyftaOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (isReviewerUid(uid) || uid.startsWith('synthetic-')) return false;
  if (enabled) return true;
  const label = createHash('sha256').update(uid).digest('hex').slice(0, 8);
  return testers.split(',').map((t) => t.trim()).filter(Boolean).includes(label);
}

const b64url = (b: Buffer) => b.toString('base64url');
export const stateHash = (state: string) => createHash('sha256').update(state).digest('hex');

export interface StartDeps {
  store: LyftaStore;
  config: LyftaConfig;
  hit: (key: string, limit: number, windowMs: number) => Promise<boolean>;
  now?: () => number;
  random?: (n: number) => Buffer;
}

export async function startLyftaConnect(deps: StartDeps, uid: string, offered: boolean): Promise<{ authorizeUrl: string; attempt: string; expiresAt: number }> {
  if (!offered) throw new AccountError('failed-precondition', 'Lyfta is not available yet.');
  if (!deps.config.clientId || !deps.config.redirectUri) throw new AccountError('unavailable', 'Lyfta is not set up yet.');
  if (!(await deps.hit(`lyfta_connect_${uid}`, 20, 3_600_000))) throw new AccountError('resource-exhausted', 'Too many attempts. Try again in an hour.');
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
    scope: SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    response_type: 'code',
  });
  log.info('lyfta connect started', { uid });
  return { authorizeUrl: `${AUTHORIZE_URL}?${qs}`, attempt: h, expiresAt: now + ATTEMPT_MS };
}

export interface CallbackDeps {
  store: LyftaStore;
  crypter: Crypter;
  client: LyftaClient;
  config: LyftaConfig;
  enqueueSync: (uid: string) => Promise<void>;
  purgeOld?: (uid: string, oldVersion: number) => Promise<void>;
  now?: () => number;
}

const back = (status: 'ok' | 'denied' | 'error') => `${APP_RETURN}?status=${status}`;
const one = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');

export async function lyftaCallback(deps: CallbackDeps, query: Record<string, unknown>): Promise<string> {
  const now = (deps.now ?? Date.now)();
  const state = one(query.state);
  if (!state || state.length > 200) return back('error');
  const h = stateHash(state);
  const attempt = await deps.store.takeAttempt(h, now);
  if (!attempt) {
    log.info('lyfta connect failed', { code: 'state' });
    return back('error');
  }
  const uid = attempt.uid;
  const finish = async (status: LyftaAttemptStatus, error: string | null) => { await deps.store.finishAttempt(h, status, error); };

  if (one(query.error)) {
    log.info('lyfta connect failed', { uid, code: 'denied' });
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
      verifier: attempt.verifier,
    });
  } catch (err) {
    const c = err instanceof LyftaError ? err.code : 'internal';
    log.info('lyfta connect failed', { uid, code: c });
    if (c === 'changed') log.warn('lyfta problem', { uid, job: 'lyftaCallback', check: 'changed', note: err instanceof LyftaError ? err.detail : undefined });
    await finish('error', 'try_again');
    return back('error');
  }

  // If the token response lists scopes, ensure training:read was granted.
  if (grant.scope.length > 0 && !grant.scope.includes(SCOPE)) {
    log.info('lyfta connect failed', { uid, code: 'wrong_scope' });
    await deps.client.revoke(grant.accessToken, deps.config.clientId, deps.config.clientSecret).catch(() => undefined);
    await finish('error', 'wrong_scope');
    return back('error');
  }

  const effectiveScope = grant.scope.length > 0 ? grant.scope : [SCOPE];
  try {
    const payload = JSON.stringify({
      accessToken: grant.accessToken,
      refreshToken: grant.refreshToken,
      expiresAt: now + grant.expiresIn * 1000,
    });
    const tokens = await deps.crypter.encrypt(uid, payload);
    const res = await deps.store.connect(uid, { tokens, scope: effectiveScope }, now);
    if (!res) {
      await deps.client.revoke(grant.accessToken, deps.config.clientId, deps.config.clientSecret).catch(() => undefined);
      await finish('error', 'account');
      return back('error');
    }
    if (res.prevVersion > 0 && deps.purgeOld) {
      await deps.purgeOld(uid, res.prevVersion).catch(() => undefined);
    }
    await deps.enqueueSync(uid).catch((err) => {
      log.warn('lyfta problem', { uid, job: 'lyftaCallback', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' });
    });
    await finish('ok', null);
    log.info('lyfta connected', { uid, connVersion: res.guard.connVersion });
    return back('ok');
  } catch (err) {
    log.warn('lyfta problem', { uid, job: 'lyftaCallback', check: 'store_failed', code: (err as { code?: string }).code ?? 'internal' });
    await deps.client.revoke(grant.accessToken, deps.config.clientId, deps.config.clientSecret).catch(() => undefined);
    await finish('error', 'try_again');
    return back('error');
  }
}

export async function lyftaConnectResult(
  store: LyftaStore,
  uid: string,
  data: unknown,
  offered: boolean,
): Promise<{ status: LyftaAttemptStatus; error: string | null; lyfta: LyftaStatusView }> {
  const attemptId = typeof (data as { attempt?: unknown })?.attempt === 'string' ? (data as { attempt: string }).attempt : '';
  if (!/^[a-f0-9]{64}$/.test(attemptId)) throw new AccountError('invalid-argument', 'Missing connect attempt.');
  const a = await store.getAttempt(attemptId);
  if (!a || a.uid !== uid) throw new AccountError('not-found', 'Connect attempt not found.');
  return { status: a.status, error: a.error, lyfta: await lyftaStatus(store, uid, offered) };
}

export async function lyftaStatus(store: LyftaStore, uid: string, offered: boolean): Promise<LyftaStatusView> {
  const conn = await store.getConnection(uid);
  if (!conn || conn.status === 'disconnecting' || conn.status === 'disconnected') {
    return { offered, connected: false, status: null, errorCode: null, lastSyncAt: null, workouts: 0 };
  }
  return {
    offered: offered || true,
    connected: true,
    status: conn.status,
    errorCode: conn.errorCode,
    lastSyncAt: conn.lastSyncAt,
    workouts: conn.workouts,
  };
}

export interface DisconnectDeps {
  store: LyftaStore;
  sources: Pick<SourceStoreDeps, 'meta' | 'data'>;
  enqueueRevokeToken: (uid: string, encryptedTokens: string) => Promise<void>;
  now?: () => number;
}

export async function disconnectLyfta(deps: DisconnectDeps, uid: string): Promise<{ ok: true }> {
  if (isReviewerUid(uid)) throw new AccountError('failed-precondition', 'Cannot disconnect sample account.');
  const now = (deps.now ?? Date.now)();
  const began = await deps.store.beginDisconnect(uid, now);
  if (!began) return { ok: true };
  if (began.tokens) {
    await deps.enqueueRevokeToken(uid, began.tokens).catch(() => undefined);
  }
  await purgeProvider(deps.sources, uid, 'lyfta', began.oldVersion);
  await deps.store.finishDisconnect(uid, began.disconnectVersion);
  log.info('lyfta disconnected', { uid });
  return { ok: true };
}

export async function lyftaBeforeDelete(
  deps: Pick<DisconnectDeps, 'store' | 'enqueueRevokeToken'>,
  uid: string,
): Promise<void> {
  if (isReviewerUid(uid)) return;
  const began = await deps.store.beginDisconnect(uid, Date.now()).catch(() => null);
  if (began?.tokens) {
    await deps.enqueueRevokeToken(uid, began.tokens).catch(() => undefined);
  }
}
