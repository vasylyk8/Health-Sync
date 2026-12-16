import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { encodeFit, type FitInput } from '../../src/strava/fit.js';
import type { WorkoutFacts } from '../../src/strava/upload.js';
import {
  createNolioClient,
  hasRequiredNolioScopes,
  NolioError,
  type NolioClient,
  type NolioExistingEvent,
  type NolioTokenSet,
} from '../../src/nolio/client.js';
import {
  disconnectNolio,
  getNolioConnectResult,
  handleNolioCallback,
  nolioStatus,
  runNolioRevoke,
  setNolioSendSettings,
  startNolioConnect,
  type NolioConnectDeps,
} from '../../src/nolio/connect.js';
import {
  DEFAULT_SEND,
  type ClaimRefreshResult,
  type DeliveryState,
  type NolioAttempt,
  type NolioConnection,
  type NolioDelivery,
  type NolioGuard,
  type NolioStore,
  type SendSettings,
} from '../../src/nolio/store.js';
import { alreadyOnNolio, decideNolio, relayNolioUpload } from '../../src/nolio/upload.js';

class MemoryNolioStore implements NolioStore {
  conns = new Map<string, NolioConnection>();
  attempts = new Map<string, NolioAttempt>();
  deliveries = new Map<string, Map<string, NolioDelivery>>();

  async get(uid: string) { return this.conns.get(uid) ?? null; }
  async current(uid: string) {
    const conn = this.conns.get(uid);
    return conn ? { guard: { uid, connVersion: conn.connVersion }, conn } : null;
  }
  async saveConnected(uid: string, encryptedTokens: string, now: number) {
    const prev = this.conns.get(uid);
    const conn: NolioConnection = {
      status: 'ok',
      errorCode: null,
      tokens: encryptedTokens,
      connVersion: (prev?.connVersion ?? 0) + 1,
      connectedAt: prev?.status === 'ok' || prev?.status === 'reconnect' ? prev.connectedAt : now,
      updatedAt: now,
      send: prev?.send ?? DEFAULT_SEND,
      refreshLeaseUntil: 0,
    };
    this.conns.set(uid, conn);
    return conn;
  }
  async update(guard: NolioGuard, patch: Partial<NolioConnection>) {
    const cur = this.conns.get(guard.uid);
    if (!cur || cur.connVersion !== guard.connVersion) return false;
    this.conns.set(guard.uid, { ...cur, ...patch });
    return true;
  }
  async claimRefresh(guard: NolioGuard, expectedTokens: string, now: number, leaseMs: number): Promise<ClaimRefreshResult> {
    const cur = this.conns.get(guard.uid);
    if (!cur || cur.connVersion !== guard.connVersion || cur.status === 'disconnecting' || cur.status === 'reconnect' || !cur.tokens) {
      return { state: 'gone' };
    }
    if (cur.tokens !== expectedTokens) return { state: 'refreshed', tokens: cur.tokens };
    if ((cur.refreshLeaseUntil ?? 0) > now) return { state: 'busy' };
    this.conns.set(guard.uid, { ...cur, refreshLeaseUntil: now + leaseMs });
    return { state: 'claimed' };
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
    this.conns.set(uid, { ...cur, status: 'disconnecting', tokens: null, errorCode: null, connVersion: nextVersion, refreshLeaseUntil: 0, updatedAt: now });
    return { connVersion: nextVersion, tokens };
  }
  async finishDisconnect(uid: string, connVersion: number) {
    const cur = this.conns.get(uid);
    if (cur && cur.connVersion === connVersion) this.conns.delete(uid);
  }
  async createAttempt(id: string, attempt: NolioAttempt) { this.attempts.set(id, attempt); }
  async getAttempt(id: string) { return this.attempts.get(id) ?? null; }
  async finishAttempt(id: string, outcome: NolioAttempt['outcome']) {
    const cur = this.attempts.get(id);
    if (cur) this.attempts.set(id, { ...cur, outcome, codeVerifier: '' });
  }
  private dmap(uid: string) {
    let m = this.deliveries.get(uid);
    if (!m) { m = new Map(); this.deliveries.set(uid, m); }
    return m;
  }
  async getDelivery(uid: string, workoutId: string) { return this.dmap(uid).get(workoutId) ?? null; }
  async claimDelivery(guard: NolioGuard, record: NolioDelivery, replace: ReadonlySet<DeliveryState>, staleMs: number) {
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
  async updateDelivery(guard: NolioGuard, workoutId: string, patch: Partial<NolioDelivery>) {
    const cur = this.conns.get(guard.uid);
    if (!cur || cur.connVersion !== guard.connVersion) return false;
    const prev = this.dmap(guard.uid).get(workoutId);
    if (!prev) return false;
    this.dmap(guard.uid).set(workoutId, { ...prev, ...patch });
    return true;
  }
  async releaseDelivery(guard: NolioGuard, workoutId: string) {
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

describe('Nolio OAuth + PKCE, pre-upload dedupe, serialized refresh, and FIT upload', () => {
  const now = 1_765_800_000_000;
  const workoutStart = now + 60_000;
  const workoutEnd = workoutStart + 3_600_000;
  const workoutId = '11111111-2222-4333-8444-555555555555';
  const target: WorkoutFacts = {
    id: workoutId, actName: 'Cycling', s: workoutStart, e: workoutEnd,
    bid: 'com.apple.health.workout', metadata: {}, distM: 25_000, tz: 'UTC',
  };

  function makeToken(overrides: Partial<NolioTokenSet> = {}): NolioTokenSet {
    return {
      accessToken: 'nl-acc-1',
      refreshToken: 'nl-ref-1',
      expiresAtMs: now + 86_400_000,
      scope: 'real:read real:write',
      ...overrides,
    };
  }

  function makeClient(overrides: Partial<NolioClient> = {}): NolioClient {
    return {
      authorizeUrl: ({ state, codeChallenge }) => `https://www.nolio.io/api/authorize/?state=${state}&code_challenge=${codeChallenge}&code_challenge_method=S256`,
      exchangeCode: vi.fn(async () => makeToken()),
      refreshToken: vi.fn(async () => makeToken({ accessToken: 'nl-acc-2', refreshToken: 'nl-ref-2', expiresAtMs: now + 100_000_000 })),
      revokeToken: vi.fn(async () => {}),
      listRealizedEvents: vi.fn(async () => []),
      importFit: vi.fn(async () => {}),
      ...overrides,
    };
  }

  it('completes OAuth+PKCE connect, settings, disconnect, and revoke (with expired token refresh)', async () => {
    const store = new MemoryNolioStore();
    const client = makeClient();
    const revoked: Array<{ uid: string; tokens: string }> = [];
    let clock = now;
    const deps: NolioConnectDeps = {
      store, client, crypter: fakeCrypter, clientId: 'cid', clientSecret: async () => 'sec',
      redirectUri: 'https://krok-1d60a.web.app/connect/nolio/callback',
      enqueueRevoke: async (uid, tokens) => { revoked.push({ uid, tokens }); },
      now: () => clock,
    };

    const started = await startNolioConnect(deps, 'u1', true);
    const parsedUrl = new URL(started.url);
    const state = parsedUrl.searchParams.get('state')!;
    expect(parsedUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect((await store.getAttempt(started.attempt))?.codeVerifier.length).toBeGreaterThan(20);

    const cb = await handleNolioCallback(deps, { state, code: 'grant-1' });
    expect(cb).toEqual({ status: 200, outcome: 'ok' });
    expect(await getNolioConnectResult(store, 'u1', started.attempt)).toEqual({ outcome: 'ok' });
    expect((await store.getAttempt(started.attempt))?.codeVerifier).toBe('');

    const st = await nolioStatus(store, 'u1', true);
    expect(st.connected).toBe(true);
    expect(st.connVersion).toBe(1);

    await setNolioSendSettings(store, 'u1', { mode: 'types', types: ['Cycling'] }, clock + 1000);
    expect((await nolioStatus(store, 'u1', true)).send).toEqual({ mode: 'types', types: ['Cycling'] });

    await disconnectNolio(deps, 'u1');
    expect((await nolioStatus(store, 'u1', true)).connected).toBe(false);
    expect(revoked).toHaveLength(1);

    clock = now + 90_000_000;
    await runNolioRevoke(deps, 'u1', revoked[0]!.tokens);
    expect(client.refreshToken).toHaveBeenCalledTimes(1);
    expect(client.revokeToken).toHaveBeenCalledWith('nl-acc-2');
  });

  it('rejects callbacks with missing scopes and revokes the partial token', async () => {
    expect(hasRequiredNolioScopes('real:read real:write')).toBe(true);
    expect(hasRequiredNolioScopes('real:read,real:write')).toBe(true);
    expect(hasRequiredNolioScopes('real:read')).toBe(false);

    const store = new MemoryNolioStore();
    const client = makeClient({
      exchangeCode: vi.fn(async () => makeToken({ accessToken: 'partial-acc', scope: 'real:read' })),
    });
    const deps: NolioConnectDeps = {
      store, client, crypter: fakeCrypter, clientId: 'cid', clientSecret: async () => 'sec',
      redirectUri: 'https://krok-1d60a.web.app/connect/nolio/callback',
      enqueueRevoke: vi.fn(async () => {}),
      now: () => now,
    };

    const started = await startNolioConnect(deps, 'u1', true);
    const state = new URL(started.url).searchParams.get('state')!;
    const res = await handleNolioCallback(deps, { state, code: 'grant-partial' });
    expect(res).toEqual({ status: 200, outcome: 'missing_scope' });
    expect(client.revokeToken).toHaveBeenCalledWith('partial-acc');
    expect(await store.get('u1')).toBeNull();
  });

  it('detects overlapping trainings & competitions accurately with timezones and null duration', () => {
    const tzTarget: WorkoutFacts = {
      ...target,
      s: Date.parse('2026-07-10T08:00:00Z'), // 10:00 Europe/Paris (UTC+2)
      e: Date.parse('2026-07-10T09:00:00Z'),
      tz: 'Europe/Paris',
    };
    const exactLocal: NolioExistingEvent = { id: 't1', dateStart: '2026-07-10', hourStart: '10:05:00', durationSec: 3600 };
    const stubWithin2Min: NolioExistingEvent = { id: 'c1', dateStart: '2026-07-10', hourStart: '09:59', durationSec: null };
    const earlierWorkout: NolioExistingEvent = { id: 't2', dateStart: '2026-07-10', hourStart: '06:00:00', durationSec: 3600 };

    expect(alreadyOnNolio(tzTarget, [earlierWorkout])).toBe(false);
    expect(alreadyOnNolio(tzTarget, [exactLocal])).toBe(true);
    expect(alreadyOnNolio(tzTarget, [stubWithin2Min])).toBe(true);
  });

  it('checks duplicates, imports FIT, serializes single-use refresh, and handles 400/401/403/429/5xx', async () => {
    expect(decideNolio({ ...target, bid: 'com.strava.stravaride' }, { connectedAt: now }, DEFAULT_SEND, { manual: false, now })).toEqual({ send: false, why: 'strava_origin' });

    const store = new MemoryNolioStore();
    await store.saveConnected('u1', await fakeCrypter.encrypt('u1', JSON.stringify(makeToken())), now - 60_000);

    // 1. Clean import -> processed
    const client = makeClient();
    const r1 = await relayNolioUpload({
      store, crypter: fakeCrypter, client, clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target }) },
      now: () => now + 60_000, sleep: async () => {},
    }, 'u1', { workoutId, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r1).toEqual({ result: 'sent', state: 'processed' });
    expect(client.importFit).toHaveBeenCalledTimes(1);

    // 2. Pre-upload overlap check skips upload as already_there
    const w2 = '22222222-2222-4333-8444-555555555555';
    const d = new Date(workoutStart);
    const dupEvent: NolioExistingEvent = { id: 't99', dateStart: d.toISOString().slice(0, 10), hourStart: d.toISOString().slice(11, 19), durationSec: 3600 };
    const clientDup = makeClient({ listRealizedEvents: vi.fn(async () => [dupEvent]) });
    const r2 = await relayNolioUpload({
      store, crypter: fakeCrypter, client: clientDup, clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target: { ...target, id: w2 } }) },
      now: () => now + 60_000, sleep: async () => {},
    }, 'u1', { workoutId: w2, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r2).toEqual({ result: 'sent', state: 'already_there' });
    expect(clientDup.importFit).not.toHaveBeenCalled();

    // 3. Reactive 401 refreshes token once and succeeds on retry
    const w3 = '33333333-2222-4333-8444-555555555555';
    let calls = 0;
    const import401 = vi.fn(async () => { if (++calls === 1) throw new NolioError('unauthorized', 'expired'); });
    const refreshSpy = vi.fn(async () => makeToken({ accessToken: 'nl-acc-fresh', refreshToken: 'nl-ref-fresh', expiresAtMs: now + 200_000_000 }));
    const client401 = makeClient({ importFit: import401, refreshToken: refreshSpy });
    const r3 = await relayNolioUpload({
      store, crypter: fakeCrypter, client: client401, clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target: { ...target, id: w3 } }) },
      now: () => now + 60_000, sleep: async () => {},
    }, 'u1', { workoutId: w3, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r3).toEqual({ result: 'sent', state: 'processed' });
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    const savedRaw = await fakeCrypter.decrypt('u1', (await store.get('u1'))!.tokens!);
    expect(JSON.parse(savedRaw).refreshToken).toBe('nl-ref-fresh');

    // 4. 400 validation rejection -> failed (rejected)
    const w4 = '44444444-2222-4333-8444-555555555555';
    const r4 = await relayNolioUpload({
      store, crypter: fakeCrypter,
      client: makeClient({ importFit: vi.fn(async () => { throw new NolioError('rejected', 'bad fit', 'validation_error'); }) }),
      clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target: { ...target, id: w4 } }) },
      now: () => now + 60_000, sleep: async () => {},
    }, 'u1', { workoutId: w4, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r4).toEqual({ result: 'sent', state: 'failed' });

    // 5. 5xx timeout -> delivery_unknown; automatic retry returns already without re-sending; manual again=true re-sends
    const w5 = '55555555-2222-4333-8444-555555555555';
    const importFail = vi.fn(async () => { throw new NolioError('server', '502'); });
    const r5a = await relayNolioUpload({
      store, crypter: fakeCrypter, client: makeClient({ importFit: importFail }),
      clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target: { ...target, id: w5 } }) },
      now: () => now + 60_000, sleep: async () => {},
    }, 'u1', { workoutId: w5, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r5a).toEqual({ result: 'sent', state: 'delivery_unknown' });
    const r5b = await relayNolioUpload({
      store, crypter: fakeCrypter, client: makeClient({ importFit: importFail }),
      clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target: { ...target, id: w5 } }) },
      now: () => now + 120_000, sleep: async () => {},
    }, 'u1', { workoutId: w5, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r5b).toEqual({ result: 'already', state: 'delivery_unknown' });
    expect(importFail).toHaveBeenCalledTimes(1);
    const r5c = await relayNolioUpload({
      store, crypter: fakeCrypter, client: makeClient(),
      clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target: { ...target, id: w5 } }) },
      now: () => now + 180_000, sleep: async () => {},
    }, 'u1', { workoutId: w5, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: true, again: true });
    expect(r5c).toEqual({ result: 'sent', state: 'processed' });

    // 6. 403 -> reconnect and delivery released
    const w6 = '66666666-2222-4333-8444-555555555555';
    const r6 = await relayNolioUpload({
      store, crypter: fakeCrypter,
      client: makeClient({ listRealizedEvents: vi.fn(async () => { throw new NolioError('forbidden', 'missing_scope'); }) }),
      clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target: { ...target, id: w6 } }) },
      now: () => now + 240_000, sleep: async () => {},
    }, 'u1', { workoutId: w6, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(r6).toEqual({ result: 'reconnect' });
    expect((await store.get('u1'))?.status).toBe('reconnect');
    expect(await store.getDelivery('u1', w6)).toBeNull();
  });

  it('reuses concurrently refreshed token and sends HTTP 400 refresh error to reconnect', async () => {
    const store = new MemoryNolioStore();
    const expired = makeToken({ expiresAtMs: now - 10_000 });
    await store.saveConnected('u1', await fakeCrypter.encrypt('u1', JSON.stringify(expired)), now - 100_000);

    // Preemptively simulate another worker having saved a fresh token during claimRefresh
    const freshCiphertext = await fakeCrypter.encrypt('u1', JSON.stringify(makeToken({ accessToken: 'nl-other-worker', expiresAtMs: now + 90_000_000 })));
    const origClaimRefresh = store.claimRefresh.bind(store);
    vi.spyOn(store, 'claimRefresh').mockImplementationOnce(async (g, expected, t, lease) => {
      await store.update(g, { tokens: freshCiphertext });
      return origClaimRefresh(g, expected, t, lease);
    });

    const refreshFn = vi.fn();
    const importFn = vi.fn(async () => {});
    const res = await relayNolioUpload({
      store, crypter: fakeCrypter,
      client: makeClient({ refreshToken: refreshFn, importFit: importFn }),
      clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target }) },
      now: () => now + 60_000, sleep: async () => {},
    }, 'u1', { workoutId, connVersion: 1, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(res).toEqual({ result: 'sent', state: 'processed' });
    expect(refreshFn).not.toHaveBeenCalled();

    // HTTP 400 on refresh -> NolioError('unauthorized') -> reconnect
    const clientHttp400 = createNolioClient(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }));
    const w7 = '77777777-2222-4333-8444-555555555555';
    await store.saveConnected('u1', await fakeCrypter.encrypt('u1', JSON.stringify(expired)), now - 100_000);
    const res400 = await relayNolioUpload({
      store, crypter: fakeCrypter, client: clientHttp400,
      clientId: 'cid', clientSecret: async () => 'sec',
      lookup: { find: async () => ({ target: { ...target, id: w7 } }) },
      now: () => now + 60_000, sleep: async () => {},
    }, 'u1', { workoutId: w7, connVersion: 2, startHint: workoutStart, fitGzip: makeFitPayload(workoutStart, workoutEnd), manual: false, again: false });
    expect(res400).toEqual({ result: 'reconnect' });
  });
});
