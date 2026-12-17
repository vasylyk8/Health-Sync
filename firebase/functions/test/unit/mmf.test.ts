import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import type { Crypter } from '../../src/finalsurge/crypto.js';
import { encodeFit, type FitInput } from '../../src/strava/fit.js';
import type { WorkoutFacts } from '../../src/strava/upload.js';
import {
  createMmfClient,
  MMF_AUTHORIZE_URL,
  MMF_REVOKE_URL,
  MMF_TOKEN_URL,
  MMF_WORKOUT_URL,
  MmfError,
  type MmfClient,
} from '../../src/mmf/client.js';
import { convertFitToMapMyFitness, mapMmfActivityTypeHref } from '../../src/mmf/convert.js';
import {
  disconnectMmf,
  getMmfConnectResult,
  handleMmfCallback,
  mmfOfferedTo,
  mmfStatus,
  runMmfRevoke,
  setMmfSendSettings,
  startMmfConnect,
  type MmfConnectDeps,
} from '../../src/mmf/connect.js';
import {
  DEFAULT_SEND,
  type MmfAttempt,
  type MmfConnection,
  type MmfDelivery,
  type MmfStore,
} from '../../src/mmf/store.js';
import { decideMmf, relayMmfUpload } from '../../src/mmf/upload.js';

function makeMemoryMmfStore(initial?: { uid?: string; conn?: MmfConnection }): MmfStore {
  const conns = new Map<string, MmfConnection>();
  if (initial?.uid && initial?.conn) conns.set(initial.uid, initial.conn);
  const attempts = new Map<string, MmfAttempt>();
  const deliveries = new Map<string, Map<string, MmfDelivery>>();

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
      const next: MmfConnection = {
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
      const map = deliveries.get(guard.uid) ?? new Map<string, MmfDelivery>();
      deliveries.set(guard.uid, map);
      const existing = map.get(record.workoutId);
      if (existing) {
        const stale = existing.state === 'claimed' && record.claimedAt - existing.claimedAt > staleMs;
        if (!stale && !replace.has(existing.state)) return { claimed: false, existing };
      }
      map.set(record.workoutId, record);
      return existing ? { claimed: true, replaced: existing } : { claimed: true };
    },
    async updateDelivery(guard, workoutId, patch) {
      const map = deliveries.get(guard.uid);
      const cur = map?.get(workoutId);
      if (!cur || cur.connVersion !== guard.connVersion) return false;
      map!.set(workoutId, { ...cur, ...patch });
      return true;
    },
    async releaseDelivery(guard, workoutId) {
      const map = deliveries.get(guard.uid);
      const cur = map?.get(workoutId);
      if (!cur || cur.connVersion !== guard.connVersion || cur.state !== 'claimed') return false;
      map!.delete(workoutId);
      return true;
    },
    async restoreDelivery(guard, expectedClaimedAt, prior) {
      const map = deliveries.get(guard.uid);
      const cur = map?.get(prior.workoutId);
      if (!cur || cur.connVersion !== guard.connVersion || cur.state !== 'claimed' || cur.claimedAt !== expectedClaimedAt) return false;
      map!.set(prior.workoutId, prior);
      return true;
    },
    async recentDeliveries(uid, limit) {
      const list = [...(deliveries.get(uid)?.values() ?? [])];
      return list.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
    },
    async deleteDeliveries(uid) {
      deliveries.delete(uid);
    },
  };
}

const fakeCrypter: Crypter = {
  encrypt: async (uid, plain) => `enc:${uid}:${plain}`,
  decrypt: async (uid, cipher) => {
    const prefix = `enc:${uid}:`;
    if (!cipher.startsWith(prefix)) throw new Error('CryptoError');
    return cipher.slice(prefix.length);
  },
};

const START_MS = Date.UTC(2026, 5, 10, 8, 0, 0);
const END_MS = START_MS + 1_800_000;
const WORKOUT_ID = '11111111-2222-3333-4444-555555555555';

function makeFitBuffer(): Buffer {
  const input: FitInput = {
    sport: 1,
    subSport: 0,
    startMs: START_MS,
    endMs: END_MS,
    tzOffsetS: 0,
    pauses: [],
    route: [
      { t: START_MS + 10_000, lat: 43.6532, lon: -79.3832, alt: 80 },
      { t: START_MS + 900_000, lat: 43.6612, lon: -79.3732, alt: 92 },
      { t: END_MS - 1_000, lat: 43.6701, lon: -79.3651, alt: 85 },
    ],
    hr: [
      { t: START_MS + 10_000, v: 140 },
      { t: START_MS + 900_000, v: 160 },
      { t: END_MS - 1_000, v: 165 },
    ],
    power: [
      { t: START_MS + 10_000, v: 260 },
      { t: START_MS + 900_000, v: 280 },
      { t: END_MS - 1_000, v: 270 },
    ],
    cadence: [
      { t: START_MS + 10_000, v: 170 },
      { t: START_MS + 900_000, v: 174 },
      { t: END_MS - 1_000, v: 172 },
    ],
    distance: [
      { s: START_MS, e: START_MS + 10_000, m: 40 },
      { s: START_MS + 10_000, e: START_MS + 900_000, m: 2460 },
      { s: START_MS + 900_000, e: END_MS - 1_000, m: 2500 },
    ],
    totals: { distanceM: 5000, kcal: 350, ascentM: 12, avgHr: 155, maxHr: 175 },
  };
  return Buffer.from(encodeFit(input));
}

function makeFacts(overrides?: Partial<WorkoutFacts>): WorkoutFacts {
  return {
    id: WORKOUT_ID,
    s: START_MS,
    e: END_MS,
    actName: 'Running',
    bid: 'com.apple.health.workout',
    metadata: {},
    distM: 5000,
    tz: 'America/Toronto',
    ...overrides,
  };
}

describe('MapMyFitness FIT converter and API client', () => {
  it('converts encodeFit output accurately via @garmin/fitsdk into v7.1 JSON without read-only fields', () => {
    const payload = convertFitToMapMyFitness(makeFitBuffer(), WORKOUT_ID, makeFacts(), false)!;
    expect(payload).not.toBeNull();
    expect(payload.name).toBe('Running');
    expect(payload.start_datetime).toBe('2026-06-10T08:00:00Z');
    expect(payload.start_locale_timezone).toBe('America/Toronto');
    expect(payload.privacy).toBe('/v7.1/privacy_option/0/');
    expect(payload.reference_key).toBe(`krok-${WORKOUT_ID}`);
    expect(payload.activity_type).toBe('/v7.1/activity_type/16/');
    expect(payload.aggregates.metabolic_energy_total).toBe(350 * 4184);
    expect(payload.aggregates.elapsed_time_total).toBe(1800);
    expect(payload.aggregates.distance_total).toBeCloseTo(5000, 1);
    expect(payload.aggregates.heartrate_max).toBe(175);
    expect(payload.time_series?.position).toHaveLength(3);
    expect(payload.time_series!.position![0]![1].lat).toBeCloseTo(43.6532, 4);
    expect(payload.time_series!.position![0]![1].lng).toBeCloseTo(-79.3832, 4);
    expect(payload.time_series?.distance?.map((p) => p[1])).toEqual([40, 2500, 5000]);
    expect(payload.time_series?.heartrate).toHaveLength(3);
    expect(payload.time_series?.cadence).toHaveLength(3);
    expect(payload.time_series?.power).toHaveLength(3);
    expect(payload.aggregates).not.toHaveProperty('estimated_steps_total');
    expect(payload).not.toHaveProperty('source');
    expect(payload).not.toHaveProperty('source_manufacturer');
    expect(mapMmfActivityTypeHref('Cycling', true)).toBe('/v7.1/activity_type/36/');
    expect(mapMmfActivityTypeHref('Traditional Strength Training', false)).toBe('/v7.1/activity_type/41/');
  });

  it('sends Api-Key and trailing / on every API call, enforces pagination origin, and deletes connection on revoke', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      const headers = new Headers(init?.headers);
      if (target.startsWith(MMF_TOKEN_URL)) {
        expect(target).toBe(MMF_TOKEN_URL);
        expect(headers.get('Api-Key')).toBe('cid');
        const params = new URLSearchParams(String(init?.body ?? ''));
        if (params.get('grant_type') === 'authorization_code') {
          return new Response(JSON.stringify({ access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 3600, user_id: 9988 }), { status: 200 });
        }
        return new Response(JSON.stringify({ access_token: 'acc-2', refresh_token: 'ref-2', expires_in: 3600 }), { status: 200 });
      }
      if (target.startsWith(MMF_REVOKE_URL)) {
        expect(target).toContain('user_id=9988&client_id=cid');
        expect(new URL(target).pathname).toBe('/v7.1/oauth2/connection/');
        expect(headers.get('Api-Key')).toBe('cid');
        expect(headers.get('Authorization')).toBe('Bearer acc-2');
        return new Response(null, { status: 204 });
      }
      if (target.startsWith(MMF_WORKOUT_URL) && init?.method === 'GET') {
        expect(headers.get('Api-Key')).toBe('cid');
        if (target.includes('page=2')) {
          return new Response(JSON.stringify({
            _embedded: { workouts: [{ start_datetime: '2026-06-10T08:00:00Z', reference_key: `krok-${WORKOUT_ID}`, aggregates: { elapsed_time_total: 1800 }, _links: { self: [{ id: 'w-2' }] } }] },
            _links: {},
          }), { status: 200 });
        }
        if (target.includes('user=badhost')) {
          return new Response(JSON.stringify({
            _embedded: { workouts: [] },
            _links: { next: [{ href: 'https://evil.example/v7.1/workout/?page=2' }] },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({
          _embedded: { workouts: [] },
          _links: { next: [{ href: '/v7.1/workout/?user=9988&page=2' }] },
        }), { status: 200 });
      }
      if (target === MMF_WORKOUT_URL && init?.method === 'POST') {
        expect(headers.get('Api-Key')).toBe('cid');
        return new Response(JSON.stringify({ _links: { self: [{ id: 'mmf-99' }] } }), { status: 201 });
      }
      return new Response('{}', { status: 404 });
    });

    const client = createMmfClient(fetchMock, () => START_MS);
    const authUrl = new URL(client.authorizeUrl({ clientId: 'cid', redirectUri: 'https://krok-1d60a.web.app/connect/mapmyfitness/callback', state: 'st' }));
    expect(authUrl.origin + authUrl.pathname).toBe(MMF_AUTHORIZE_URL);

    const exchanged = await client.exchangeCode({ clientId: 'cid', clientSecret: 'csec', redirectUri: 'https://krok-1d60a.web.app/connect/mapmyfitness/callback', code: 'c1', now: START_MS });
    expect(exchanged).toEqual({ accessToken: 'acc-1', refreshToken: 'ref-1', expiresAtMs: START_MS + 3_600_000, userId: '9988' });

    const refreshed = await client.refreshToken({ clientId: 'cid', clientSecret: 'csec', refreshToken: 'ref-1', priorUserId: '9988', now: START_MS });
    expect(refreshed.userId).toBe('9988');
    expect(refreshed.accessToken).toBe('acc-2');

    await client.revokeConnection({ clientId: 'cid', accessToken: 'acc-2', userId: '9988' });

    const listed = await client.listWorkouts('acc-2', 'cid', { userId: '9988', startedAfterIso: '2026-06-10T07:55:00Z', startedBeforeIso: '2026-06-10T08:05:00Z' });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.referenceKey).toBe(`krok-${WORKOUT_ID}`);

    await expect(client.listWorkouts('acc-2', 'cid', { userId: 'badhost', startedAfterIso: 'a', startedBeforeIso: 'b' }))
      .rejects.toMatchObject({ code: 'changed', detail: 'unexpected_pagination_origin' });

    const payload = convertFitToMapMyFitness(makeFitBuffer(), WORKOUT_ID, makeFacts(), false)!;
    await expect(client.createWorkout('acc-2', 'cid', payload)).resolves.toEqual({ kind: 'processed', remoteId: 'mmf-99' });
  });
});

describe('MapMyFitness OAuth connect, status & revoke', () => {
  function setupConnect() {
    const now = START_MS;
    const store = makeMemoryMmfStore();
    const enqueuedRevokes: { uid: string; tokens: string }[] = [];
    const client: MmfClient = {
      authorizeUrl: ({ clientId, redirectUri, state }) => `${MMF_AUTHORIZE_URL}?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`,
      exchangeCode: vi.fn(async () => ({ accessToken: 'acc', refreshToken: 'ref', expiresAtMs: now + 3_600_000, userId: '77' })),
      refreshToken: vi.fn(async () => ({ accessToken: 'acc-2', refreshToken: 'ref-2', expiresAtMs: now + 3_600_000, userId: '77' })),
      revokeConnection: vi.fn(async () => undefined),
      listWorkouts: vi.fn(async () => []),
      createWorkout: vi.fn(async () => ({ kind: 'processed' as const, remoteId: '1' })),
    };
    const deps: MmfConnectDeps = {
      store,
      client,
      crypter: fakeCrypter,
      clientId: 'cid',
      clientSecret: async () => 'csec',
      redirectUri: 'https://krok-1d60a.web.app/connect/mapmyfitness/callback',
      enqueueRevoke: async (uid, encryptedTokens) => { enqueuedRevokes.push({ uid, tokens: encryptedTokens }); },
      now: () => now,
    };
    return { deps, store, client, enqueuedRevokes };
  }

  it('excludes synthetic/reviewer UIDs, matches iOS status JSON, and refreshes before revoke on expired token', async () => {
    expect(mmfOfferedTo('synthetic-monitor', true, '')).toBe(false);
    expect(mmfOfferedTo('krok-reviewer-directory', true, '')).toBe(false);
    expect(mmfOfferedTo('real-user-1', true, '')).toBe(true);

    const { deps, store, client, enqueuedRevokes } = setupConnect();
    await expect(mmfStatus(store, 'u1', false)).resolves.toMatchObject({ offered: false, connected: false, connVersion: 0, recent: [] });

    await expect(startMmfConnect(deps, 'u1', false)).rejects.toMatchObject({ code: 'failed-precondition' });
    const started = await startMmfConnect(deps, 'u1', true);
    const state = new URL(started.url).searchParams.get('state')!;
    const [r1, r2] = await Promise.all([
      handleMmfCallback(deps, { state, code: 'good' }),
      handleMmfCallback(deps, { state, code: 'good' }),
    ]);
    expect([r1.outcome, r2.outcome].sort()).toEqual(['error', 'ok']);
    expect(client.exchangeCode).toHaveBeenCalledTimes(1);
    await expect(getMmfConnectResult(store, 'u1', started.attempt)).resolves.toEqual({ outcome: 'ok' });

    await setMmfSendSettings(store, 'u1', { mode: 'types', types: ['Running'] }, START_MS);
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

    const status = await mmfStatus(store, 'u1', true);
    expect(status.connVersion).toBe(1);
    expect(status.recent).toEqual([{ workoutId: WORKOUT_ID, state: 'processed', reason: null, updatedAt: START_MS + 2000 }]);

    await disconnectMmf(deps, 'u1');
    expect(await store.get('u1')).toBeNull();
    expect(enqueuedRevokes).toHaveLength(1);

    const expiredRevoke = `enc:u1:${JSON.stringify({ accessToken: 'old', refreshToken: 'ref', expiresAtMs: START_MS - 10_000, userId: '77' })}`;
    await runMmfRevoke({ ...deps, sleep: async () => undefined }, 'u1', expiredRevoke);
    expect(client.refreshToken).toHaveBeenCalledTimes(1);
    expect(client.revokeConnection).toHaveBeenCalledWith({ clientId: 'cid', accessToken: 'acc-2', userId: '77' });
  });
});

describe('MapMyFitness upload relay and fail-closed dedupe', () => {
  function setupUpload(opts?: { conn?: Partial<MmfConnection>; client?: Partial<MmfClient>; facts?: WorkoutFacts | null; neighbours?: WorkoutFacts[] }) {
    let now = END_MS + 60_000;
    const encrypted = `enc:u1:${JSON.stringify({ accessToken: 'acc-live', refreshToken: 'ref-live', expiresAtMs: now + 3_600_000, userId: '77' })}`;
    const store = makeMemoryMmfStore({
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
    const client: MmfClient = {
      authorizeUrl: () => MMF_AUTHORIZE_URL,
      exchangeCode: vi.fn(async () => ({ accessToken: 'acc', refreshToken: 'ref', expiresAtMs: now + 3_600_000, userId: '77' })),
      refreshToken: vi.fn(async () => ({ accessToken: 'acc-new', refreshToken: 'ref-new', expiresAtMs: now + 3_600_000, userId: '77' })),
      revokeConnection: vi.fn(async () => undefined),
      listWorkouts: vi.fn(async () => []),
      createWorkout: vi.fn(async () => ({ kind: 'processed' as const, remoteId: '888' })),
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

  it('skips MapMyFitness/UnderArmour origins and overlapping copies and respects manual/auto rules', () => {
    const conn = { connectedAt: END_MS - 10_000 };
    expect(decideMmf(makeFacts({ bid: 'com.mapmyfitness.MapMyRun' }), conn, DEFAULT_SEND, { manual: true, now: END_MS + 1000 })).toEqual({ send: false, why: 'mmf_origin' });
    expect(decideMmf(makeFacts(), conn, DEFAULT_SEND, {
      manual: false,
      now: END_MS + 1000,
      neighbours: [makeFacts({ id: 'MMF-COPY', bid: 'com.ua.record' })],
    })).toEqual({ send: false, why: 'overlaps_mmf_copy' });
    expect(decideMmf(makeFacts({ e: END_MS - 20_000 }), conn, DEFAULT_SEND, { manual: false, now: END_MS + 1000 })).toEqual({ send: false, why: 'before_connect' });
    expect(decideMmf(makeFacts({ e: END_MS - 20_000 }), conn, DEFAULT_SEND, { manual: true, now: END_MS + 1000 })).toEqual({ send: true, indoor: false });
  });

  it('fails closed on dedupe errors, catches reference_key and overlap duplicates, refreshes 401 once, and handles gone/reconnect', async () => {
    const fitGzip = gzipSync(makeFitBuffer()).toString('base64');

    const dedupeDown = setupUpload({ client: { listWorkouts: vi.fn(async () => { throw new MmfError('unavailable', 'http_500', 500); }) } });
    expect(await relayMmfUpload(dedupeDown.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toMatchObject({ result: 'retry', why: 'mmf_unavailable' });
    expect(dedupeDown.client.createWorkout).not.toHaveBeenCalled();
    expect(await dedupeDown.store.getDelivery('u1', WORKOUT_ID)).toBeNull();

    const refDup = setupUpload({ client: { listWorkouts: vi.fn(async () => [{ id: 'r1', referenceKey: `krok-${WORKOUT_ID}`, startMs: START_MS, durationSec: 1800 }]) } });
    expect(await relayMmfUpload(refDup.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'duplicate' });
    expect(refDup.client.createWorkout).not.toHaveBeenCalled();

    const timeDup = setupUpload({ client: { listWorkouts: vi.fn(async () => [{ id: 'r2', referenceKey: null, startMs: START_MS + 45_000, durationSec: 1800 }]) } });
    expect(await relayMmfUpload(timeDup.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'already_there' });
    expect(timeDup.client.createWorkout).not.toHaveBeenCalled();

    let postCalls = 0;
    const retry401 = setupUpload({
      client: {
        createWorkout: vi.fn(async (tok) => {
          postCalls++;
          if (postCalls === 1 && tok === 'acc-live') throw new MmfError('unauthorized', 'http_401', 401);
          return { kind: 'processed' as const, remoteId: '42' };
        }),
      },
    });
    expect(await relayMmfUpload(retry401.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'processed' });
    expect(postCalls).toBe(2);

    const unk = setupUpload({ client: { createWorkout: vi.fn(async () => { throw new MmfError('unavailable', 'http_500', 500); }) } });
    expect(await relayMmfUpload(unk.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'delivery_unknown' });
    expect(await relayMmfUpload(unk.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'already', state: 'delivery_unknown' });

    const expiredTokens = `enc:u1:${JSON.stringify({ accessToken: 'acc-old', refreshToken: 'ref-old', expiresAtMs: START_MS, userId: '77' })}`;
    const goneCtx = setupUpload({ conn: { tokens: expiredTokens } });
    vi.spyOn(goneCtx.store, 'claimRefresh').mockResolvedValueOnce({ state: 'gone' });
    expect(await relayMmfUpload(goneCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'disconnected' });
    expect(await goneCtx.store.get('u1')).toMatchObject({ status: 'ok' });

    const reconnectCtx = setupUpload({ conn: { tokens: expiredTokens } });
    vi.spyOn(reconnectCtx.store, 'claimRefresh').mockResolvedValueOnce({ state: 'reconnect' });
    expect(await relayMmfUpload(reconnectCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'reconnect' });
  });

  it('covers FIT pauses/fallbacks, fail-closed list shapes, widened dedupe window, delivery_unknown preservation, and lease contention', async () => {
    // 1. Pauses -> timer_stop, elevation, empty recordMesgs fallback, indoor activity types, corrupt FIT
    const pausedFit = Buffer.from(encodeFit({
      sport: 2,
      subSport: 6,
      startMs: START_MS,
      endMs: END_MS,
      tzOffsetS: 0,
      pauses: [{ startMs: START_MS + 300_000, endMs: START_MS + 360_000 }],
      route: [{ t: START_MS + 10_000, lat: 43.65, lon: -79.38, alt: 120 }],
      hr: [],
      power: [],
      cadence: [],
      distance: [],
      totals: { distanceM: null, kcal: null, ascentM: null, avgHr: null, maxHr: null },
    }));
    const indoorRide = convertFitToMapMyFitness(pausedFit, WORKOUT_ID, makeFacts({ actName: 'Cycling', distM: 12_345 }), true)!;
    expect(indoorRide.activity_type).toBe('/v7.1/activity_type/36/');
    expect(indoorRide.time_series?.timer_stop).toEqual([[300, 60]]);
    expect(indoorRide.time_series?.position?.[0]?.[1].elevation).toBe(120);
    expect(indoorRide.aggregates.distance_total).toBe(12_345);
    expect(mapMmfActivityTypeHref('Running', true)).toBe('/v7.1/activity_type/25/');
    expect(convertFitToMapMyFitness(Buffer.from('corrupt-fit'), WORKOUT_ID, makeFacts(), false)).toBeNull();

    // 2. decideMmf edge cases & bundle-prefix safety
    const conn = { connectedAt: START_MS - 60_000 };
    expect(decideMmf(makeFacts({ metadata: { HKWasUserEntered: true } }), conn, DEFAULT_SEND, { manual: true, now: END_MS })).toEqual({ send: false, why: 'manual_entry' });
    expect(decideMmf(makeFacts({ bid: 'com.strava.stravaride' }), conn, DEFAULT_SEND, { manual: true, now: END_MS })).toEqual({ send: false, why: 'strava_origin' });
    expect(decideMmf(makeFacts({ bid: '' }), conn, DEFAULT_SEND, { manual: true, now: END_MS })).toEqual({ send: false, why: 'unknown_source' });
    expect(decideMmf(makeFacts({ actName: 'Swimming' }), conn, { mode: 'types', types: ['Running'] }, { manual: false, now: END_MS })).toEqual({ send: false, why: 'type_not_selected' });
    expect(decideMmf(makeFacts({ e: START_MS - 10_000 }), conn, DEFAULT_SEND, { manual: true, now: START_MS + 400 * 86_400_000 })).toEqual({ send: false, why: 'too_old' });
    expect(decideMmf(makeFacts({ bid: 'com.mapmyhike.workout' }), conn, DEFAULT_SEND, { manual: true, now: END_MS })).toEqual({ send: false, why: 'mmf_origin' });
    expect(decideMmf(makeFacts({ bid: 'com.outside.app' }), conn, DEFAULT_SEND, { manual: true, now: END_MS })).toEqual({ send: false, why: 'mmf_origin' });
    expect(decideMmf(makeFacts({ bid: 'com.other.outsideclone', metadata: { HKIndoorWorkout: true } }), conn, DEFAULT_SEND, { manual: true, now: END_MS })).toEqual({ send: true, indoor: true });

    // 3. Client fail-closed list shapes, >5 pagination cap, reference_key w/ bad start_datetime, invalid_client refresh
    const edgeClient = createMmfClient(vi.fn(async (url) => {
      const u = String(url);
      if (u.startsWith(MMF_TOKEN_URL)) {
        return new Response(JSON.stringify({ error: 'invalid_client' }), { status: 400 });
      }
      if (u.includes('user=badshape')) {
        return new Response(JSON.stringify({ _embedded: {} }), { status: 200 });
      }
      if (u.includes('user=manypages')) {
        return new Response(JSON.stringify({ _embedded: { workouts: [] }, _links: { next: [{ href: `${MMF_WORKOUT_URL}?user=manypages&page=${u.includes('page=') ? Number(u.split('page=')[1]) + 1 : 2}` }] } }), { status: 200 });
      }
      return new Response(JSON.stringify({
        _embedded: { workouts: [{ start_datetime: 'not-a-date', reference_key: `krok-${WORKOUT_ID}`, aggregates: {}, _links: { self: [{ id: 'w-ref' }] } }] },
        _links: {},
      }), { status: 200 });
    }));
    await expect(edgeClient.refreshToken({ clientId: 'cid', clientSecret: 'bad', refreshToken: 'r1', priorUserId: '77', now: START_MS })).rejects.toMatchObject({ code: 'changed', detail: 'invalid_client' });
    await expect(edgeClient.listWorkouts('a', 'cid', { userId: 'badshape', startedAfterIso: 'x', startedBeforeIso: 'y' })).rejects.toMatchObject({ code: 'changed', detail: 'unexpected_list_shape' });
    await expect(edgeClient.listWorkouts('a', 'cid', { userId: 'manypages', startedAfterIso: 'x', startedBeforeIso: 'y' })).rejects.toMatchObject({ code: 'changed', detail: 'pagination_limit_exceeded' });
    const badDateRef = await edgeClient.listWorkouts('a', 'cid', { userId: 'refonly', startedAfterIso: 'x', startedBeforeIso: 'y' });
    expect(badDateRef[0]).toMatchObject({ id: 'w-ref', referenceKey: `krok-${WORKOUT_ID}` });

    // 4. Corrupt FIT skipped + widened overlap query (>=12h lookback & workout end) + delivery_unknown preserved across failed retry
    const fitGzip = gzipSync(makeFitBuffer()).toString('base64');
    const nonFitGzip = gzipSync(Buffer.from('not-a-fit-header')).toString('base64');
    const badCrcFit = makeFitBuffer();
    badCrcFit[badCrcFit.length - 1] ^= 0xff;
    const corruptFitGzip = gzipSync(badCrcFit).toString('base64');
    const corruptCtx = setupUpload();
    await expect(relayMmfUpload(corruptCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip: nonFitGzip })).rejects.toThrow(/not a FIT file/);
    expect(await relayMmfUpload(corruptCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip: corruptFitGzip })).toEqual({ result: 'skipped', why: 'file_rejected' });

    const seenRanges: { startedAfterIso: string; startedBeforeIso: string }[] = [];
    const overlapCtx = setupUpload({
      client: {
        listWorkouts: vi.fn(async (_tok, _cid, p) => {
          seenRanges.push(p);
          return [{ id: 'earlier', referenceKey: null, startMs: START_MS - 15 * 60_000, durationSec: 3600 }];
        }),
      },
    });
    expect(await relayMmfUpload(overlapCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'already_there' });
    expect(Date.parse(seenRanges[0]!.startedAfterIso)).toBeLessThanOrEqual(START_MS - 12 * 3_600_000);
    expect(Date.parse(seenRanges[0]!.startedBeforeIso)).toBeGreaterThanOrEqual(END_MS);

    // Retry of delivery_unknown failing during listWorkouts must preserve delivery_unknown!
    let listShouldFail = false;
    let createShouldFail = true;
    const preserveCtx = setupUpload({
      client: {
        listWorkouts: vi.fn(async () => {
          if (listShouldFail) throw new MmfError('unavailable', 'http_500', 500);
          return [];
        }),
        createWorkout: vi.fn(async () => {
          if (createShouldFail) throw new MmfError('unavailable', 'http_503', 503);
          return { kind: 'processed' as const };
        }),
      },
    });
    expect(await relayMmfUpload(preserveCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'delivery_unknown' });
    listShouldFail = true;
    expect(await relayMmfUpload(preserveCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip, again: true })).toMatchObject({ result: 'retry', why: 'mmf_unavailable' });
    // Subsequent automatic pass (again: false) must see already: delivery_unknown and NEVER re-upload!
    listShouldFail = false;
    createShouldFail = false;
    expect(await relayMmfUpload(preserveCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'already', state: 'delivery_unknown' });
    expect(preserveCtx.client.createWorkout).toHaveBeenCalledTimes(1);

    // 5. List 401 refreshes once; 429 retry-after; 403 reconnect; 422 rejected -> failed; concurrent disconnect returns disconnected; lease contention
    let list401 = true;
    const refreshListCtx = setupUpload({
      client: {
        listWorkouts: vi.fn(async () => {
          if (list401) { list401 = false; throw new MmfError('unauthorized', 'http_401', 401); }
          return [];
        }),
      },
    });
    expect(await relayMmfUpload(refreshListCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'processed' });

    const rlCtx = setupUpload({ client: { createWorkout: vi.fn(async () => { throw new MmfError('rate_limited', '429', 429, 120_000); }) } });
    expect(await relayMmfUpload(rlCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'retry', why: 'rate_limited', afterMs: 120_000 });

    const rejCtx = setupUpload({ client: { createWorkout: vi.fn(async () => { throw new MmfError('rejected', 'http_422', 422); }) } });
    expect(await relayMmfUpload(rejCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'sent', state: 'failed' });

    const disconnRaceCtx = setupUpload({
      client: { listWorkouts: vi.fn(async () => { throw new MmfError('forbidden', 'http_403', 403); }) },
    });
    vi.spyOn(disconnRaceCtx.store, 'update').mockResolvedValueOnce(false);
    vi.spyOn(disconnRaceCtx.store, 'current')
      .mockResolvedValueOnce({ guard: { uid: 'u1', connVersion: 1 }, conn: (await disconnRaceCtx.store.get('u1'))! })
      .mockResolvedValueOnce(null);
    expect(await relayMmfUpload(disconnRaceCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'disconnected' });

    // Lease busy retry until RefreshBusyError
    const expiredTokens = `enc:u1:${JSON.stringify({ accessToken: 'acc-old', refreshToken: 'ref-old', expiresAtMs: START_MS, userId: '77' })}`;
    const busyCtx = setupUpload({ conn: { tokens: expiredTokens } });
    vi.spyOn(busyCtx.store, 'claimRefresh').mockResolvedValue({ state: 'busy' });
    expect(await relayMmfUpload(busyCtx.deps, 'u1', { workoutId: WORKOUT_ID, connVersion: 1, startHint: START_MS, fitGzip })).toEqual({ result: 'retry', why: 'busy', afterMs: 60_000 });

    // Connect callback access_denied, bad state, and runMmfRevoke 5xx throw
    const connectStore = makeMemoryMmfStore();
    const connectDeps: MmfConnectDeps = {
      store: connectStore,
      client: edgeClient,
      crypter: fakeCrypter,
      clientId: 'cid',
      clientSecret: async () => 'csec',
      redirectUri: 'https://krok-1d60a.web.app/connect/mapmyfitness/callback',
      enqueueRevoke: async () => undefined,
      now: () => START_MS,
    };
    const started = await startMmfConnect(connectDeps, 'u1', true);
    const fullState = new URL(started.url).searchParams.get('state')!;
    expect(await handleMmfCallback(connectDeps, { state: started.attempt, code: 'x' })).toEqual({ status: 400, outcome: 'error' });
    expect(await handleMmfCallback(connectDeps, { state: fullState, error: 'access_denied' })).toEqual({ status: 200, outcome: 'cancelled' });
    expect(await handleMmfCallback(connectDeps, { state: 'missing.nonce', code: 'x' })).toEqual({ status: 400, outcome: 'error' });

    const failRevokeClient: MmfClient = {
      ...busyCtx.client,
      revokeConnection: vi.fn(async () => { throw new MmfError('unavailable', 'http_503', 503); }),
    };
    await expect(runMmfRevoke({
      client: failRevokeClient,
      crypter: fakeCrypter,
      clientId: 'cid',
      clientSecret: async () => 'csec',
      now: () => START_MS,
      sleep: async () => undefined,
    }, 'u1', `enc:u1:${JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresAtMs: END_MS + 3_600_000, userId: '77' })}`))
      .rejects.toMatchObject({ code: 'unavailable' });
  });
});
