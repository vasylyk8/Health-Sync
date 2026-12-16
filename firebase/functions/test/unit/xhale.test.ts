import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import type { Crypter } from '../../src/finalsurge/crypto.js';
import { encodeFit, type FitInput } from '../../src/strava/fit.js';
import type { WorkoutFacts } from '../../src/strava/upload.js';
import {
  createXhaleClient,
  hasRequiredXhaleScopes,
  XHALE_AUTHORIZE_URL,
  XHALE_REVOKE_URL,
  XHALE_TOKEN_URL,
  XHALE_UPLOAD_URL,
  XhaleError,
  type XhaleClient,
} from '../../src/xhale/client.js';
import {
  disconnectXhale,
  getXhaleConnectResult,
  handleXhaleCallback,
  runXhaleRevoke,
  setXhaleSendSettings,
  startXhaleConnect,
  xhaleOfferedTo,
  xhaleStatus,
  type XhaleConnectDeps,
} from '../../src/xhale/connect.js';
import {
  DEFAULT_SEND,
  type XhaleAttempt,
  type XhaleConnection,
  type XhaleDelivery,
  type XhaleStore,
} from '../../src/xhale/store.js';
import { decideXhale, relayXhaleUpload } from '../../src/xhale/upload.js';

function makeMemoryXhaleStore(initial?: { uid?: string; conn?: XhaleConnection }): XhaleStore {
  const conns = new Map<string, XhaleConnection>();
  const attempts = new Map<string, XhaleAttempt>();
  const deliveries = new Map<string, Map<string, XhaleDelivery>>();
  if (initial?.uid && initial.conn) conns.set(initial.uid, { ...initial.conn });

  const userDeliveries = (uid: string) => {
    let map = deliveries.get(uid);
    if (!map) {
      map = new Map();
      deliveries.set(uid, map);
    }
    return map;
  };

  return {
    async get(uid) {
      const c = conns.get(uid);
      return c ? { ...c } : null;
    },
    async current(uid) {
      const c = conns.get(uid);
      if (!c) return null;
      return { guard: { uid, connVersion: c.connVersion }, conn: { ...c } };
    },
    async saveConnected(uid, encryptedTokens, now) {
      const prev = conns.get(uid);
      const next: XhaleConnection = {
        status: 'ok',
        errorCode: null,
        tokens: encryptedTokens,
        connVersion: (prev?.connVersion ?? 0) + 1,
        connectedAt: prev?.status === 'ok' || prev?.status === 'reconnect' ? prev.connectedAt : now,
        updatedAt: now,
        send: prev?.send ?? DEFAULT_SEND,
        refreshLeaseUntil: 0,
      };
      conns.set(uid, next);
      return { ...next };
    },
    async update(guard, patch, expectedTokens) {
      const cur = conns.get(guard.uid);
      if (!cur || cur.connVersion !== guard.connVersion || cur.status === 'disconnecting') return false;
      if (expectedTokens !== undefined && cur.tokens !== expectedTokens) return false;
      conns.set(guard.uid, { ...cur, ...patch });
      return true;
    },
    async claimRefresh(guard, expectedTokens, now, leaseMs) {
      const cur = conns.get(guard.uid);
      if (!cur || cur.connVersion !== guard.connVersion || cur.status === 'disconnecting' || cur.status === 'reconnect' || !cur.tokens) {
        return { state: 'gone' };
      }
      if (cur.tokens !== expectedTokens) {
        return { state: 'refreshed', tokens: cur.tokens };
      }
      if ((cur.refreshLeaseUntil ?? 0) > now) {
        return { state: 'busy' };
      }
      conns.set(guard.uid, { ...cur, refreshLeaseUntil: now + leaseMs });
      return { state: 'claimed' };
    },
    async updateSend(uid, send, now) {
      const cur = conns.get(uid);
      if (!cur || cur.status === 'disconnecting') return false;
      conns.set(uid, { ...cur, send, updatedAt: now });
      return true;
    },
    async startDisconnect(uid, now) {
      const cur = conns.get(uid);
      if (!cur) return null;
      const nextVersion = cur.connVersion + 1;
      conns.set(uid, {
        ...cur,
        status: 'disconnecting',
        tokens: null,
        errorCode: null,
        connVersion: nextVersion,
        refreshLeaseUntil: 0,
        updatedAt: now,
      });
      return { connVersion: nextVersion, tokens: cur.tokens };
    },
    async finishDisconnect(uid, connVersion) {
      const cur = conns.get(uid);
      if (cur && cur.connVersion === connVersion) conns.delete(uid);
    },
    async createAttempt(id, attempt) {
      attempts.set(id, { ...attempt });
    },
    async getAttempt(id) {
      const a = attempts.get(id);
      return a ? { ...a } : null;
    },
    async claimAttempt(id, checkState, now) {
      const a = attempts.get(id);
      if (!a) return { state: 'not_found' };
      if (!checkState(a)) return { state: 'bad_state' };
      if (a.outcome !== 'pending') return { state: 'done', outcome: a.outcome };
      if (now > a.expiresAt) {
        attempts.set(id, { ...a, outcome: 'expired' });
        return { state: 'expired' };
      }
      attempts.set(id, { ...a, outcome: 'processing' });
      return { state: 'claimed', attempt: { ...a } };
    },
    async finishAttempt(id, outcome) {
      const a = attempts.get(id);
      if (!a || (a.outcome !== 'pending' && a.outcome !== 'processing')) return;
      attempts.set(id, { ...a, outcome });
    },
    async getDelivery(uid, workoutId) {
      const d = userDeliveries(uid).get(workoutId);
      return d ? { ...d } : null;
    },
    async claimDelivery(guard, record, replace, staleMs) {
      const cur = conns.get(guard.uid);
      if (!cur || cur.connVersion !== guard.connVersion || cur.status === 'disconnecting') return null;
      const existing = userDeliveries(guard.uid).get(record.workoutId);
      if (existing) {
        const stale = existing.state === 'claimed' && record.claimedAt - existing.claimedAt > staleMs;
        if (!stale && !replace.has(existing.state)) {
          return { claimed: false, existing: { ...existing } };
        }
      }
      userDeliveries(guard.uid).set(record.workoutId, { ...record });
      return { claimed: true };
    },
    async updateDelivery(guard, workoutId, patch) {
      const cur = conns.get(guard.uid);
      if (!cur || cur.connVersion !== guard.connVersion) return false;
      const existing = userDeliveries(guard.uid).get(workoutId) ?? ({ workoutId, connVersion: guard.connVersion } as XhaleDelivery);
      userDeliveries(guard.uid).set(workoutId, { ...existing, ...patch });
      return true;
    },
    async releaseDelivery(guard, workoutId) {
      const cur = conns.get(guard.uid);
      if (!cur || cur.connVersion !== guard.connVersion) return false;
      userDeliveries(guard.uid).delete(workoutId);
      return true;
    },
    async recentDeliveries(uid, limit) {
      return [...userDeliveries(uid).values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
    },
    async deleteDeliveries(uid) {
      deliveries.delete(uid);
    },
  };
}

const fakeCrypter: Crypter = {
  async encrypt(uid, plaintext) {
    return `enc:${uid}:${plaintext}`;
  },
  async decrypt(uid, ciphertext) {
    const prefix = `enc:${uid}:`;
    if (!ciphertext.startsWith(prefix)) throw new Error('Wrong uid or ciphertext');
    return ciphertext.slice(prefix.length);
  },
};

const START_MS = Date.UTC(2026, 11, 15, 9, 0, 0);
const END_MS = Date.UTC(2026, 11, 15, 9, 30, 0);
const WORKOUT_ID = '11111111-2222-3333-4444-555555555555';

function makeFitGzip(override: Partial<FitInput> = {}): string {
  const input: FitInput = {
    sport: 1,
    subSport: 0,
    startMs: START_MS,
    endMs: END_MS,
    tzOffsetS: 0,
    pauses: [],
    route: [],
    hr: [{ t: START_MS + 1000, v: 150 }],
    power: [],
    cadence: [],
    distance: [],
    totals: { distanceM: 5000, kcal: 320, ascentM: 0, avgHr: 150, maxHr: 170 },
    ...override,
  };
  return gzipSync(encodeFit(input)).toString('base64');
}

function makeFacts(override: Partial<WorkoutFacts> = {}): WorkoutFacts {
  return {
    id: WORKOUT_ID,
    s: START_MS,
    e: END_MS,
    actName: 'Running',
    bid: 'com.apple.health.workout',
    metadata: {},
    distM: 5000,
    tz: 'Europe/London',
    ...override,
  };
}

describe('Train xHale HTTP client', () => {
  it('validates write and upload scopes strictly', () => {
    expect(hasRequiredXhaleScopes('')).toBe(false);
    expect(hasRequiredXhaleScopes('read write')).toBe(false);
    expect(hasRequiredXhaleScopes('upload')).toBe(false);
    expect(hasRequiredXhaleScopes('write upload')).toBe(true);
    expect(hasRequiredXhaleScopes('read,write,upload')).toBe(true);
  });

  it('builds OAuth authorize URL and handles token exchange, refresh, revoke, and uploads over fetch', async () => {
    const calls: { url: string; method: string; auth: string; contentType: string; bodyText: string }[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      const auth = headers.get('authorization') ?? '';
      const contentType = headers.get('content-type') ?? '';
      let bodyText = '';
      if (typeof init?.body === 'string') bodyText = init.body;
      else if (init?.body instanceof FormData) bodyText = [...init.body.keys()].join(',');
      calls.push({ url, method: init?.method ?? 'GET', auth, contentType, bodyText });

      if (url === XHALE_TOKEN_URL && bodyText.includes('authorization_code')) {
        return new Response(JSON.stringify({ access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 3600, scope: 'write upload' }), { status: 200 });
      }
      if (url === XHALE_TOKEN_URL && bodyText.includes('refresh_token')) {
        return new Response(JSON.stringify({ access_token: 'acc-2', expires_in: 7200 }), { status: 200 });
      }
      if (url === XHALE_REVOKE_URL) {
        return new Response(null, { status: 204 });
      }
      if (url === XHALE_UPLOAD_URL && calls.filter((c) => c.url === XHALE_UPLOAD_URL).length === 1) {
        return new Response(JSON.stringify({ id: 4332 }), { status: 201 });
      }
      if (url === XHALE_UPLOAD_URL && calls.filter((c) => c.url === XHALE_UPLOAD_URL).length === 2) {
        return new Response(JSON.stringify({ id: 4332 }), { status: 200 });
      }
      if (url === XHALE_UPLOAD_URL && calls.filter((c) => c.url === XHALE_UPLOAD_URL).length === 3) {
        return new Response('Unsupported Media Type', { status: 415 });
      }
      return new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '120' } });
    });

    const client = createXhaleClient(fetchMock, () => 1_700_000_000_000);
    const authUrl = new URL(client.authorizeUrl({
      clientId: 'cid',
      redirectUri: 'https://krok-1d60a.web.app/connect/xhale/callback',
      state: 'abc.xyz',
    }));
    expect(`${authUrl.origin}${authUrl.pathname}`).toBe(XHALE_AUTHORIZE_URL);
    expect(authUrl.searchParams.get('response_type')).toBe('code');
    expect(authUrl.searchParams.get('scope')).toBe('write upload');
    expect(authUrl.searchParams.get('code_challenge')).toBeNull();

    const exchanged = await client.exchangeCode({
      clientId: 'cid',
      clientSecret: 'csec',
      redirectUri: 'https://krok-1d60a.web.app/connect/xhale/callback',
      code: 'code123',
      now: 1_000,
    });
    expect(exchanged).toEqual({ accessToken: 'acc-1', refreshToken: 'ref-1', expiresAtMs: 3_601_000, scope: 'write upload' });
    expect(calls[0]?.auth).toBe(`Basic ${Buffer.from('cid:csec').toString('base64')}`);

    const refreshed = await client.refreshToken({
      clientId: 'cid',
      clientSecret: 'csec',
      refreshToken: 'ref-1',
      now: 2_000,
    });
    expect(refreshed).toEqual({ accessToken: 'acc-2', refreshToken: 'ref-1', expiresAtMs: 7_202_000 });

    await client.revokeToken({ clientId: 'cid', clientSecret: 'csec', token: 'ref-1', tokenTypeHint: 'refresh_token' });
    expect(calls[2]?.bodyText).toContain('token_type_hint=refresh_token');

    const fit = Buffer.from(makeFitGzip(), 'base64');
    await expect(client.uploadFit('acc-2', fit)).resolves.toEqual({ kind: 'processed', remoteId: '4332' });
    expect(calls[3]?.auth).toBe('Bearer acc-2');
    expect(calls[3]?.bodyText).toBe('file');
    await expect(client.uploadFit('acc-2', fit)).resolves.toEqual({ kind: 'duplicate', remoteId: '4332' });
    await expect(client.uploadFit('acc-2', fit)).rejects.toMatchObject({ code: 'rejected', status: 415 });
    await expect(client.uploadFit('acc-2', fit)).rejects.toMatchObject({ code: 'rate_limited', retryAfterMs: 120_000 });
  });
});

describe('Train xHale OAuth connect & revoke', () => {
  function setupConnect(opts?: {
    store?: XhaleStore;
    now?: number;
    clientOverrides?: Partial<XhaleClient>;
  }) {
    let now = opts?.now ?? START_MS;
    const store = opts?.store ?? makeMemoryXhaleStore();
    const enqueuedRevokes: { uid: string; tokens: string }[] = [];
    const client: XhaleClient = {
      authorizeUrl: ({ clientId, redirectUri, state }) => `${XHALE_AUTHORIZE_URL}?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`,
      exchangeCode: vi.fn(async () => ({ accessToken: 'acc', refreshToken: 'ref', expiresAtMs: now + 3_600_000 })),
      refreshToken: vi.fn(async () => ({ accessToken: 'acc-2', refreshToken: 'ref-2', expiresAtMs: now + 3_600_000 })),
      revokeToken: vi.fn(async () => undefined),
      uploadFit: vi.fn(async () => ({ kind: 'processed' as const })),
      ...opts?.clientOverrides,
    };
    const deps: XhaleConnectDeps = {
      store,
      client,
      crypter: fakeCrypter,
      clientId: 'cid',
      clientSecret: async () => 'csec',
      redirectUri: 'https://krok-1d60a.web.app/connect/xhale/callback',
      enqueueRevoke: async (uid, encryptedTokens) => { enqueuedRevokes.push({ uid, tokens: encryptedTokens }); },
      now: () => now,
    };
    return { deps, store, client, enqueuedRevokes, setNow: (t: number) => { now = t; } };
  }

  it('rejects disabled accounts, validates non-string code and concurrent callbacks, and checks scope when returned', async () => {
    const { deps, store, client } = setupConnect();
    await expect(startXhaleConnect(deps, 'u1', false)).rejects.toMatchObject({ code: 'failed-precondition' });

    const { attempt, url } = await startXhaleConnect(deps, 'u1', true);
    const state = new URL(url).searchParams.get('state')!;
    expect(attempt).toMatch(/^[a-f0-9]{32}$/);

    // Array query code fails safely
    await expect(handleXhaleCallback(deps, { state, code: ['bad'] })).resolves.toEqual({ status: 200, outcome: 'error' });

    // Start fresh for concurrent callback race
    const second = await startXhaleConnect(deps, 'u1', true);
    const secondState = new URL(second.url).searchParams.get('state')!;
    const [r1, r2] = await Promise.all([
      handleXhaleCallback(deps, { state: secondState, code: 'good-code' }),
      handleXhaleCallback(deps, { state: secondState, code: 'good-code' }),
    ]);
    expect([r1.outcome, r2.outcome].sort()).toEqual(['error', 'ok']);
    expect(client.exchangeCode).toHaveBeenCalledTimes(1);
    await expect(getXhaleConnectResult(store, 'u1', second.attempt)).resolves.toEqual({ outcome: 'ok' });

    // Missing scope revokes temporary grant and returns missing_scope
    const badScopeCtx = setupConnect({
      clientOverrides: {
        exchangeCode: vi.fn(async () => ({ accessToken: 'acc-bad', refreshToken: 'ref-bad', expiresAtMs: START_MS + 1000, scope: 'read write' })),
      },
    });
    const third = await startXhaleConnect(badScopeCtx.deps, 'u2', true);
    const thirdState = new URL(third.url).searchParams.get('state')!;
    const res = await handleXhaleCallback(badScopeCtx.deps, { state: thirdState, code: 'ok' });
    expect(res).toEqual({ status: 200, outcome: 'missing_scope' });
    expect(badScopeCtx.client.revokeToken).toHaveBeenCalledWith(expect.objectContaining({ token: 'ref-bad', tokenTypeHint: 'refresh_token' }));
  });

  it('disconnects, updates send settings, and retries transient revoke errors up to 3 times', async () => {
    const { deps, store, enqueuedRevokes } = setupConnect();
    const { url } = await startXhaleConnect(deps, 'u1', true);
    await handleXhaleCallback(deps, { state: new URL(url).searchParams.get('state')!, code: 'code' });
    await setXhaleSendSettings(store, 'u1', { mode: 'types', types: ['Running'] }, START_MS);
    await disconnectXhale(deps, 'u1');
    expect(await store.get('u1')).toBeNull();
    expect(enqueuedRevokes).toHaveLength(1);

    let attempts = 0;
    const revokeMock = vi.fn(async ({ tokenTypeHint }: { tokenTypeHint?: string }) => {
      attempts++;
      if ((attempts === 1 || attempts === 3) && tokenTypeHint === 'refresh_token') throw new XhaleError('bad_request', 'consumed', 400);
      if (attempts === 2 && tokenTypeHint === 'access_token') throw new XhaleError('unavailable', '502', 502);
    });
    await runXhaleRevoke({
      client: { ...deps.client, revokeToken: revokeMock },
      crypter: fakeCrypter,
      clientId: 'cid',
      clientSecret: async () => 'csec',
      sleep: async () => undefined,
    }, 'u1', enqueuedRevokes[0]!.tokens);
    expect(revokeMock).toHaveBeenCalledTimes(4); // attempt 1 (refresh 400 -> access 502) + attempt 2 (refresh 400 -> access ok)

    // Both consumed -> exits without error
    await runXhaleRevoke({
      client: { ...deps.client, revokeToken: vi.fn(async () => { throw new XhaleError('bad_request', 'gone', 400); }) },
      crypter: fakeCrypter,
      clientId: 'cid',
      clientSecret: async () => 'csec',
      sleep: async () => undefined,
    }, 'u1', enqueuedRevokes[0]!.tokens);
  });

  it('never offers Train xHale to synthetic or reviewer accounts and matches iOS status JSON', async () => {
    expect(xhaleOfferedTo('synthetic-monitor', true, '')).toBe(false);
    expect(xhaleOfferedTo('krok-reviewer-directory', true, '')).toBe(false);
    expect(xhaleOfferedTo('real-user-1', true, '')).toBe(true);

    const store = makeMemoryXhaleStore();
    await expect(xhaleStatus(store, 'u1', false)).resolves.toMatchObject({
      offered: false,
      connected: false,
      connVersion: 0,
      recent: [],
    });

    const conn = await store.saveConnected('u1', 'enc:u1:tok', START_MS);
    const guard = { uid: 'u1', connVersion: conn.connVersion };
    await store.claimDelivery(guard, {
      workoutId: WORKOUT_ID,
      connVersion: conn.connVersion,
      state: 'claimed',
      reason: null,
      claimedAt: START_MS,
      handedAt: null,
      updatedAt: START_MS,
    }, new Set(), 60_000);
    await store.updateDelivery(guard, WORKOUT_ID, { state: 'processed', handedAt: START_MS + 1000, updatedAt: START_MS + 2000 });
    await store.claimDelivery(guard, {
      workoutId: 'W-CLAIMED',
      connVersion: conn.connVersion,
      state: 'claimed',
      reason: null,
      claimedAt: START_MS + 3000,
      handedAt: null,
      updatedAt: START_MS + 3000,
    }, new Set(), 60_000);

    const status = await xhaleStatus(store, 'u1', true);
    expect(status.connVersion).toBe(1);
    expect(status.recent).toEqual([
      { workoutId: WORKOUT_ID, state: 'processed', reason: null, updatedAt: START_MS + 2000 },
    ]);
  });
});

describe('Train xHale workout upload relay', () => {
  function setupUpload(opts?: { conn?: Partial<XhaleConnection>; client?: Partial<XhaleClient>; facts?: WorkoutFacts | null }) {
    let now = END_MS + 60_000;
    const encrypted = `enc:u1:${JSON.stringify({ accessToken: 'acc-live', refreshToken: 'ref-live', expiresAtMs: now + 3_600_000 })}`;
    const store = makeMemoryXhaleStore({
      uid: 'u1',
      conn: {
        status: 'ok',
        errorCode: null,
        tokens: encrypted,
        connVersion: 1,
        connectedAt: START_MS - 60_000,
        updatedAt: START_MS - 60_000,
        send: DEFAULT_SEND,
        refreshLeaseUntil: 0,
        ...opts?.conn,
      },
    });
    const client: XhaleClient = {
      authorizeUrl: () => '',
      exchangeCode: async () => { throw new Error('unused'); },
      refreshToken: vi.fn(async () => ({ accessToken: 'acc-refreshed', refreshToken: 'ref-new', expiresAtMs: now + 3_600_000 })),
      revokeToken: async () => undefined,
      uploadFit: vi.fn(async () => ({ kind: 'processed' as const, remoteId: '99' })),
      ...opts?.client,
    };
    const deps = {
      store,
      crypter: fakeCrypter,
      client,
      clientId: 'cid',
      clientSecret: async () => 'csec',
      lookup: {
        async find() {
          if (opts?.facts === null) return null;
          return { target: opts?.facts ?? makeFacts(), neighbours: [] };
        },
        async history() { return []; },
      },
      now: () => now,
      sleep: async () => undefined,
    };
    return { deps, store, client, setNow: (t: number) => { now = t; } };
  }

  it('enforces skip rules in decideXhale', () => {
    expect(decideXhale(makeFacts({ bid: 'com.strava.app' }), { connectedAt: 0 }, DEFAULT_SEND, { manual: false, now: END_MS })).toEqual({ send: false, why: 'strava_origin' });
    expect(decideXhale(makeFacts({ metadata: { HKWasUserEntered: true } }), { connectedAt: 0 }, DEFAULT_SEND, { manual: false, now: END_MS })).toEqual({ send: false, why: 'manual_entry' });
    expect(decideXhale(makeFacts({ bid: '' }), { connectedAt: 0 }, DEFAULT_SEND, { manual: false, now: END_MS })).toEqual({ send: false, why: 'unknown_source' });
    expect(decideXhale(makeFacts(), { connectedAt: END_MS + 1 }, DEFAULT_SEND, { manual: false, now: END_MS })).toEqual({ send: false, why: 'before_connect' });
    expect(decideXhale(makeFacts({ actName: 'Yoga' }), { connectedAt: 0 }, { mode: 'types', types: ['Running'] }, { manual: false, now: END_MS })).toEqual({ send: false, why: 'type_not_selected' });
  });

  it('uploads FIT cleanly, recognizes 200 duplicate without pre-fetch, maps 415 and 500 safely, and never auto-resends delivery_unknown', async () => {
    const fitGzip = makeFitGzip();
    const { deps, store } = setupUpload();
    const ok = await relayXhaleUpload(deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip });
    expect(ok).toEqual({ result: 'sent', state: 'processed' });
    expect(await relayXhaleUpload(deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'already', state: 'processed' });

    const dupCtx = setupUpload({ client: { uploadFit: vi.fn(async () => ({ kind: 'duplicate' as const })) } });
    expect(await relayXhaleUpload(dupCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'duplicate' });

    const rejCtx = setupUpload({ client: { uploadFit: vi.fn(async () => { throw new XhaleError('rejected', 'http_415', 415); }) } });
    expect(await relayXhaleUpload(rejCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'failed' });

    const unkCtx = setupUpload({ client: { uploadFit: vi.fn(async () => { throw new XhaleError('unavailable', 'http_500', 500); }) } });
    expect(await relayXhaleUpload(unkCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'delivery_unknown' });
    expect(await relayXhaleUpload(unkCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'already', state: 'delivery_unknown' });
    expect(await store.get('u1')).toMatchObject({ status: 'ok' });
  });

  it('serializes concurrent refresh requests, retries once after 401, and marks reconnect on 403', async () => {
    const fitGzip = makeFitGzip();
    const expiredTokens = `enc:u1:${JSON.stringify({ accessToken: 'acc-old', refreshToken: 'ref-old', expiresAtMs: START_MS })}`;
    const refreshMock = vi.fn(async () => ({ accessToken: 'acc-fresh', refreshToken: 'ref-fresh', expiresAtMs: END_MS + 3_600_000 }));
    const uploadMock = vi.fn(async () => ({ kind: 'processed' as const }));
    const w2 = '22222222-2222-3333-4444-555555555555';
    const ctx = setupUpload({
      conn: { tokens: expiredTokens },
      client: { refreshToken: refreshMock, uploadFit: uploadMock },
    });
    const [a1, a2] = await Promise.all([
      relayXhaleUpload(ctx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip }),
      relayXhaleUpload(ctx.deps, 'u1', { workoutId: w2, connVersion: 1, startHint: START_MS, fitGzip }),
    ]);
    expect(a1).toEqual({ result: 'sent', state: 'processed' });
    expect(a2).toEqual({ result: 'sent', state: 'processed' });
    expect(refreshMock).toHaveBeenCalledTimes(1);

    // 401 -> refresh -> retry once
    let uploadCalls = 0;
    const retry401 = setupUpload({
      client: {
        uploadFit: vi.fn(async (tok) => {
          uploadCalls++;
          if (uploadCalls === 1 && tok === 'acc-live') throw new XhaleError('unauthorized', 'http_401', 401);
          return { kind: 'processed' as const };
        }),
      },
    });
    expect(await relayXhaleUpload(retry401.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'processed' });
    expect(uploadCalls).toBe(2);

    // 403 -> reconnect and delivery released
    const forb = setupUpload({
      client: { uploadFit: vi.fn(async () => { throw new XhaleError('forbidden', 'http_403', 403); }) },
    });
    expect(await relayXhaleUpload(forb.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'reconnect' });
    expect(await forb.store.get('u1')).toMatchObject({ status: 'reconnect', errorCode: 'forbidden' });
    expect(await forb.store.getDelivery('u1', WORKOUT_ID)).toBeNull();
  });
});
