/**
 * Xert OAuth 2.0 connect/callback/disconnect/status handlers.
 * Feature-flagged behind `XERT_ENABLED` (default false) and `XERT_TESTERS`.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AccountError, featureOfferedTo } from '../account.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { parseSendSettings } from '../intervals/upload.js';
import { RECENT_DAYS, RECENT_MAX } from '../strava/store.js';
import { log } from '../log.js';
import { XertError, type XertClient, type XertTokenSet } from './client.js';
import { DEFAULT_SEND, type DeliveryState, type SendSettings, type XertStore } from './store.js';

const ATTEMPT_TTL_MS = 10 * 60_000;
const ATTEMPT_EXPIRE_MS = 86_400_000;
const RECENT_STATUS_LIMIT = 50;

export const xertOfferedTo = featureOfferedTo;

export interface XertStatusPayload {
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

export async function xertStatus(store: XertStore, uid: string, offered: boolean): Promise<XertStatusPayload> {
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

export interface XertConnectDeps {
  store: XertStore;
  client: XertClient;
  crypter: Crypter;
  clientId: string;
  clientSecret: () => Promise<string>;
  redirectUri: string;
  enqueueRevoke: (uid: string, encryptedTokens: string) => Promise<void>;
  now: () => number;
}

export async function startXertConnect(deps: XertConnectDeps, uid: string, offered: boolean): Promise<{ attempt: string; url: string }> {
  if (!offered) throw new AccountError('failed-precondition', 'Xert is not enabled for this account.');
  if (!deps.clientId) throw new AccountError('failed-precondition', 'Xert client ID is not configured.');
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

export async function handleXertCallback(
  deps: XertConnectDeps,
  query: { state?: string; code?: string; error?: string },
): Promise<{ status: number; outcome: 'ok' | 'cancelled' | 'expired' | 'error' }> {
  const state = typeof query.state === 'string' ? query.state : '';
  const dot = state.indexOf('.');
  if (dot <= 0) return { status: 400, outcome: 'error' };
  const attemptId = state.slice(0, dot);
  const attempt = await deps.store.getAttempt(attemptId);
  if (!attempt) return { status: 400, outcome: 'expired' };

  const expected = Buffer.from(attempt.stateHash, 'hex');
  const actual = Buffer.from(sha256(state), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { status: 400, outcome: 'error' };
  }
  if (attempt.outcome !== 'pending') return { status: 200, outcome: attempt.outcome };
  if (deps.now() > attempt.expiresAt) {
    await deps.store.finishAttempt(attemptId, 'expired');
    return { status: 200, outcome: 'expired' };
  }
  if (query.error === 'access_denied') {
    await deps.store.finishAttempt(attemptId, 'cancelled');
    return { status: 200, outcome: 'cancelled' };
  }
  if (query.error || !query.code) {
    await deps.store.finishAttempt(attemptId, 'error');
    return { status: 200, outcome: 'error' };
  }

  try {
    const secret = await deps.clientSecret();
    const tokens = await deps.client.exchangeCode({
      clientId: deps.clientId,
      clientSecret: secret,
      code: query.code,
      redirectUri: deps.redirectUri,
      now: deps.now(),
    });
    const encrypted = await deps.crypter.encrypt(attempt.uid, JSON.stringify(tokens));
    await deps.store.saveConnected(attempt.uid, encrypted, deps.now());
    await deps.store.finishAttempt(attemptId, 'ok');
    log.info('xert connected', { uid: attempt.uid });
    return { status: 200, outcome: 'ok' };
  } catch (err) {
    const code = err instanceof XertError ? err.code : 'internal';
    log.warn('xert problem', { uid: attempt.uid, job: 'xertCallback', check: code });
    await deps.store.finishAttempt(attemptId, 'error');
    return { status: 200, outcome: 'error' };
  }
}

export async function getXertConnectResult(store: XertStore, uid: string, attemptId: unknown): Promise<{ outcome: string }> {
  if (typeof attemptId !== 'string' || !/^[a-f0-9]{32}$/.test(attemptId)) {
    throw new AccountError('invalid-argument', 'Invalid attempt id.');
  }
  const attempt = await store.getAttempt(attemptId);
  if (!attempt || attempt.uid !== uid) throw new AccountError('not-found', 'Sign-in attempt not found.');
  return { outcome: attempt.outcome };
}

export async function setXertSendSettings(store: XertStore, uid: string, value: unknown, now: number): Promise<void> {
  const send = parseSendSettings(value);
  const ok = await store.updateSend(uid, send, now);
  if (!ok) throw new AccountError('failed-precondition', 'Xert is not connected.');
}

export async function disconnectXert(deps: Pick<XertConnectDeps, 'store' | 'enqueueRevoke' | 'now'>, uid: string): Promise<void> {
  const started = await deps.store.startDisconnect(uid, deps.now());
  if (!started) return;
  if (started.tokens) {
    await deps.enqueueRevoke(uid, started.tokens).catch(() => {
      log.warn('xert problem', { uid, job: 'disconnectXert', check: 'revoke_enqueue_failed' });
    });
  }
  await deps.store.deleteDeliveries(uid);
  await deps.store.finishDisconnect(uid, started.connVersion);
  log.info('xert disconnected', { uid });
}

export async function runXertRevoke(
  deps: Pick<XertConnectDeps, 'client' | 'crypter' | 'clientId' | 'clientSecret'>,
  uid: string,
  encryptedTokens: string,
): Promise<void> {
  const raw = await deps.crypter.decrypt(uid, encryptedTokens);
  const tokens = JSON.parse(raw) as XertTokenSet;
  if (!tokens.refreshToken) return;
  const secret = await deps.clientSecret();
  await deps.client.revokeToken({ clientId: deps.clientId, clientSecret: secret, refreshToken: tokens.refreshToken });
  log.info('xert token revoked', { uid });
}
