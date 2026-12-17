/**
 * MapMyFitness OAuth 2.0 connection lifecycle (docs/integrations/plans/mapmyfitness.md).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AccountError, featureOfferedTo } from '../account.js';
import { isReviewerUid } from '../config.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { parseSendSettings } from '../intervals/upload.js';
import { log } from '../log.js';
import { RECENT_DAYS, RECENT_MAX } from '../strava/store.js';
import { MmfError, type MmfClient, type MmfTokenSet } from './client.js';
import { DEFAULT_SEND, type DeliveryState, type MmfStore, type SendSettings } from './store.js';

const ATTEMPT_TTL_MS = 10 * 60_000;
const ATTEMPT_EXPIRE_MS = 24 * 60 * 60_000;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function mmfOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (uid.startsWith('synthetic-') || isReviewerUid(uid)) return false;
  return featureOfferedTo(uid, enabled, testers);
}

export interface MmfStatusPayload {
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

export async function mmfStatus(store: MmfStore, uid: string, offered: boolean): Promise<MmfStatusPayload> {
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

export interface MmfConnectDeps {
  store: MmfStore;
  client: MmfClient;
  crypter: Crypter;
  clientId: string;
  clientSecret: () => Promise<string>;
  redirectUri: string;
  enqueueRevoke: (uid: string, encryptedTokens: string) => Promise<void>;
  now: () => number;
}

export async function startMmfConnect(deps: MmfConnectDeps, uid: string, offered: boolean): Promise<{ attempt: string; url: string }> {
  if (!offered) throw new AccountError('failed-precondition', 'MapMyFitness is not enabled for this account.');
  if (!deps.clientId) throw new AccountError('failed-precondition', 'MapMyFitness client ID is not configured.');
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

export async function handleMmfCallback(
  deps: MmfConnectDeps,
  query: { state?: unknown; code?: unknown; error?: unknown },
): Promise<{ status: number; outcome: 'ok' | 'cancelled' | 'expired' | 'error' }> {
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
    const encrypted = await deps.crypter.encrypt(attempt.uid, JSON.stringify(tokens));
    await deps.store.saveConnected(attempt.uid, encrypted, deps.now());
    await deps.store.finishAttempt(attemptId, 'ok');
    log.info('mmf connected', { uid: attempt.uid });
    return { status: 200, outcome: 'ok' };
  } catch (err) {
    const errCode = err instanceof MmfError ? err.code : 'internal';
    log.warn('mmf problem', { uid: attempt.uid, job: 'mmfCallback', check: errCode });
    await deps.store.finishAttempt(attemptId, 'error');
    return { status: 200, outcome: 'error' };
  }
}

export async function getMmfConnectResult(store: MmfStore, uid: string, attemptId: unknown): Promise<{ outcome: string }> {
  if (typeof attemptId !== 'string' || !/^[a-f0-9]{32}$/.test(attemptId)) {
    throw new AccountError('invalid-argument', 'Invalid attempt id.');
  }
  const attempt = await store.getAttempt(attemptId);
  if (!attempt || attempt.uid !== uid) throw new AccountError('not-found', 'Sign-in attempt not found.');
  return { outcome: attempt.outcome };
}

export async function setMmfSendSettings(store: MmfStore, uid: string, raw: unknown, now: number): Promise<void> {
  const settings = parseSendSettings(raw);
  if (!(await store.updateSend(uid, settings, now))) {
    throw new AccountError('failed-precondition', 'MapMyFitness is not connected.');
  }
}

export async function disconnectMmf(deps: Pick<MmfConnectDeps, 'store' | 'enqueueRevoke' | 'now'>, uid: string): Promise<void> {
  const started = await deps.store.startDisconnect(uid, deps.now());
  if (!started) {
    await deps.store.deleteDeliveries(uid);
    return;
  }
  if (started.tokens) {
    await deps.enqueueRevoke(uid, started.tokens).catch(() => {
      log.warn('mmf problem', { uid, job: 'disconnectMmf', check: 'revoke_enqueue_failed' });
    });
  }
  await deps.store.deleteDeliveries(uid);
  await deps.store.finishDisconnect(uid, started.connVersion);
  log.info('mmf disconnected', { uid });
}

const defaultRevokeSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function runMmfRevoke(
  deps: Pick<MmfConnectDeps, 'client' | 'crypter' | 'clientId' | 'clientSecret' | 'now'> & { sleep?: (ms: number) => Promise<void> },
  uid: string,
  encryptedTokens: string,
): Promise<void> {
  const sleep = deps.sleep ?? defaultRevokeSleep;
  const raw = await deps.crypter.decrypt(uid, encryptedTokens);
  let tokens = JSON.parse(raw) as MmfTokenSet;
  if (!tokens.userId) return;
  const secret = await deps.clientSecret();

  let lastErr: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      if (deps.now() >= tokens.expiresAtMs - 60_000 && tokens.refreshToken) {
        tokens = await deps.client.refreshToken({
          clientId: deps.clientId,
          clientSecret: secret,
          refreshToken: tokens.refreshToken,
          priorUserId: tokens.userId,
          now: deps.now(),
        });
      }
      await deps.client.revokeConnection({
        clientId: deps.clientId,
        accessToken: tokens.accessToken,
        userId: tokens.userId,
      });
      log.info('mmf connection revoked', { uid });
      return;
    } catch (err) {
      if (err instanceof MmfError && err.code === 'unauthorized' && tokens.refreshToken) {
        try {
          tokens = await deps.client.refreshToken({
            clientId: deps.clientId,
            clientSecret: secret,
            refreshToken: tokens.refreshToken,
            priorUserId: tokens.userId,
            now: deps.now(),
          });
          await deps.client.revokeConnection({
            clientId: deps.clientId,
            accessToken: tokens.accessToken,
            userId: tokens.userId,
          });
          log.info('mmf connection revoked', { uid });
          return;
        } catch (refreshErr) {
          lastErr = refreshErr;
          if (refreshErr instanceof MmfError && (refreshErr.code === 'unauthorized' || refreshErr.code === 'forbidden' || refreshErr.code === 'bad_request')) {
            log.info('mmf token already revoked or expired', { uid });
            return;
          }
        }
      } else if (err instanceof MmfError && (err.code === 'forbidden' || err.code === 'bad_request')) {
        log.info('mmf token already revoked or expired', { uid });
        return;
      } else {
        lastErr = err;
      }
      if (i < 2) await sleep(500 * (i + 1));
    }
  }
  log.warn('mmf problem', { uid, job: 'mmfRevokeTask', check: lastErr instanceof MmfError ? lastErr.code : 'revoke_failed' });
  throw lastErr;
}
