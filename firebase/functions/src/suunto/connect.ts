import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { AccountError } from '../account.js';
import { isReviewerUid } from '../config.js';
import type { Crypter } from '../finalsurge/crypto.js';
import { purgeProvider, type SourceStoreDeps } from '../sources/store.js';
import { authorizeUrl, hashSuuntoUser, SuuntoClient } from './client.js';
import type { SuuntoStore } from './store.js';
import type { SuuntoAttemptStatus, SuuntoStatus, SuuntoSyncStatus } from './types.js';
import { log } from '../log.js';

const ATTEMPT_TTL_MS = 10 * 60_000;
const CONNECT_LIMIT = { key: 'suunto_start', limit: 20, windowMs: 3_600_000 };
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const token = () => randomBytes(24).toString('base64url');
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export interface SuuntoConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authBase?: string;
}

export interface StartDeps {
  store: SuuntoStore;
  config: SuuntoConfig;
  hit: (key: string, limit: number, windowMs: number) => Promise<boolean>;
  now?: () => number;
}

export interface CallbackDeps {
  store: SuuntoStore;
  sources: SourceStoreDeps;
  crypter: Crypter;
  client: SuuntoClient;
  config: SuuntoConfig;
  enqueueSync: (uid: string) => Promise<void>;
  now?: () => number;
}

export interface DisconnectDeps {
  store: SuuntoStore;
  sources: SourceStoreDeps;
  enqueueRevoke: (uid: string, disconnectVersion: number) => Promise<void>;
  now?: () => number;
}

export function suuntoOfferedTo(uid: string, enabled: boolean, testers: string): boolean {
  if (isReviewerUid(uid) || uid.startsWith('synthetic-')) return false;
  if (enabled) return true;
  if (!testers) return false;
  const label = hash(uid).slice(0, 8);
  return testers.split(/[\s,]+/).filter(Boolean).includes(label);
}

function asStatus(s: string): SuuntoSyncStatus | null {
  return s === 'syncing' || s === 'ok' || s === 'error' || s === 'reconnect' ? s : null;
}

export async function startSuuntoConnect(deps: StartDeps, uid: string, offered: boolean): Promise<{ url: string; attempt: string }> {
  if (!offered) throw new AccountError('unavailable', 'Suunto is not available yet.');
  if (!deps.config.clientId) throw new AccountError('unavailable', 'Suunto integration is not configured yet.');
  const now = (deps.now ?? Date.now)();
  if (!(await deps.store.userExists(uid))) throw new AccountError('not-found', 'Account is not registered.');
  if (!(await deps.hit(`${CONNECT_LIMIT.key}:${uid}`, CONNECT_LIMIT.limit, CONNECT_LIMIT.windowMs))) {
    throw new AccountError('resource-exhausted', 'Too many Suunto sign-in attempts. Please wait a bit.');
  }
  const state = token();
  const h = hash(state);
  await deps.store.createAttempt({
    hash: h,
    uid,
    createdAt: now,
    expiresAt: now + ATTEMPT_TTL_MS,
    status: 'pending',
    error: null,
  });
  return {
    attempt: h,
    url: authorizeUrl({
      clientId: deps.config.clientId,
      redirectUri: deps.config.redirectUri,
      state,
      authBase: deps.config.authBase,
    }),
  };
}

export async function suuntoCallback(
  deps: CallbackDeps,
  query: Record<string, unknown>,
): Promise<'ok' | 'denied' | 'error'> {
  const errParam = str(query.error);
  const state = str(query.state);
  const code = str(query.code);
  if (!state || state.length > 200) return 'error';
  const now = (deps.now ?? Date.now)();
  const h = hash(state);
  const attempt = await deps.store.takeAttempt(h, now);
  if (!attempt) {
    log.info('suunto connect failed', { code: 'state' });
    return 'error';
  }
  const finish = async (status: Exclude<SuuntoAttemptStatus, 'pending' | 'used'>, error: string | null) => {
    await deps.store.finishAttempt(h, status, error);
  };
  if (errParam === 'access_denied') {
    await finish('denied', 'denied');
    return 'denied';
  }
  if (errParam || !code || code.length > 500) {
    await finish('error', 'try_again');
    return 'error';
  }
  if (!deps.config.clientId || !deps.config.clientSecret) {
    log.warn('suunto problem', { uid: attempt.uid, job: 'suuntoCallback', check: 'config' });
    await finish('error', 'try_again');
    return 'error';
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
    log.warn('suunto problem', { uid: attempt.uid, job: 'suuntoCallback', check: 'token_exchange', note: (err as Error).message });
    await finish('error', 'try_again');
    return 'error';
  }

  const providerUserId = grant.username ? hashSuuntoUser(grant.username) : null;
  let encrypted: string;
  try {
    // Store tokens only (never persist raw username even in encrypted JSON).
    encrypted = await deps.crypter.encrypt(attempt.uid, JSON.stringify({
      accessToken: grant.accessToken,
      refreshToken: grant.refreshToken,
      expiresAt: grant.expiresAt,
    }));
  } catch {
    log.warn('suunto problem', { uid: attempt.uid, job: 'suuntoCallback', check: 'crypto' });
    await finish('error', 'try_again');
    return 'error';
  }

  const connected = await deps.store.connect(attempt.uid, {
    providerUserId,
    tokens: encrypted,
    scope: 'workout',
  }, now);
  if (!connected) {
    await finish('error', 'account');
    return 'error';
  }

  if (connected.prevVersion > 0) {
    await purgeProvider(deps.sources, attempt.uid, 'suunto', connected.prevVersion).catch((err: { code?: string }) =>
      log.warn('suunto problem', { uid: attempt.uid, job: 'suuntoCallback', check: 'purge_prev', code: err.code ?? 'internal' }),
    );
  }

  await deps.enqueueSync(attempt.uid).catch((err: { code?: string }) =>
    log.warn('suunto problem', { uid: attempt.uid, job: 'suuntoCallback', check: 'enqueue', code: err.code ?? 'internal' }),
  );
  await finish('ok', null);
  log.info('suunto connected', { uid: attempt.uid });
  return 'ok';
}

export async function suuntoConnectResult(
  store: SuuntoStore,
  uid: string,
  input: unknown,
  offered: boolean,
  now: () => number = Date.now,
): Promise<{ status: SuuntoAttemptStatus | 'expired'; error: string | null; suunto: SuuntoStatus }> {
  const attempt = (input as { attempt?: unknown } | null)?.attempt;
  if (typeof attempt !== 'string' || !/^[0-9a-f]{64}$/.test(attempt)) {
    throw new AccountError('invalid-argument', 'attempt is required.');
  }
  const a = await store.getAttempt(attempt);
  if (!a || a.uid !== uid) throw new AccountError('not-found', 'No such sign-in.');
  const status = a.status === 'pending' && a.expiresAt < now() ? 'expired' : a.status;
  return { status, error: a.error, suunto: await suuntoStatus(store, uid, offered) };
}

export async function disconnectSuunto(deps: DisconnectDeps, uid: string): Promise<{ ok: true }> {
  const now = (deps.now ?? Date.now)();
  const begun = await deps.store.beginDisconnect(uid, now);
  if (!begun) return { ok: true };
  await purgeProvider(deps.sources, uid, 'suunto', begun.oldVersion);
  if (begun.hasTokens) {
    try {
      await deps.enqueueRevoke(uid, begun.disconnectVersion);
    } catch (err) {
      log.warn('suunto problem', { uid, job: 'disconnectSuunto', check: 'enqueue_revoke', code: (err as { code?: string }).code ?? 'internal' });
      await deps.store.finishDisconnect(uid, begun.disconnectVersion);
    }
  } else {
    await deps.store.finishDisconnect(uid, begun.disconnectVersion);
  }
  log.info('suunto disconnected', { uid });
  return { ok: true };
}

export async function suuntoBeforeDelete(
  store: SuuntoStore,
  uid: string,
  enqueueRevokeTokens: (uid: string, tokens: string) => Promise<void>,
): Promise<void> {
  const c = await store.getConnection(uid);
  if (!c || c.sample || !c.tokens || c.status === 'disconnected') return;
  await enqueueRevokeTokens(uid, c.tokens).catch((err: { code?: string }) =>
    log.warn('suunto problem', { uid, job: 'beforeDelete', check: 'enqueue_revoke', code: err.code ?? 'internal' }),
  );
}

export async function suuntoStatus(store: SuuntoStore, uid: string, offered: boolean): Promise<SuuntoStatus> {
  const c = await store.getConnection(uid);
  const connected = !!c && c.status !== 'disconnected' && c.status !== 'disconnecting';
  if (!connected || !c) {
    return {
      offered,
      connected: false,
      status: null,
      needsReconnect: false,
      lastSyncAt: null,
      workouts: 0,
      days: 0,
      errorCode: null,
    };
  }
  const st = asStatus(c.status);
  return {
    offered: offered || connected,
    connected: true,
    status: st,
    needsReconnect: st === 'reconnect',
    lastSyncAt: c.lastSyncAt ?? null,
    workouts: c.workouts ?? 0,
    days: c.days ?? 0,
    errorCode: c.errorCode ?? null,
  };
}

/**
 * Verifies Suunto's `X-HMAC-SHA256-Signature` over the raw request body.
 * Accepts 64-char hex (case-insensitive, optional `sha256=` prefix) or base64 encoding.
 * Fails closed whenever secret or signature is missing.
 */
export function verifySuuntoWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!secret || !signatureHeader) return false;
  const sig = signatureHeader.trim().replace(/^sha256=/i, '');
  if (!sig) return false;

  const expectedDigest = createHmac('sha256', secret).update(rawBody).digest();
  let provided: Buffer | null = null;
  if (/^[0-9a-f]{64}$/i.test(sig)) {
    provided = Buffer.from(sig, 'hex');
  } else {
    const b64 = Buffer.from(sig, 'base64');
    if (b64.length === 32 && b64.toString('base64').replace(/=+$/, '') === sig.replace(/=+$/, '')) {
      provided = b64;
    }
  }
  if (!provided || provided.length !== expectedDigest.length) return false;
  return timingSafeEqual(provided, expectedDigest);
}

export interface SuuntoWebhookDeps {
  store: SuuntoStore;
  secret: string;
  enqueueSync: (uid: string) => Promise<void>;
}

/**
 * Handles Suunto webhook notifications (`POST /connect/suunto/webhook`).
 * Responds immediately (< 2s timeout requirement); never ingests webhook payload data directly.
 */
export async function handleSuuntoWebhook(
  deps: SuuntoWebhookDeps,
  headers: Record<string, string | string[] | undefined>,
  rawBody: Buffer,
): Promise<{ status: number; body: string }> {
  if (!deps.secret) {
    log.warn('suunto webhook rejected', { reason: 'missing_secret' });
    return { status: 401, body: 'unauthorized' };
  }
  const header = (name: string): string | undefined => {
    const target = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === target) return Array.isArray(v) ? v[0] : v;
    }
    return undefined;
  };
  const sig = header('x-hmac-sha256-signature');
  if (!verifySuuntoWebhookSignature(rawBody, sig, deps.secret)) {
    log.warn('suunto webhook rejected', { reason: 'bad_signature' });
    return { status: 401, body: 'invalid signature' };
  }

  let payload: Record<string, unknown> = {};
  const rawStr = rawBody.toString('utf8').trim();
  const ctype = (header('content-type') ?? '').toLowerCase();
  if (rawStr) {
    if (ctype.includes('application/x-www-form-urlencoded') && !rawStr.startsWith('{')) {
      payload = Object.fromEntries(new URLSearchParams(rawStr).entries());
    } else {
      try {
        const parsed = JSON.parse(rawStr);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        } else {
          return { status: 400, body: 'invalid payload' };
        }
      } catch {
        if (rawStr.includes('=')) {
          payload = Object.fromEntries(new URLSearchParams(rawStr).entries());
        } else {
          return { status: 400, body: 'invalid json' };
        }
      }
    }
  }

  const evtType = String(payload.type ?? payload.event ?? '').toUpperCase();
  if (evtType === 'ROUTE_CREATED') return { status: 200, body: 'ignored' };

  const rawUser = str(payload.username ?? payload.userName);
  if (!rawUser) return { status: 200, body: 'ignored' };

  const userHash = hashSuuntoUser(rawUser);
  if (!userHash) return { status: 200, body: 'ignored' };

  const uid = await deps.store.findUidByProviderUserId(userHash);
  if (!uid) return { status: 200, body: 'unknown user' };

  await deps.enqueueSync(uid).catch((err: { code?: string }) =>
    log.warn('suunto problem', { uid, job: 'suuntoWebhook', check: 'enqueue_failed', code: err.code ?? 'internal' }),
  );
  log.info('suunto webhook queued', { uid, event: evtType || 'unknown' });
  return { status: 200, body: 'ok' };
}
