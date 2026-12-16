import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import type { Crypter } from '../../src/finalsurge/crypto.js';
import { encodeFit, type FitInput } from '../../src/strava/fit.js';
import type { WorkoutFacts } from '../../src/strava/upload.js';
import {
  createMmtClient,
  mapActivityType,
  MMT_ACTIVITY_TYPES,
  MMT_AUTHORIZE_URL,
  MMT_REVOKE_URL,
  MMT_TOKEN_URL,
  MMT_UPLOAD_URL,
  MmtError,
  type MmtClient,
} from '../../src/mmt/client.js';
import {
  disconnectMmt,
  getMmtConnectResult,
  handleMmtCallback,
  mmtOfferedTo,
  mmtStatus,
  runMmtRevoke,
  setMmtSendSettings,
  startMmtConnect,
  type MmtConnectDeps,
} from '../../src/mmt/connect.js';
import {
  DEFAULT_SEND,
  type MmtAttempt,
  type MmtConnection,
  type MmtDelivery,
  type MmtStore,
} from '../../src/mmt/store.js';
import { decideMmt, relayMmtUpload } from '../../src/mmt/upload.js';

function makeMemoryMmtStore(initial?: { uid?: string; conn?: MmtConnection }): MmtStore {
  const conns = new Map<string, MmtConnection>();
  if (initial?.uid && initial?.conn) conns.set(initial.uid, initial.conn);
  const attempts = new Map<string, MmtAttempt>();
  const deliveries = new Map<string, Map<string, MmtDelivery>>();

  return {
    async get(uid) {
      return conns.get(uid) ?? null;
    },
    async current(uid) {
      const conn = conns.get(uid);
      return conn ? { guard: { uid, connVersion: conn.connVersion }, conn } : null;
    },
    async saveConnected(uid, encryptedTokens, now) {
      const prev = conns.get(uid);
      const next: MmtConnection = {
        status: 'ok',
        errorCode: null,
        tokens: encryptedTokens,
        connVersion: (prev?.connVersion ?? 0) + 1,
        connectedAt: prev && prev.status !== 'disconnecting' ? prev.connectedAt : now,
        updatedAt: now,
        send: prev && prev.status !== 'disconnecting' ? prev.send : DEFAULT_SEND,
        refreshLeaseUntil: 0,
      };
      conns.set(uid, next);
      return next;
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
      if (!cur || cur.connVersion !== guard.connVersion || cur.status === 'disconnecting' || !cur.tokens) {
        return { state: 'gone' };
      }
      if (cur.status === 'reconnect') return { state: 'reconnect' };
      if (cur.tokens !== expectedTokens) return { state: 'refreshed', tokens: cur.tokens };
      if ((cur.refreshLeaseUntil ?? 0) > now) return { state: 'busy' };
      conns.set(guard.uid, { ...cur, refreshLeaseUntil: now + leaseMs, updatedAt: now });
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
      const connVersion = cur.connVersion + 1;
      conns.set(uid, { ...cur, status: 'disconnecting', tokens: null, refreshLeaseUntil: 0, connVersion, updatedAt: now });
      return { connVersion, tokens: cur.tokens };
    },
    async finishDisconnect(uid, connVersion) {
      const cur = conns.get(uid);
      if (cur && cur.connVersion === connVersion && cur.status === 'disconnecting') conns.delete(uid);
    },
    async createAttempt(id, attempt) {
      attempts.set(id, attempt);
    },
    async getAttempt(id) {
      return attempts.get(id) ?? null;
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
      return { state: 'claimed', attempt: a };
    },
    async finishAttempt(id, outcome) {
      const a = attempts.get(id);
      if (a && (a.outcome === 'pending' || a.outcome === 'processing')) {
        attempts.set(id, { ...a, outcome });
      }
    },
    async getDelivery(uid, workoutId) {
      return deliveries.get(uid)?.get(workoutId) ?? null;
    },
    async claimDelivery(guard, record, replace, staleMs) {
      const cur = conns.get(guard.uid);
      if (!cur || cur.connVersion !== guard.connVersion || cur.status === 'disconnecting') return null;
      const map = deliveries.get(guard.uid) ?? new Map<string, MmtDelivery>();
      deliveries.set(guard.uid, map);
      const existing = map.get(record.workoutId);
      if (existing) {
        const stale = existing.state === 'claimed' && record.claimedAt - existing.claimedAt > staleMs;
        if (!stale && !replace.has(existing.state)) return { claimed: false, existing };
      }
      map.set(record.workoutId, record);
      return { claimed: true };
    },
    async updateDelivery(guard, workoutId, patch) {
      const cur = conns.get(guard.uid);
      if (!cur || cur.connVersion !== guard.connVersion) return false;
      const map = deliveries.get(guard.uid) ?? new Map<string, MmtDelivery>();
      deliveries.set(guard.uid, map);
      const prev = map.get(workoutId);
      if (!prev) return false;
      map.set(workoutId, { ...prev, ...patch });
      return true;
    },
    async releaseDelivery(guard, workoutId) {
      const cur = conns.get(guard.uid);
      if (!cur || cur.connVersion !== guard.connVersion) return false;
      deliveries.get(guard.uid)?.delete(workoutId);
      return true;
    },
    async recentDeliveries(uid, limit) {
      return [...(deliveries.get(uid)?.values() ?? [])].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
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
    ...override,
  };
}

describe('Map My Tracks activity mapping', () => {
  it('maps Apple Health types onto Map My Tracks 42-value enum with miscellaneous fallback', () => {
    expect(mapActivityType('Running', false)).toBe('running');
    expect(mapActivityType('Cycling', false)).toBe('cycling');
    expect(mapActivityType('Cycling', true)).toBe('indoor cycling');
    expect(mapActivityType('Hiking', false)).toBe('hiking');
    expect(mapActivityType('Traditional Strength Training', false)).toBe('miscellaneous');
    expect(MMT_ACTIVITY_TYPES.size).toBe(41);
    for (const sample of ['Running', 'Cycling', 'Walking', 'Hiking', 'Swimming', 'Rowing', 'HIIT', 'Yoga']) {
      expect(MMT_ACTIVITY_TYPES.has(mapActivityType(sample, false))).toBe(true);
    }
  });
});

describe('Map My Tracks HTTP client', () => {
  it('builds OAuth URL, handles single-use token rotation, revoke, duplicate status, and 403 upload validation vs auth', async () => {
    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = init?.body;
      const headers = (init?.headers ?? {}) as Record<string, string>;

      if (url === MMT_TOKEN_URL) {
        expect(headers.Authorization).toBe(`Basic ${Buffer.from('cid:csec').toString('base64')}`);
        const text = String(body);
        if (text.includes('grant_type=authorization_code')) {
          return new Response(JSON.stringify({ access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 3600 }), { status: 200 });
        }
        if (text.includes('refresh_token=ref-old-no-rot')) {
          return new Response(JSON.stringify({ access_token: 'acc-2', expires_in: 3600 }), { status: 200 });
        }
        return new Response(JSON.stringify({ access_token: 'acc-2', refresh_token: 'ref-2', expires_in: 3600 }), { status: 200 });
      }
      if (url === MMT_REVOKE_URL) {
        expect(headers.Authorization).toBe(`Basic ${Buffer.from('cid:csec').toString('base64')}`);
        return new Response(null, { status: 204 });
      }
      if (url === MMT_UPLOAD_URL) {
        expect(headers.Authorization).toBe('Bearer acc-live');
        const fd = body as FormData;
        expect(fd.get('status')).toBe('private');
        expect(fd.get('activity_type')).toBe('cycling');
        const name = fd.get('activity_name');
        if (name === 'DUP') return new Response(JSON.stringify({ function: 'uploadActivity', status: 'Activity already exists', activity_id: 9 }), { status: 200 });
        if (name === 'ERR403_PARAM') return new Response(JSON.stringify({ function: 'uploadActivity', error: 'INVALID_PARAMENTER', message: 'Bad activity_type' }), { status: 403 });
        if (name === 'ERR403_TOKEN') return new Response(JSON.stringify({ function: 'uploadActivity', error: 'INVALID_TOKEN' }), { status: 403 });
        if (name === 'ERR403_FORBIDDEN_JSON') return new Response(JSON.stringify({ function: 'uploadActivity', error: 'FORBIDDEN' }), { status: 403 });
        if (name === 'ERR403_AUTH') return new Response('Forbidden', { status: 403 });
        if (name === 'MISSING_ID') return new Response(JSON.stringify({ function: 'uploadActivity' }), { status: 200 });
        return new Response(JSON.stringify({ function: 'uploadActivity', activity_id: 12345 }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const client = createMmtClient(fetchMock, () => START_MS);
    const authUrl = new URL(client.authorizeUrl({ clientId: 'cid', redirectUri: 'https://krok-1d60a.web.app/connect/mapmytracks/callback', state: 'st' }));
    expect(authUrl.origin + authUrl.pathname).toBe(MMT_AUTHORIZE_URL);
    expect(authUrl.searchParams.get('response_type')).toBe('code');

    const exchanged = await client.exchangeCode({ clientId: 'cid', clientSecret: 'csec', redirectUri: 'https://krok-1d60a.web.app/connect/mapmytracks/callback', code: 'c1', now: START_MS });
    expect(exchanged).toEqual({ accessToken: 'acc-1', refreshToken: 'ref-1', expiresAtMs: START_MS + 3_600_000 });

    const rotated = await client.refreshToken({ clientId: 'cid', clientSecret: 'csec', refreshToken: 'ref-1', now: START_MS });
    expect(rotated.refreshToken).toBe('ref-2');

    // Strict zero-grace rotation: missing new refresh token triggers unauthorized -> reconnect
    await expect(client.refreshToken({ clientId: 'cid', clientSecret: 'csec', refreshToken: 'ref-old-no-rot', now: START_MS }))
      .rejects.toMatchObject({ code: 'unauthorized', detail: 'missing_rotated_refresh_token' });

    await client.revokeToken({ clientId: 'cid', clientSecret: 'csec', token: 'ref-2', tokenTypeHint: 'refresh_token' });

    const fitBytes = Buffer.from(makeFitGzip(), 'base64');
    await expect(client.uploadActivity('acc-live', fitBytes, { activityType: 'cycling', activityName: 'Ride' })).resolves.toEqual({ kind: 'processed', remoteId: '12345' });
    await expect(client.uploadActivity('acc-live', fitBytes, { activityType: 'cycling', activityName: 'DUP' })).resolves.toEqual({ kind: 'duplicate', remoteId: '9' });
    await expect(client.uploadActivity('acc-live', fitBytes, { activityType: 'cycling', activityName: 'ERR403_PARAM' })).rejects.toMatchObject({ code: 'rejected' });
    await expect(client.uploadActivity('acc-live', fitBytes, { activityType: 'cycling', activityName: 'ERR403_TOKEN' })).rejects.toMatchObject({ code: 'unauthorized', detail: 'INVALID_TOKEN' });
    await expect(client.uploadActivity('acc-live', fitBytes, { activityType: 'cycling', activityName: 'ERR403_FORBIDDEN_JSON' })).rejects.toMatchObject({ code: 'forbidden', detail: 'FORBIDDEN' });
    await expect(client.uploadActivity('acc-live', fitBytes, { activityType: 'cycling', activityName: 'ERR403_AUTH' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(client.uploadActivity('acc-live', fitBytes, { activityType: 'cycling', activityName: 'MISSING_ID' })).rejects.toMatchObject({ code: 'changed' });
  });
});

describe('Map My Tracks OAuth connect, status & revoke', () => {
  function setupConnect(opts?: { store?: MmtStore; clientOverrides?: Partial<MmtClient> }) {
    const now = START_MS;
    const store = opts?.store ?? makeMemoryMmtStore();
    const enqueuedRevokes: { uid: string; tokens: string }[] = [];
    const client: MmtClient = {
      authorizeUrl: ({ clientId, redirectUri, state }) => `${MMT_AUTHORIZE_URL}?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`,
      exchangeCode: vi.fn(async () => ({ accessToken: 'acc', refreshToken: 'ref', expiresAtMs: now + 3_600_000 })),
      refreshToken: vi.fn(async () => ({ accessToken: 'acc-2', refreshToken: 'ref-2', expiresAtMs: now + 3_600_000 })),
      revokeToken: vi.fn(async () => undefined),
      uploadActivity: vi.fn(async () => ({ kind: 'processed' as const, remoteId: '1' })),
      ...opts?.clientOverrides,
    };
    const deps: MmtConnectDeps = {
      store,
      client,
      crypter: fakeCrypter,
      clientId: 'cid',
      clientSecret: async () => 'csec',
      redirectUri: 'https://krok-1d60a.web.app/connect/mapmytracks/callback',
      enqueueRevoke: async (uid, encryptedTokens) => { enqueuedRevokes.push({ uid, tokens: encryptedTokens }); },
      now: () => now,
    };
    return { deps, store, client, enqueuedRevokes };
  }

  it('excludes synthetic/reviewer UIDs, matches iOS status JSON, and handles concurrent callbacks + revoke retries', async () => {
    expect(mmtOfferedTo('synthetic-monitor', true, '')).toBe(false);
    expect(mmtOfferedTo('krok-reviewer-directory', true, '')).toBe(false);
    expect(mmtOfferedTo('real-user-1', true, '')).toBe(true);

    const { deps, store, client, enqueuedRevokes } = setupConnect();
    await expect(mmtStatus(store, 'u1', false)).resolves.toMatchObject({ offered: false, connected: false, connVersion: 0, recent: [] });

    await expect(startMmtConnect(deps, 'u1', false)).rejects.toMatchObject({ code: 'failed-precondition' });
    const started = await startMmtConnect(deps, 'u1', true);
    const state = new URL(started.url).searchParams.get('state')!;
    const [r1, r2] = await Promise.all([
      handleMmtCallback(deps, { state, code: 'good' }),
      handleMmtCallback(deps, { state, code: 'good' }),
    ]);
    expect([r1.outcome, r2.outcome].sort()).toEqual(['error', 'ok']);
    expect(client.exchangeCode).toHaveBeenCalledTimes(1);
    await expect(getMmtConnectResult(store, 'u1', started.attempt)).resolves.toEqual({ outcome: 'ok' });

    await setMmtSendSettings(store, 'u1', { mode: 'types', types: ['Running'] }, START_MS);
    const conn = (await store.get('u1'))!;
    await store.claimDelivery({ uid: 'u1', connVersion: conn.connVersion }, {
      workoutId: WORKOUT_ID,
      connVersion: conn.connVersion,
      state: 'claimed',
      reason: null,
      claimedAt: START_MS,
      handedAt: null,
      updatedAt: START_MS,
    }, new Set(), 60_000);
    await store.updateDelivery({ uid: 'u1', connVersion: conn.connVersion }, WORKOUT_ID, { state: 'processed', handedAt: START_MS + 1000, updatedAt: START_MS + 2000 });
    await store.claimDelivery({ uid: 'u1', connVersion: conn.connVersion }, {
      workoutId: 'W-CLAIMED',
      connVersion: conn.connVersion,
      state: 'claimed',
      reason: null,
      claimedAt: START_MS + 3000,
      handedAt: null,
      updatedAt: START_MS + 3000,
    }, new Set(), 60_000);

    const status = await mmtStatus(store, 'u1', true);
    expect(status.connVersion).toBe(1);
    expect(status.recent).toEqual([{ workoutId: WORKOUT_ID, state: 'processed', reason: null, updatedAt: START_MS + 2000 }]);

    await disconnectMmt(deps, 'u1');
    expect(await store.get('u1')).toBeNull();
    expect(enqueuedRevokes).toHaveLength(1);

    let attempts = 0;
    const revokeMock = vi.fn(async ({ tokenTypeHint }: { tokenTypeHint?: string }) => {
      attempts++;
      if ((attempts === 1 || attempts === 3) && tokenTypeHint === 'refresh_token') throw new MmtError('bad_request', 'consumed', 400);
      if (attempts === 2 && tokenTypeHint === 'access_token') throw new MmtError('unavailable', '502', 502);
    });
    await runMmtRevoke({ ...deps, client: { ...deps.client, revokeToken: revokeMock }, sleep: async () => undefined }, 'u1', enqueuedRevokes[0]!.tokens);
    expect(revokeMock).toHaveBeenCalledTimes(4);
  });
});

describe('Map My Tracks workout upload relay', () => {
  function setupUpload(opts?: { conn?: Partial<MmtConnection>; client?: Partial<MmtClient>; facts?: WorkoutFacts | null; neighbours?: WorkoutFacts[] }) {
    let now = END_MS + 60_000;
    const encrypted = `enc:u1:${JSON.stringify({ accessToken: 'acc-live', refreshToken: 'ref-live', expiresAtMs: now + 3_600_000 })}`;
    const store = makeMemoryMmtStore({
      uid: 'u1',
      conn: {
        status: 'ok',
        errorCode: null,
        tokens: encrypted,
        connVersion: 1,
        connectedAt: START_MS - 60_000,
        updatedAt: START_MS,
        send: DEFAULT_SEND,
        refreshLeaseUntil: 0,
        ...opts?.conn,
      },
    });
    const client: MmtClient = {
      authorizeUrl: () => MMT_AUTHORIZE_URL,
      exchangeCode: vi.fn(async () => ({ accessToken: 'acc', refreshToken: 'ref', expiresAtMs: now + 3_600_000 })),
      refreshToken: vi.fn(async () => ({ accessToken: 'acc-new', refreshToken: 'ref-new', expiresAtMs: now + 3_600_000 })),
      revokeToken: vi.fn(async () => undefined),
      uploadActivity: vi.fn(async () => ({ kind: 'processed' as const, remoteId: '777' })),
      ...opts?.client,
    };
    const defaultFacts = opts?.facts === undefined ? makeFacts() : opts.facts;
    const deps = {
      store,
      crypter: fakeCrypter,
      client,
      clientId: 'cid',
      clientSecret: async () => 'csec',
      lookup: { find: vi.fn(async () => (defaultFacts ? { docId: 'd1', target: defaultFacts, neighbours: opts?.neighbours ?? [] } : null)) },
      now: () => now,
      sleep: async () => undefined,
    };
    return { deps, store, client, setNow: (t: number) => { now = t; } };
  }

  it('skips workouts sourced from Map My Tracks bundles or overlapping copies and respects manual/auto rules', () => {
    const conn = { connectedAt: END_MS - 10_000 };
    expect(decideMmt(makeFacts({ bid: 'com.mapmytracks.outfront' }), conn, DEFAULT_SEND, { manual: true, now: END_MS + 1000 })).toEqual({ send: false, why: 'mmt_origin' });
    expect(decideMmt(makeFacts(), conn, DEFAULT_SEND, {
      manual: false,
      now: END_MS + 1000,
      neighbours: [makeFacts({ id: 'MMT-COPY', bid: 'com.mapmytracks.outfront' })],
    })).toEqual({ send: false, why: 'overlaps_mmt_copy' });
    expect(decideMmt(makeFacts({ e: END_MS - 20_000 }), conn, DEFAULT_SEND, { manual: false, now: END_MS + 1000 })).toEqual({ send: false, why: 'before_connect' });
    expect(decideMmt(makeFacts({ e: END_MS - 20_000 }), conn, DEFAULT_SEND, { manual: true, now: END_MS + 1000 })).toEqual({ send: true, indoor: false });
  });

  it('serializes single-use refresh under lease, retries 401 once, maps 403 param->failed vs auth->reconnect, and handles gone/reconnect states', async () => {
    const fitGzip = makeFitGzip();
    const expiredTokens = `enc:u1:${JSON.stringify({ accessToken: 'acc-old', refreshToken: 'ref-old', expiresAtMs: START_MS })}`;
    const refreshMock = vi.fn(async () => ({ accessToken: 'acc-fresh', refreshToken: 'ref-fresh', expiresAtMs: END_MS + 3_600_000 }));
    const ctx = setupUpload({ conn: { tokens: expiredTokens }, client: { refreshToken: refreshMock } });
    const [a1, a2] = await Promise.all([
      relayMmtUpload(ctx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip }),
      relayMmtUpload(ctx.deps, 'u1', { workoutId: '22222222-2222-3333-4444-555555555555', connVersion: 1, startHint: START_MS, fitGzip }),
    ]);
    expect(a1).toEqual({ result: 'sent', state: 'processed' });
    expect(a2).toEqual({ result: 'sent', state: 'processed' });
    expect(refreshMock).toHaveBeenCalledTimes(1);

    let uploadCalls = 0;
    const retry401 = setupUpload({
      client: {
        uploadActivity: vi.fn(async (tok) => {
          uploadCalls++;
          if (uploadCalls === 1 && tok === 'acc-live') throw new MmtError('unauthorized', 'http_401', 401);
          return { kind: 'processed' as const, remoteId: '42' };
        }),
      },
    });
    expect(await relayMmtUpload(retry401.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'processed' });
    expect(uploadCalls).toBe(2);

    const paramErr = setupUpload({ client: { uploadActivity: vi.fn(async () => { throw new MmtError('rejected', 'INVALID_PARAMENTER', 403); }) } });
    expect(await relayMmtUpload(paramErr.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'failed' });

    const authErr = setupUpload({ client: { uploadActivity: vi.fn(async () => { throw new MmtError('forbidden', 'http_403', 403); }) } });
    expect(await relayMmtUpload(authErr.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'reconnect' });
    expect(await authErr.store.get('u1')).toMatchObject({ status: 'reconnect', errorCode: 'forbidden' });

    const overlapCtx = setupUpload({ neighbours: [makeFacts({ id: 'MMT-DUP', bid: 'uk.co.tinderhouse.mmt' })] });
    expect(await relayMmtUpload(overlapCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'skipped', why: 'overlaps_mmt_copy' });

    const unk = setupUpload({ client: { uploadActivity: vi.fn(async () => { throw new MmtError('unavailable', 'http_500', 500); }) } });
    expect(await relayMmtUpload(unk.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'delivery_unknown' });
    expect(await relayMmtUpload(unk.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'already', state: 'delivery_unknown' });

    const goneCtx = setupUpload({ conn: { tokens: expiredTokens } });
    vi.spyOn(goneCtx.store, 'claimRefresh').mockResolvedValueOnce({ state: 'gone' });
    expect(await relayMmtUpload(goneCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'disconnected' });
    expect(await goneCtx.store.get('u1')).toMatchObject({ status: 'ok' });

    const reconnectCtx = setupUpload({ conn: { tokens: expiredTokens } });
    vi.spyOn(reconnectCtx.store, 'claimRefresh').mockResolvedValueOnce({ state: 'reconnect' });
    expect(await relayMmtUpload(reconnectCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'reconnect' });
  });
});
