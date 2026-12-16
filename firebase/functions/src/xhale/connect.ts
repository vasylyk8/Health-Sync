/**
 * Train xHale OAuth 2.0 connection lifecycle (docs/integrations/plans/xhale.md).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AccountError, featureOfferedTo } from '../account.js';
import { isReviewerUid } from '../config.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { parseSendSettings } from '../intervals/upload.js';
import { log } from '../log.js';
import { RECENT_DAYS, RECENT_MAX } from '../strava/store.js';
import { hasRequiredXhaleScopes, XhaleError, type XhaleClient, type XhaleTokenSet } from './client.js';
import { DEFAULT_SEND, type DeliveryState, type SendSettings, type XhaleStore } from './store.js';

const ATTEMPT_TTL_MS = 10 * 60_000;
const ATTEMPT_EXPIRE_MS = 24 * 60 * 60_000;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function xhaleOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (uid.startsWith('synthetic-') || isReviewerUid(uid)) return false;
  return featureOfferedTo(uid, enabled, testers);
}

export interface XhaleStatusPayload {
  offered: boolean;
  connected: boolean;
  status: 'ok' | 'reconnect' | null;
  errorCode: string | null;
  connectedAt: number | null;
  connVersion: number;
  send: SendSettings;
  recent: { workoutId: string; state: DeliveryState; reason: 'rejected' | 'timeout' | null; updatedAt: number }[];
  recentDays: number;
  recentMax: number;
}

export async function xhaleStatus(store: XhaleStore, uid: string, offered: boolean): Promise<XhaleStatusPayload> {
  const conn = await store.get(uid);
  const connected = conn !== null && conn.status !== 'disconnecting';
  if (!connected) {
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
  const recent = (await store.recentDeliveries(uid, RECENT_MAX))
    .filter((d) => d.state !== 'claimed')
    .map((d) => ({
      workoutId: d.workoutId,
      state: d.state,
      reason: d.reason ?? null,
      updatedAt: d.updatedAt,
    }));
  return {
    offered: offered || connected,
    connected: true,
    status: conn.status === 'reconnect' ? 'reconnect' : 'ok',
    errorCode: conn.errorCode,
    connectedAt: conn.connectedAt,
    connVersion: conn.connVersion,
    send: conn.send ?? DEFAULT_SEND,
    recent,
    recentDays: RECENT_DAYS,
    recentMax: RECENT_MAX,
  };
}

export interface XhaleConnectDeps {
  store: XhaleStore;
  client: XhaleClient;
  crypter: Crypter;
  clientId: string;
  clientSecret: () => Promise<string>;
  redirectUri: string;
  enqueueRevoke: (uid: string, encryptedTokens: string) => Promise<void>;
  now: () => number;
}

export async function startXhaleConnect(deps: XhaleConnectDeps, uid: string, offered: boolean): Promise<{ attempt: string; url: string }> {
  if (!offered) throw new AccountError('failed-precondition', 'Train xHale is not enabled for this account.');
  if (!deps.clientId) throw new AccountError('failed-precondition', 'Train xHale client ID is not configured.');
  const attemptId = randomBytes(16).toString('hex');
  const nonce = randomBytes(16).toString('hex');
  const state = `${attemptId}.${nonce}`;
  const now = deps.now();
  await deps.store.createAttempt(attemptId, {
    uid,
    stateHash: sha256(state),
    expiresAt: now + ATTEMPT_TTL_MS,
    expireAt: new Date(now + ATTEMPT_EXPIRE_MS),
    outcome: 'pending',
    createdAt: now,
  });
  const url = deps.client.authorizeUrl({ clientId: deps.clientId, redirectUri: deps.redirectUri, state });
  return { attempt: attemptId, url };
}

export async function handleXhaleCallback(
  deps: XhaleConnectDeps,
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
  const code = typeof query.code === 'string' && query.code.trim().length > 0 ? query.code.trim() : null;
  if (query.error || !code) {
    await deps.store.finishAttempt(attemptId, 'error');
    return { status: 200, outcome: 'error' };
  }

  try {
    const secret = await deps.clientSecret();
    const tokens = await deps.client.exchangeCode({
      clientId: deps.clientId,
      clientSecret: secret,
      redirectUri: deps.redirectUri,
      code,
      now: deps.now(),
    });
    if (tokens.scope !== undefined && !hasRequiredXhaleScopes(tokens.scope)) {
      await deps.client.revokeToken({
        clientId: deps.clientId,
        clientSecret: secret,
        token: tokens.refreshToken || tokens.accessToken,
        tokenTypeHint: tokens.refreshToken ? 'refresh_token' : 'access_token',
      }).catch(() => undefined);
      await deps.store.finishAttempt(attemptId, 'missing_scope');
      log.info('xhale connect missing scope', { uid: attempt.uid });
      return { status: 200, outcome: 'missing_scope' };
    }
    const encrypted = await deps.crypter.encrypt(attempt.uid, JSON.stringify(tokens));
    await deps.store.saveConnected(attempt.uid, encrypted, deps.now());
    await deps.store.finishAttempt(attemptId, 'ok');
    log.info('xhale connected', { uid: attempt.uid });
    return { status: 200, outcome: 'ok' };
  } catch (err) {
    const errCode = err instanceof XhaleError ? err.code : 'internal';
    log.warn('xhale problem', { uid: attempt.uid, job: 'xhaleCallback', check: errCode });
    await deps.store.finishAttempt(attemptId, 'error');
    return { status: 200, outcome: 'error' };
  }
}

export async function getXhaleConnectResult(store: XhaleStore, uid: string, attemptId: unknown): Promise<{ outcome: string }> {
  if (typeof attemptId !== 'string' || !/^[a-f0-9]{32}$/.test(attemptId)) {
    throw new AccountError('invalid-argument', 'Invalid attempt id.');
  }
  const attempt = await store.getAttempt(attemptId);
  if (!attempt || attempt.uid !== uid) throw new AccountError('not-found', 'Sign-in attempt not found.');
  return { outcome: attempt.outcome === 'processing' ? 'pending' : attempt.outcome };
}

export async function setXhaleSendSettings(store: XhaleStore, uid: string, value: unknown, now: number): Promise<void> {
  const send = parseSendSettings(value);
  const ok = await store.updateSend(uid, send, now);
  if (!ok) throw new AccountError('failed-precondition', 'Train xHale is not connected.');
}

export async function disconnectXhale(deps: Pick<XhaleConnectDeps, 'store' | 'enqueueRevoke' | 'now'>, uid: string): Promise<void> {
  const started = await deps.store.startDisconnect(uid, deps.now());
  if (!started) return;
  if (started.tokens) {
    await deps.enqueueRevoke(uid, started.tokens).catch(() => {
      log.warn('xhale problem', { uid, job: 'disconnectXhale', check: 'revoke_enqueue_failed' });
    });
  }
  await deps.store.deleteDeliveries(uid);
  await deps.store.finishDisconnect(uid, started.connVersion);
  log.info('xhale disconnected', { uid });
}

const defaultRevokeSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function runXhaleRevoke(
  deps: Pick<XhaleConnectDeps, 'client' | 'crypter' | 'clientId' | 'clientSecret'> & { sleep?: (ms: number) => Promise<void> },
  uid: string,
  encryptedTokens: string,
): Promise<void> {
  const sleep = deps.sleep ?? defaultRevokeSleep;
  const raw = await deps.crypter.decrypt(uid, encryptedTokens);
  const tokens = JSON.parse(raw) as XhaleTokenSet;
  const secret = await deps.clientSecret();
  const candidates: { token: string; tokenTypeHint: 'refresh_token' | 'access_token' }[] = [];
  if (tokens.refreshToken) candidates.push({ token: tokens.refreshToken, tokenTypeHint: 'refresh_token' });
  if (tokens.accessToken) candidates.push({ token: tokens.accessToken, tokenTypeHint: 'access_token' });
  if (candidates.length === 0) return;

  let lastErr: unknown;
  for (let i = 0; i < 3; i++) {
    for (const c of candidates) {
      try {
        await deps.client.revokeToken({
          clientId: deps.clientId,
          clientSecret: secret,
          token: c.token,
          tokenTypeHint: c.tokenTypeHint,
        });
        log.info('xhale token revoked', { uid });
        return;
      } catch (err) {
        if (err instanceof XhaleError && err.code === 'bad_request') {
          lastErr = err;
          continue;
        }
        lastErr = err;
        break;
      }
    }
    if (lastErr instanceof XhaleError && lastErr.code === 'bad_request') {
      log.info('xhale token already revoked or expired', { uid });
      return;
    }
    if (i < 2) await sleep(500 * (i + 1));
  }
  log.warn('xhale problem', { uid, job: 'xhaleRevokeTask', check: lastErr instanceof XhaleError ? lastErr.code : 'revoke_failed' });
  throw lastErr;
}
