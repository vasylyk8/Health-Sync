import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { encodeFit, type FitInput } from '../../src/strava/fit.js';
import type { WorkoutFacts } from '../../src/strava/upload.js';
import { createRwgpsClient, RwgpsError, type RwgpsClient, type RwgpsTaskStatus, type RwgpsTokenSet } from '../../src/rwgps/client.js';
import { disconnectRwgps, getRwgpsConnectResult, handleRwgpsCallback, runRwgpsRevoke, rwgpsStatus, setRwgpsSendSettings, startRwgpsConnect, type RwgpsConnectDeps } from '../../src/rwgps/connect.js';
import { DEFAULT_SEND, type DeliveryState, type RwgpsAttempt, type RwgpsConnection, type RwgpsDelivery, type RwgpsStore, type SendSettings } from '../../src/rwgps/store.js';
import { decideRwgps, relayRwgpsUpload } from '../../src/rwgps/upload.js';

class MemoryRwgpsStore implements RwgpsStore {
  conns = new Map<string, RwgpsConnection>();
  attempts = new Map<string, RwgpsAttempt>();
  deliveries = new Map<string, Map<string, RwgpsDelivery>>();

  async get(uid: string) { return this.conns.get(uid) ?? null; }
  async current(uid: string) {
    const conn = this.conns.get(uid);
    return conn ? { guard: { uid, connVersion: conn.connVersion }, conn } : null;
  }
  async saveConnected(uid: string, encryptedTokens: string, now: number) {
    const prev = this.conns.get(uid);
    const conn: RwgpsConnection = {
      status: 'ok', errorCode: null, tokens: encryptedTokens,
      connVersion: (prev?.connVersion ?? 0) + 1,
      connectedAt: prev?.status === 'ok' || prev?.status === 'reconnect' ? prev.connectedAt : now,
      updatedAt: now, send: prev?.send ?? DEFAULT_SEND,
    };
    this.conns.set(uid, conn);
    return conn;
  }
  async update(guard: { uid: string; connVersion: number }, patch: Partial<RwgpsConnection>) {
    const cur = this.conns.get(guard.uid);
    if (!cur || cur.connVersion !== guard.connVersion) return false;
    this.conns.set(guard.uid, { ...cur, ...patch });
    return true;
  }
  async updateSend(uid: string, send: SendSettings, now: number) {
    const cur = this.conns.get(uid);
    if (!cur || cur.status === 'disconnecting') return false;
    this.conns.set(uid, { ...cur, send, updatedAt: now });
    return true;
  }
  async startDisconnect(uid: string, now: number) {
    const cur = this.conns.get(uid);
    if (!cur) return null;
    const nextVersion = cur.connVersion + 1;
    const tokens = cur.tokens;
    this.conns.set(uid, { ...cur, status: 'disconnecting', tokens: null, errorCode: null, connVersion: nextVersion, updatedAt: now });
    return { connVersion: nextVersion, tokens };
  }
  async finishDisconnect(uid: string, connVersion: number) {
    const cur = this.conns.get(uid);
    if (cur && cur.connVersion === connVersion) this.conns.delete(uid);
  }
  async createAttempt(id: string, attempt: RwgpsAttempt) { this.attempts.set(id, attempt); }
  async getAttempt(id: string) { return this.attempts.get(id) ?? null; }
  async finishAttempt(id: string, outcome: RwgpsAttempt['outcome']) {
    const cur = this.attempts.get(id);
    if (cur) this.attempts.set(id, { ...cur, outcome });
  }
  private dmap(uid: string) {
    let m = this.deliveries.get(uid);
    if (!m) { m = new Map(); this.deliveries.set(uid, m); }
    return m;
  }
  async getDelivery(uid: string, workoutId: string) { return this.dmap(uid).get(workoutId) ?? null; }
  async claimDelivery(guard: { uid: string; connVersion: number }, record: RwgpsDelivery, replace: ReadonlySet<DeliveryState>, staleMs: number) {
    const cur = this.conns.get(guard.uid);
    if (!cur || cur.connVersion !== guard.connVersion || cur.status === 'disconnecting') return null;
    const existing = this.dmap(guard.uid).get(record.workoutId);
    if (existing) {
      const stale = existing.state === 'claimed' && record.claimedAt - existing.claimedAt > staleMs;
      if (!stale && !replace.has(existing.state)) return { claimed: false as const, existing };
    }
    this.dmap(guard.uid).set(record.workoutId, record);
    return { claimed: true as const };
  }
  async updateDelivery(guard: { uid: string; connVersion: number }, workoutId: string, patch: Partial<RwgpsDelivery>) {
    const cur = this.conns.get(guard.uid);
    if (!cur || cur.connVersion !== guard.connVersion) return false;
    const prev = this.dmap(guard.uid).get(workoutId);
    if (!prev) return false;
    this.dmap(guard.uid).set(workoutId, { ...prev, ...patch });
    return true;
  }
  async releaseDelivery(guard: { uid: string; connVersion: number }, workoutId: string) {
    const cur = this.conns.get(guard.uid);
    if (!cur || cur.connVersion !== guard.connVersion) return false;
    this.dmap(guard.uid).delete(workoutId);
    return true;
  }
  async recentDeliveries(uid: string, limit: number) {
    return [...this.dmap(uid).values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
  }
  async deleteDeliveries(uid: string) { this.deliveries.delete(uid); }
}

const fakeCrypter = {
  encrypt: async (uid: string, plaintext: string) => `enc:${uid}:${plaintext}`,
  decrypt: async (uid: string, ciphertext: string) => {
    const prefix = `enc:${uid}:`;
    if (!ciphertext.startsWith(prefix)) throw new Error('wrong key');
    return ciphertext.slice(prefix.length);
  },
};

function makeFitPayload(startMs: number, endMs: number): string {
  const input: FitInput = {
    sport: 2, subSport: 0, startMs, endMs, tzOffsetS: 0,
    pauses: [], route: [], hr: [{ t: startMs + 1000, v: 145 }],
    power: [{ t: startMs + 1000, v: 220 }], cadence: [{ t: startMs + 1000, v: 88 }],
    distance: [], totals: { distanceM: 25_000, kcal: 600, ascentM: 200, avgHr: 145, maxHr: 170 },
  };
  return gzipSync(encodeFit(input)).toString('base64');
}

describe('Ride with GPS OAuth and FIT upload', () => {
  const now = 1_765_800_000_000;
  const workoutStart = now + 60_000;
  const workoutEnd = workoutStart + 3_600_000;
  const workoutId = '11111111-2222-4333-8444-555555555555';
  const target: WorkoutFacts = {
    id: workoutId, actName: 'Cycling', s: workoutStart, e: workoutEnd,
    bid: 'com.apple.health.workout', metadata: {}, distM: 25_000, tz: 'UTC',
  };

  function makeClient(overrides: Partial<RwgpsClient> = {}): RwgpsClient {
    return {
      authorizeUrl: ({ state }) => `https://ridewithgps.com/oauth/authorize?state=${state}`,
      exchangeCode: vi.fn(async () => ({ accessToken: 'rw-acc-1', scope: 'user' })),
      revokeToken: vi.fn(async () => {}),
      uploadTrip: vi.fn(async (): Promise<RwgpsTaskStatus> => ({ id: 501, status: 'pending', tripId: null, duplicate: false, errorCode: null })),
      taskStatus: vi.fn(async (): Promise<RwgpsTaskStatus> => ({ id: 501, status: 'completed', tripId: 9001, duplicate: false, errorCode: null })),
      ...overrides,
    };
  }

  it('completes OAuth connect, status, settings, disconnect, and token revoke', async () => {
    const store = new MemoryRwgpsStore();
    const client = makeClient();
    const revoked: Array<{ uid: string; tokens: string }> = [];
    const deps: RwgpsConnectDeps = {
      store, client, crypter: fakeCrypter, clientId: 'cid', clientSecret: async () => 'sec',
      redirectUri: 'https://krok-1d60a.web.app/connect/rwgps/callback',
      enqueueRevoke: async (uid, tokens) => { revoked.push({ uid, tokens }); },
      now: () => now,
    };

    const started = await startRwgpsConnect(deps, 'u1', true);
    const state = new URL(started.url).searchParams.get('state')!;
    const cb = await handleRwgpsCallback(deps, { state, code: 'grant-1' });
    expect(cb).toEqual({ status: 200, outcome: 'ok' });
    expect(await getRwgpsConnectResult(store, 'u1', started.attempt)).toEqual({ outcome: 'ok' });

    const st = await rwgpsStatus(store, 'u1', true);
    expect(st.connected).toBe(true);
    expect(st.connVersion).toBe(1);

    await setRwgpsSendSettings(store, 'u1', { mode: 'types', types: ['Cycling'] }, now + 1000);
    expect((await rwgpsStatus(store, 'u1', true)).send).toEqual({ mode: 'types', types: ['Cycling'] });

    await disconnectRwgps(deps, 'u1');
    expect((await rwgpsStatus(store, 'u1', true)).connected).toBe(false);
    expect(revoked).toHaveLength(1);

    await runRwgpsRevoke(deps, 'u1', revoked[0]!.tokens);
    expect(client.revokeToken).toHaveBeenCalledWith({ clientId: 'cid', clientSecret: 'sec', accessToken: 'rw-acc-1' });
  });

  it('uploads FIT, polls async task to completion, and handles duplicate/failed/401 cleanly', async () => {
    expect(decideRwgps({ ...target, bid: 'com.strava.stravaride' }, { connectedAt: now }, DEFAULT_SEND, { manual: false, now })).toEqual({ send: false, why: 'strava_origin' });

    const store = new MemoryRwgpsStore();
    const tokens: RwgpsTokenSet = { accessToken: 'rw-acc-1', scope: 'user' };
    await store.saveConnected('u1', await fakeCrypter.encrypt('u1', JSON.stringify(tokens)), now - 60_000);

    // 1. Pending -> completed with tripId -> processed
    const client = makeClient();
    const r1 = await relayRwgpsUpload({
      store, crypter: fakeCrypter, client, lookup: { find: async () => ({ target }) },
      now: () => now + 4_000_000, pollDelayMs: 0,
    }, 'u1', { workoutId, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r1).toEqual({ result: 'sent', state: 'processed' });
    expect((await store.getDelivery('u1', workoutId))?.tripId).toBe(9001);

    // 2. Duplicate reported by Ride with GPS task -> duplicate
    const w2 = '22222222-2222-4333-8444-555555555555';
    const clientDup = makeClient({
      taskStatus: vi.fn(async (): Promise<RwgpsTaskStatus> => ({ id: 501, status: 'completed', tripId: null, duplicate: true, errorCode: 'duplicate' })),
    });
    const r2 = await relayRwgpsUpload({
      store, crypter: fakeCrypter, client: clientDup, lookup: { find: async () => ({ target: { ...target, id: w2 } }) },
      now: () => now + 4_000_000, pollDelayMs: 0,
    }, 'u1', { workoutId: w2, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r2).toEqual({ result: 'sent', state: 'duplicate' });

    // 3. HTTP 401 -> marks connection reconnect and releases claim
    const w3 = '33333333-2222-4333-8444-555555555555';
    const client401 = makeClient({
      uploadTrip: vi.fn(async () => { throw new RwgpsError('unauthorized', 'revoked'); }),
    });
    const r3 = await relayRwgpsUpload({
      store, crypter: fakeCrypter, client: client401, lookup: { find: async () => ({ target: { ...target, id: w3 } }) },
      now: () => now + 4_000_000, pollDelayMs: 0,
    }, 'u1', { workoutId: w3, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r3).toEqual({ result: 'reconnect' });
    expect((await store.get('u1'))?.status).toBe('reconnect');
    expect(await store.getDelivery('u1', w3)).toBeNull();
  });

  it('client parses Ride with GPS task JSON and maps 429 rate limit', async () => {
    const clientOk = createRwgpsClient(async () => new Response(JSON.stringify({
      task: { id: 77, status: 'completed', items: [{ item_type: 'trip', item_id: 1234 }], errors: [] },
    }), { status: 202 }));
    const task = await clientOk.uploadTrip('tok', Buffer.from([1, 2]), { filename: 'krok-1.fit', name: 'Ride' });
    expect(task).toEqual({ id: 77, status: 'completed', tripId: 1234, duplicate: false, errorCode: null });

    const client429 = createRwgpsClient(async () => new Response('{}', { status: 429, headers: { 'Retry-After': '90' } }));
    await expect(client429.taskStatus('tok', 77)).rejects.toMatchObject({ code: 'rate_limited', retryAfterMs: 90_000 });
  });

  it('never auto-resends delivery_unknown when again is false, only when again is true', async () => {
    const store = new MemoryRwgpsStore();
    const wId = '44444444-2222-4333-8444-555555555555';
    await store.saveConnected('u1', await fakeCrypter.encrypt('u1', JSON.stringify({ accessToken: 'tok', userId: 7 })), now);
    const wTarget: WorkoutFacts = { ...target, id: wId };

    // Polling never completes -> delivery_unknown persisted immediately
    const uploadMock = vi.fn(async (): Promise<RwgpsTaskStatus> => ({ id: 601, status: 'pending', tripId: null, duplicate: false, errorCode: null }));
    const pollMock = vi.fn(async (): Promise<RwgpsTaskStatus> => ({ id: 601, status: 'pending', tripId: null, duplicate: false, errorCode: null }));
    const client = makeClient({ uploadTrip: uploadMock, taskStatus: pollMock });
    const first = await relayRwgpsUpload({
      store, crypter: fakeCrypter, client, lookup: { find: async () => ({ target: wTarget }) },
      now: () => now + 4_000_000, pollAttempts: 1, pollDelayMs: 0,
    }, 'u1', { workoutId: wId, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(first).toEqual({ result: 'sent', state: 'delivery_unknown' });
    expect(uploadMock).toHaveBeenCalledTimes(1);

    // Automatic retry (again: false) must NOT re-upload
    const second = await relayRwgpsUpload({
      store, crypter: fakeCrypter, client, lookup: { find: async () => ({ target: wTarget }) },
      now: () => now + 5_000_000, pollAttempts: 1, pollDelayMs: 0,
    }, 'u1', { workoutId: wId, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(second).toEqual({ result: 'already', state: 'delivery_unknown' });
    expect(uploadMock).toHaveBeenCalledTimes(1);

    // Explicit user retry (again: true) IS allowed to re-upload
    const pollComplete = vi.fn(async (): Promise<RwgpsTaskStatus> => ({ id: 601, status: 'completed', tripId: 9001, duplicate: false, errorCode: null }));
    const third = await relayRwgpsUpload({
      store, crypter: fakeCrypter, client: makeClient({ uploadTrip: uploadMock, taskStatus: pollComplete }),
      lookup: { find: async () => ({ target: wTarget }) },
      now: () => now + 6_000_000, pollAttempts: 1, pollDelayMs: 0,
    }, 'u1', { workoutId: wId, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: true, again: true });
    expect(third).toEqual({ result: 'sent', state: 'processed' });
    expect(uploadMock).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed, tampered, expired, and denied OAuth callbacks', async () => {
    const store = new MemoryRwgpsStore();
    const getAttemptSpy = vi.spyOn(store, 'getAttempt');
    let clock = 1_765_000_000_000;
    const deps = {
      store, client: makeClient(), crypter: fakeCrypter, clientId: 'cid', clientSecret: async () => 'sec',
      redirectUri: 'https://krok-1d60a.web.app/connect/rwgps/callback', enqueueRevoke: vi.fn(async () => {}), now: () => clock,
    };

    // Malformed attemptId with slash must be rejected BEFORE Firestore lookup
    const badPath = await handleRwgpsCallback(deps, { state: 'a/b.nonce', code: 'x' });
    expect(badPath).toEqual({ status: 400, outcome: 'error' });
    expect(getAttemptSpy).not.toHaveBeenCalled();

    // Tampered nonce
    const started = await startRwgpsConnect(deps, 'u1', true);
    const state = new URL(started.url).searchParams.get('state')!;
    const attemptId = state.split('.')[0];
    const tampered = await handleRwgpsCallback(deps, { state: `${attemptId}.wrongnonce`, code: 'x' });
    expect(tampered).toEqual({ status: 400, outcome: 'error' });

    // access_denied
    const denied = await handleRwgpsCallback(deps, { state, error: 'access_denied' });
    expect(denied).toEqual({ status: 200, outcome: 'cancelled' });

    // Expired attempt
    const started2 = await startRwgpsConnect(deps, 'u1', true);
    const state2 = new URL(started2.url).searchParams.get('state')!;
    clock += 20 * 60_000;
    const expired = await handleRwgpsCallback(deps, { state: state2, code: 'x' });
    expect(expired).toEqual({ status: 200, outcome: 'expired' });
  });
});
