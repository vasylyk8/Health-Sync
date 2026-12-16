import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { encodeFit, type FitInput } from '../../src/strava/fit.js';
import type { WorkoutFacts } from '../../src/strava/upload.js';
import { createXertClient, XertError, type XertClient, type XertTokenSet, type XertUploadStatus } from '../../src/xert/client.js';
import { disconnectXert, getXertConnectResult, handleXertCallback, runXertRevoke, setXertSendSettings, startXertConnect, xertStatus, type XertConnectDeps } from '../../src/xert/connect.js';
import { DEFAULT_SEND, type DeliveryState, type SendSettings, type XertAttempt, type XertConnection, type XertDelivery, type XertStore } from '../../src/xert/store.js';
import { decideXert, relayXertUpload } from '../../src/xert/upload.js';

class MemoryXertStore implements XertStore {
  conns = new Map<string, XertConnection>();
  attempts = new Map<string, XertAttempt>();
  deliveries = new Map<string, Map<string, XertDelivery>>();

  async get(uid: string) { return this.conns.get(uid) ?? null; }
  async current(uid: string) {
    const conn = this.conns.get(uid);
    return conn ? { guard: { uid, connVersion: conn.connVersion }, conn } : null;
  }
  async saveConnected(uid: string, encryptedTokens: string, now: number) {
    const prev = this.conns.get(uid);
    const conn: XertConnection = {
      status: 'ok', errorCode: null, tokens: encryptedTokens,
      connVersion: (prev?.connVersion ?? 0) + 1,
      connectedAt: prev?.status === 'ok' || prev?.status === 'reconnect' ? prev.connectedAt : now,
      updatedAt: now, send: prev?.send ?? DEFAULT_SEND,
    };
    this.conns.set(uid, conn);
    return conn;
  }
  async update(guard: { uid: string; connVersion: number }, patch: Partial<XertConnection>) {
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
  async createAttempt(id: string, attempt: XertAttempt) { this.attempts.set(id, attempt); }
  async getAttempt(id: string) { return this.attempts.get(id) ?? null; }
  async finishAttempt(id: string, outcome: XertAttempt['outcome']) {
    const cur = this.attempts.get(id);
    if (cur) this.attempts.set(id, { ...cur, outcome });
  }
  private dmap(uid: string) {
    let m = this.deliveries.get(uid);
    if (!m) { m = new Map(); this.deliveries.set(uid, m); }
    return m;
  }
  async getDelivery(uid: string, workoutId: string) { return this.dmap(uid).get(workoutId) ?? null; }
  async claimDelivery(guard: { uid: string; connVersion: number }, record: XertDelivery, replace: ReadonlySet<DeliveryState>, staleMs: number) {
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
  async updateDelivery(guard: { uid: string; connVersion: number }, workoutId: string, patch: Partial<XertDelivery>) {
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

describe('Xert OAuth and FIT upload', () => {
  const now = 1_765_800_000_000;
  const workoutStart = now + 60_000;
  const workoutEnd = workoutStart + 3_600_000;
  const workoutId = '11111111-2222-4333-8444-555555555555';
  const target: WorkoutFacts = {
    id: workoutId, actName: 'Cycling', s: workoutStart, e: workoutEnd,
    bid: 'com.apple.health.workout', metadata: {}, distM: 25_000, tz: 'UTC',
  };

  function makeClient(overrides: Partial<XertClient> = {}): XertClient {
    return {
      authorizeUrl: ({ state }) => `https://www.xertonline.com/oauth/authorize?state=${state}`,
      exchangeCode: vi.fn(async () => ({ accessToken: 'acc-1', refreshToken: 'ref-1', expiresAtMs: now + 3_600_000, scope: 'activities:write' })),
      refreshToken: vi.fn(async () => ({ accessToken: 'acc-2', refreshToken: 'ref-2', expiresAtMs: now + 7_200_000, scope: 'activities:write' })),
      revokeToken: vi.fn(async () => {}),
      uploadFit: vi.fn(async (): Promise<XertUploadStatus> => ({ path: 'act-1', url: 'https://www.xertonline.com/activities/act-1', status: 'completed', reason: null })),
      uploadStatus: vi.fn(async (): Promise<XertUploadStatus> => ({ path: 'act-1', url: 'https://www.xertonline.com/activities/act-1', status: 'completed', reason: null })),
      ...overrides,
    };
  }

  it('completes OAuth connect, status, settings, disconnect, and token revoke', async () => {
    const store = new MemoryXertStore();
    const client = makeClient();
    const revoked: Array<{ uid: string; tokens: string }> = [];
    const deps: XertConnectDeps = {
      store, client, crypter: fakeCrypter, clientId: 'cid', clientSecret: async () => 'sec',
      redirectUri: 'https://krok-1d60a.web.app/connect/xert/callback',
      enqueueRevoke: async (uid, tokens) => { revoked.push({ uid, tokens }); },
      now: () => now,
    };

    const started = await startXertConnect(deps, 'u1', true);
    const state = new URL(started.url).searchParams.get('state')!;
    const cb = await handleXertCallback(deps, { state, code: 'auth-code-1' });
    expect(cb).toEqual({ status: 200, outcome: 'ok' });
    expect(await getXertConnectResult(store, 'u1', started.attempt)).toEqual({ outcome: 'ok' });

    const st = await xertStatus(store, 'u1', true);
    expect(st.connected).toBe(true);
    expect(st.connVersion).toBe(1);

    await setXertSendSettings(store, 'u1', { mode: 'types', types: ['Cycling'] }, now + 1000);
    expect((await xertStatus(store, 'u1', true)).send).toEqual({ mode: 'types', types: ['Cycling'] });

    await disconnectXert(deps, 'u1');
    expect((await xertStatus(store, 'u1', true)).connected).toBe(false);
    expect(revoked).toHaveLength(1);

    await runXertRevoke(deps, 'u1', revoked[0]!.tokens);
    expect(client.revokeToken).toHaveBeenCalledWith({ clientId: 'cid', clientSecret: 'sec', refreshToken: 'ref-1' });
  });

  it('uploads FIT with external_id, polls pending status, and persists rotated token on refresh', async () => {
    const store = new MemoryXertStore();
    const expiredTokens: XertTokenSet = { accessToken: 'old-acc', refreshToken: 'ref-1', expiresAtMs: now - 1000, scope: 'activities:write' };
    await store.saveConnected('u1', await fakeCrypter.encrypt('u1', JSON.stringify(expiredTokens)), now - 60_000);

    const client = makeClient({
      uploadFit: vi.fn(async (): Promise<XertUploadStatus> => ({ path: 'act-99', url: null, status: 'pending', reason: null })),
      uploadStatus: vi.fn(async (): Promise<XertUploadStatus> => ({ path: 'act-99', url: 'https://www.xertonline.com/activities/act-99', status: 'completed', reason: null })),
    });

    const ans = await relayXertUpload({
      store, crypter: fakeCrypter, client, clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target }) },
      now: () => now + 4_000_000,
      pollDelayMs: 0,
    }, 'u1', { workoutId, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });

    expect(ans).toEqual({ result: 'sent', state: 'processed' });
    expect(client.refreshToken).toHaveBeenCalledTimes(1);
    expect(client.uploadFit).toHaveBeenCalledWith('acc-2', expect.any(Buffer), { externalId: `krok-${workoutId}`, name: 'Cycling' });
    expect(client.uploadStatus).toHaveBeenCalledWith('acc-2', 'act-99');

    // Rotated refresh token was persisted.
    const saved = await store.get('u1');
    const decoded = JSON.parse(await fakeCrypter.decrypt('u1', saved!.tokens!)) as XertTokenSet;
    expect(decoded.refreshToken).toBe('ref-2');
  });

  it('marks connection reconnect on 403 subscription_required and skips strava-origin workouts', async () => {
    expect(decideXert({ ...target, bid: 'com.strava.stravaride' }, { connectedAt: now }, DEFAULT_SEND, { manual: false, now })).toEqual({ send: false, why: 'strava_origin' });

    const store = new MemoryXertStore();
    const tokens: XertTokenSet = { accessToken: 'acc-1', refreshToken: 'ref-1', expiresAtMs: now + 99_000_000, scope: 'activities:write' };
    await store.saveConnected('u1', await fakeCrypter.encrypt('u1', JSON.stringify(tokens)), now - 60_000);

    const client = makeClient({
      uploadFit: vi.fn(async () => { throw new XertError('forbidden', 'subscription required', 'subscription_required'); }),
    });

    const ans = await relayXertUpload({
      store, crypter: fakeCrypter, client, clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target }) },
      now: () => now + 4_000_000,
      pollDelayMs: 0,
    }, 'u1', { workoutId, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });

    expect(ans).toEqual({ result: 'reconnect' });
    expect((await store.get('u1'))?.status).toBe('reconnect');
    // Delivery claim was released so user can retry after reconnecting.
    expect(await store.getDelivery('u1', workoutId)).toBeNull();
  });

  it('client maps HTTP 409 conflict and 429 rate limit cleanly', async () => {
    const client409 = createXertClient(async () => new Response(JSON.stringify({ error: 'conflict' }), { status: 409 }));
    await expect(client409.uploadFit('tok', Buffer.from([1, 2]), { externalId: 'krok-1', name: 'Ride' }))
      .rejects.toMatchObject({ code: 'conflict' });

    const client429 = createXertClient(async () => new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429, headers: { 'Retry-After': '120' } }));
    await expect(client429.uploadFit('tok', Buffer.from([1, 2]), { externalId: 'krok-1', name: 'Ride' }))
      .rejects.toMatchObject({ code: 'rate_limited', retryAfterMs: 120_000 });

    const client400Refresh = createXertClient(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }));
    await expect(client400Refresh.refreshToken({ clientId: 'cid', clientSecret: 'sec', refreshToken: 'bad', now }))
      .rejects.toMatchObject({ code: 'unauthorized', detail: 'invalid_grant' });
  });

  it('handles reactive 401 refresh retry, transient refresh failure, and 409 conflict cleanly', async () => {
    const store = new MemoryXertStore();
    const tokens: XertTokenSet = { accessToken: 'acc-1', refreshToken: 'ref-1', expiresAtMs: now + 99_000_000, scope: 'activities:write' };
    await store.saveConnected('u1', await fakeCrypter.encrypt('u1', JSON.stringify(tokens)), now - 60_000);

    // 1. Reactive 401 -> refresh -> retry succeeds.
    let calls = 0;
    const clientOk = makeClient({
      uploadFit: vi.fn(async () => {
        calls++;
        if (calls === 1) throw new XertError('unauthorized', 'expired');
        return { path: 'act-2', url: null, status: 'completed', reason: null };
      }),
    });
    const r1 = await relayXertUpload({
      store, crypter: fakeCrypter, client: clientOk, clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target }) }, now: () => now + 4_000_000, pollDelayMs: 0,
    }, 'u1', { workoutId, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r1).toEqual({ result: 'sent', state: 'processed' });

    // 2. Reactive 401 -> transient network error during refresh -> releases claim + retry (NOT delivery_unknown).
    const w2 = '22222222-2222-4333-8444-555555555555';
    const clientNetErr = makeClient({
      uploadFit: vi.fn(async () => { throw new XertError('unauthorized', 'expired'); }),
      refreshToken: vi.fn(async () => { throw new XertError('network', 'offline'); }),
    });
    const r2 = await relayXertUpload({
      store, crypter: fakeCrypter, client: clientNetErr, clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target: { ...target, id: w2 } }) }, now: () => now + 4_000_000, pollDelayMs: 0,
    }, 'u1', { workoutId: w2, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r2).toEqual({ result: 'retry', why: 'xert_unavailable', afterMs: 10 * 60_000 });
    expect(await store.getDelivery('u1', w2)).toBeNull();

    // 3. HTTP 409 conflict -> releases claim + retry/busy.
    const w3 = '33333333-2222-4333-8444-555555555555';
    const clientConflict = makeClient({
      uploadFit: vi.fn(async () => { throw new XertError('conflict', 'already receiving'); }),
    });
    const r3 = await relayXertUpload({
      store, crypter: fakeCrypter, client: clientConflict, clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target: { ...target, id: w3 } }) }, now: () => now + 4_000_000, pollDelayMs: 0,
    }, 'u1', { workoutId: w3, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r3).toEqual({ result: 'retry', why: 'busy', afterMs: 60_000 });
    expect(await store.getDelivery('u1', w3)).toBeNull();
  });
});
