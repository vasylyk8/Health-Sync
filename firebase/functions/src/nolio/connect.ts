/**
 * Nolio OAuth 2.0 + PKCE connect/callback/disconnect/status handlers.
 * Feature-flagged behind `NOLIO_ENABLED` (default false) and `NOLIO_TESTERS`.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AccountError, featureOfferedTo } from '../account.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { parseSendSettings } from '../intervals/upload.js';
import { RECENT_DAYS, RECENT_MAX } from '../strava/store.js';
import { log } from '../log.js';
import { hasRequiredNolioScopes, NolioError, type NolioClient, type NolioTokenSet } from './client.js';
import { DEFAULT_SEND, type DeliveryState, type NolioStore, type SendSettings } from './store.js';

const ATTEMPT_TTL_MS = 10 * 60_000;
const ATTEMPT_EXPIRE_MS = 86_400_000;
const RECENT_STATUS_LIMIT = 50;

export const nolioOfferedTo = featureOfferedTo;

export interface NolioStatusPayload {
  offered: boolean;
  connected: boolean;
  status: string | null;
  errorCode: string | null;
  connectedAt: number | null;
  connVersion: number;
  send: SendSettings;
  recent: Array<{ workoutId: string; state: DeliveryState; reason: string | null; updatedAt: number }>;
  recentDays: number;
  recentMax: number;
}

export async function nolioStatus(store: NolioStore, uid: string, offered: boolean): Promise<NolioStatusPayload> {
  const conn = await store.get(uid);
  if (!conn || conn.status === 'disconnecting') {
    return {
      offered,
      connected: false,
      status: null,
      errorCode: null,
      connectedAt: null,
      connVersion: 0,
      send: DEFAULT_SEND,
      recent: [],
      recentDays: RECENT_DAYS,
      recentMax: RECENT_MAX,
    };
  }
  const recent = (await store.recentDeliveries(uid, RECENT_STATUS_LIMIT))
    .filter((d) => d.state !== 'claimed')
    .map((d) => ({ workoutId: d.workoutId, state: d.state, reason: d.reason, updatedAt: d.updatedAt }));
  return {
    offered,
    connected: true,
    status: conn.status,
    errorCode: conn.errorCode,
    connectedAt: conn.connectedAt,
    connVersion: conn.connVersion,
    send: conn.send ?? DEFAULT_SEND,
    recent,
    recentDays: RECENT_DAYS,
    recentMax: RECENT_MAX,
  };
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export interface NolioConnectDeps {
  store: NolioStore;
  client: NolioClient;
  crypter: Crypter;
  clientId: string;
  clientSecret: () => Promise<string>;
  redirectUri: string;
  enqueueRevoke: (uid: string, encryptedTokens: string) => Promise<void>;
  now: () => number;
}

export async function startNolioConnect(deps: NolioConnectDeps, uid: string, offered: boolean): Promise<{ attempt: string; url: string }> {
  if (!offered) throw new AccountError('failed-precondition', 'Nolio is not enabled for this account.');
  if (!deps.clientId) throw new AccountError('failed-precondition', 'Nolio client ID is not configured.');
  const attemptId = randomBytes(16).toString('hex');
  const nonce = randomBytes(16).toString('hex');
  const state = `${attemptId}.${nonce}`;
  const codeVerifier = randomBytes(48).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  const now = deps.now();
  await deps.store.createAttempt(attemptId, {
    uid,
    stateHash: sha256(state),
    codeVerifier,
    expiresAt: now + ATTEMPT_TTL_MS,
    expireAt: new Date(now + ATTEMPT_EXPIRE_MS),
    outcome: 'pending',
    createdAt: now,
  });
  const url = deps.client.authorizeUrl({ clientId: deps.clientId, redirectUri: deps.redirectUri, state, codeChallenge });
  return { attempt: attemptId, url };
}

export async function handleNolioCallback(
  deps: NolioConnectDeps,
  query: { state?: unknown; code?: unknown; error?: unknown },
): Promise<{ status: number; outcome: 'ok' | 'cancelled' | 'missing_scope' | 'expired' | 'error' }> {
  const state = typeof query.state === 'string' ? query.state : '';
  const dot = state.indexOf('.');
  if (dot <= 0) return { status: 400, outcome: 'error' };
  const attemptId = state.slice(0, dot);
  if (!/^[a-f0-9]{32}$/.test(attemptId)) return { status: 400, outcome: 'error' };

  const claimed = await deps.store.claimAttempt(attemptId, (a) => {
    const expected = Buffer.from(a.stateHash, 'hex');
    const actual = Buffer.from(sha256(state), 'hex');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }, deps.now());

  if (claimed.state === 'not_found') return { status: 400, outcome: 'expired' };
  if (claimed.state === 'bad_state') return { status: 400, outcome: 'error' };
  if (claimed.state === 'expired') return { status: 200, outcome: 'expired' };
  if (claimed.state === 'done') {
    const outcome = claimed.outcome === 'processing' || claimed.outcome === 'pending' ? 'error' : claimed.outcome;
    return { status: 200, outcome };
  }

  const attempt = claimed.attempt;
  if (query.error === 'access_denied') {
    await deps.store.finishAttempt(attemptId, 'cancelled');
    return { status: 200, outcome: 'cancelled' };
  }
  const code = typeof query.code === 'string' && query.code.length > 0 ? query.code : null;
  if (query.error || !code) {
    await deps.store.finishAttempt(attemptId, 'error');
    return { status: 200, outcome: 'error' };
  }

  try {
    const secret = await deps.clientSecret();
    const tokens = await deps.client.exchangeCode({
      clientId: deps.clientId,
      clientSecret: secret,
      code,
      redirectUri: deps.redirectUri,
      codeVerifier: attempt.codeVerifier,
      now: deps.now(),
    });
    if (!hasRequiredNolioScopes(tokens.scope)) {
      await deps.client.revokeToken(tokens.accessToken).catch(() => undefined);
      await deps.store.finishAttempt(attemptId, 'missing_scope');
      log.info('nolio connect missing scope', { uid: attempt.uid });
      return { status: 200, outcome: 'missing_scope' };
    }
    const encrypted = await deps.crypter.encrypt(attempt.uid, JSON.stringify(tokens));
    await deps.store.saveConnected(attempt.uid, encrypted, deps.now());
    await deps.store.finishAttempt(attemptId, 'ok');
    log.info('nolio connected', { uid: attempt.uid });
    return { status: 200, outcome: 'ok' };
  } catch (err) {
    const errCode = err instanceof NolioError ? err.code : 'internal';
    log.warn('nolio problem', { uid: attempt.uid, job: 'nolioCallback', check: errCode });
    await deps.store.finishAttempt(attemptId, 'error');
    return { status: 200, outcome: 'error' };
  }
}

export async function getNolioConnectResult(store: NolioStore, uid: string, attemptId: unknown): Promise<{ outcome: string }> {
  if (typeof attemptId !== 'string' || !/^[a-f0-9]{32}$/.test(attemptId)) {
    throw new AccountError('invalid-argument', 'Invalid attempt id.');
  }
  const attempt = await store.getAttempt(attemptId);
  if (!attempt || attempt.uid !== uid) throw new AccountError('not-found', 'Sign-in attempt not found.');
  return { outcome: attempt.outcome === 'processing' ? 'pending' : attempt.outcome };
}

export async function setNolioSendSettings(store: NolioStore, uid: string, value: unknown, now: number): Promise<void> {
  const send = parseSendSettings(value);
  const ok = await store.updateSend(uid, send, now);
  if (!ok) throw new AccountError('failed-precondition', 'Nolio is not connected.');
}

export async function disconnectNolio(deps: Pick<NolioConnectDeps, 'store' | 'enqueueRevoke' | 'now'>, uid: string): Promise<void> {
  const started = await deps.store.startDisconnect(uid, deps.now());
  if (!started) return;
  if (started.tokens) {
    await deps.enqueueRevoke(uid, started.tokens).catch(() => {
      log.warn('nolio problem', { uid, job: 'disconnectNolio', check: 'revoke_enqueue_failed' });
    });
  }
  await deps.store.deleteDeliveries(uid);
  await deps.store.finishDisconnect(uid, started.connVersion);
  log.info('nolio disconnected', { uid });
}

const defaultRevokeSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function runNolioRevoke(
  deps: Pick<NolioConnectDeps, 'client' | 'crypter' | 'clientId' | 'clientSecret' | 'now'> & { sleep?: (ms: number) => Promise<void> },
  uid: string,
  encryptedTokens: string,
): Promise<void> {
  const sleep = deps.sleep ?? defaultRevokeSleep;
  const raw = await deps.crypter.decrypt(uid, encryptedTokens);
  const tokens = JSON.parse(raw) as NolioTokenSet;
  let accessToken = tokens.accessToken;
  if ((!accessToken || deps.now() >= tokens.expiresAtMs - 60_000) && tokens.refreshToken) {
    try {
      const secret = await deps.clientSecret();
      const refreshed = await deps.client.refreshToken({
        clientId: deps.clientId,
        clientSecret: secret,
        refreshToken: tokens.refreshToken,
        now: deps.now(),
      });
      accessToken = refreshed.accessToken;
    } catch (err) {
      if (err instanceof NolioError && (err.code === 'unauthorized' || err.code === 'forbidden')) {
        log.warn('nolio problem', { uid, job: 'nolioRevokeTask', check: 'revoke_refresh_rejected' });
        return;
      }
      throw err;
    }
  }
  if (!accessToken) return;
  let lastErr: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      await deps.client.revokeToken(accessToken);
      log.info('nolio token revoked', { uid });
      return;
    } catch (err) {
      lastErr = err;
      if (i < 2) await sleep(500 * (i + 1));
    }
  }
  log.warn('nolio problem', { uid, job: 'nolioRevokeTask', check: lastErr instanceof NolioError ? lastErr.code : 'revoke_failed' });
  throw lastErr;
}
