/**
 * Ride with GPS OAuth 2.0 connect/callback/disconnect/status handlers.
 * Feature-flagged behind `RWGPS_ENABLED` (default false) and `RWGPS_TESTERS`.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AccountError, featureOfferedTo } from '../account.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { parseSendSettings } from '../intervals/upload.js';
import { RECENT_DAYS, RECENT_MAX } from '../strava/store.js';
import { log } from '../log.js';
import { RwgpsError, type RwgpsClient, type RwgpsTokenSet } from './client.js';
import { DEFAULT_SEND, type DeliveryState, type RwgpsStore, type SendSettings } from './store.js';

const ATTEMPT_TTL_MS = 10 * 60_000;
const ATTEMPT_EXPIRE_MS = 86_400_000;
const RECENT_STATUS_LIMIT = 50;

export const rwgpsOfferedTo = featureOfferedTo;

export interface RwgpsStatusPayload {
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

export async function rwgpsStatus(store: RwgpsStore, uid: string, offered: boolean): Promise<RwgpsStatusPayload> {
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

export interface RwgpsConnectDeps {
  store: RwgpsStore;
  client: RwgpsClient;
  crypter: Crypter;
  clientId: string;
  clientSecret: () => Promise<string>;
  redirectUri: string;
  enqueueRevoke: (uid: string, encryptedTokens: string) => Promise<void>;
  now: () => number;
}

export async function startRwgpsConnect(deps: RwgpsConnectDeps, uid: string, offered: boolean): Promise<{ attempt: string; url: string }> {
  if (!offered) throw new AccountError('failed-precondition', 'Ride with GPS is not enabled for this account.');
  if (!deps.clientId) throw new AccountError('failed-precondition', 'Ride with GPS client ID is not configured.');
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

export async function handleRwgpsCallback(
  deps: RwgpsConnectDeps,
  query: { state?: string; code?: string; error?: string },
): Promise<{ status: number; outcome: 'ok' | 'cancelled' | 'expired' | 'error' }> {
  const state = typeof query.state === 'string' ? query.state : '';
  const dot = state.indexOf('.');
  if (dot <= 0) return { status: 400, outcome: 'error' };
  const attemptId = state.slice(0, dot);
  if (!/^[a-f0-9]{32}$/.test(attemptId)) return { status: 400, outcome: 'error' };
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
    });
    const encrypted = await deps.crypter.encrypt(attempt.uid, JSON.stringify(tokens));
    await deps.store.saveConnected(attempt.uid, encrypted, deps.now());
    await deps.store.finishAttempt(attemptId, 'ok');
    log.info('rwgps connected', { uid: attempt.uid });
    return { status: 200, outcome: 'ok' };
  } catch (err) {
    const code = err instanceof RwgpsError ? err.code : 'internal';
    log.warn('rwgps problem', { uid: attempt.uid, job: 'rwgpsCallback', check: code });
    await deps.store.finishAttempt(attemptId, 'error');
    return { status: 200, outcome: 'error' };
  }
}

export async function getRwgpsConnectResult(store: RwgpsStore, uid: string, attemptId: unknown): Promise<{ outcome: string }> {
  if (typeof attemptId !== 'string' || !/^[a-f0-9]{32}$/.test(attemptId)) {
    throw new AccountError('invalid-argument', 'Invalid attempt id.');
  }
  const attempt = await store.getAttempt(attemptId);
  if (!attempt || attempt.uid !== uid) throw new AccountError('not-found', 'Sign-in attempt not found.');
  return { outcome: attempt.outcome };
}

export async function setRwgpsSendSettings(store: RwgpsStore, uid: string, value: unknown, now: number): Promise<void> {
  const send = parseSendSettings(value);
  const ok = await store.updateSend(uid, send, now);
  if (!ok) throw new AccountError('failed-precondition', 'Ride with GPS is not connected.');
}

export async function disconnectRwgps(deps: Pick<RwgpsConnectDeps, 'store' | 'enqueueRevoke' | 'now'>, uid: string): Promise<void> {
  const started = await deps.store.startDisconnect(uid, deps.now());
  if (!started) return;
  if (started.tokens) {
    await deps.enqueueRevoke(uid, started.tokens).catch(() => {
      log.warn('rwgps problem', { uid, job: 'disconnectRwgps', check: 'revoke_enqueue_failed' });
    });
  }
  await deps.store.deleteDeliveries(uid);
  await deps.store.finishDisconnect(uid, started.connVersion);
  log.info('rwgps disconnected', { uid });
}

export async function runRwgpsRevoke(
  deps: Pick<RwgpsConnectDeps, 'client' | 'crypter' | 'clientId' | 'clientSecret'>,
  uid: string,
  encryptedTokens: string,
): Promise<void> {
  const raw = await deps.crypter.decrypt(uid, encryptedTokens);
  const tokens = JSON.parse(raw) as RwgpsTokenSet;
  if (!tokens.accessToken) return;
  const secret = await deps.clientSecret();
  await deps.client.revokeToken({ clientId: deps.clientId, clientSecret: secret, accessToken: tokens.accessToken });
  log.info('rwgps token revoked', { uid });
}
