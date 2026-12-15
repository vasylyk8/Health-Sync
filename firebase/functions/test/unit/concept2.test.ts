import { describe, expect, it } from 'vitest';
import { Concept2Client, Concept2Error, type Concept2Result } from '../../src/concept2/client.js';
import {
  SCOPE,
  concept2Callback,
  concept2ConnectResult,
  concept2OfferedTo,
  concept2Status,
  disconnectConcept2,
  startConcept2Connect,
} from '../../src/concept2/connect.js';
import { mapConcept2Result } from '../../src/concept2/map.js';
import type {
  Concept2AttemptStatus,
  Concept2ConnectAttempt,
  Concept2Connection,
  Concept2Store,
} from '../../src/concept2/store.js';
import { C2_SYNC, syncConcept2User } from '../../src/concept2/sync.js';
import type { Crypter } from '../../src/finalsurge/crypto.js';
import type { SyncGuard } from '../../src/finalsurge/store.js';
import { getWorkouts, getWorkout } from '../../src/query/workouts.js';
import { extType, putRecords, type SourceStoreDeps } from '../../src/sources/store.js';
import { makeEnv, type Env } from '../helpers/memory.js';

const DAY = 86_400_000;
const MIN = 60_000;
const NOW = Date.parse('2026-12-15T12:00:00Z');

class FakeCrypter implements Crypter {
  async encrypt(uid: string, plaintext: string) { return `enc:${uid}:${plaintext}`; }
  async decrypt(uid: string, ciphertext: string) {
    const prefix = `enc:${uid}:`;
    if (!ciphertext.startsWith(prefix)) throw Object.assign(new Error('bad'), { name: 'CryptoError' });
    return ciphertext.slice(prefix.length);
  }
}

class MemConcept2Store implements Concept2Store {
  conns = new Map<string, Concept2Connection>();
  attempts = new Map<string, Concept2ConnectAttempt>();
  generation = 1;
  deleting = false;
  constructor(private readonly meta?: Env['meta']) {}

  private syncMeta(uid: string, version: number | null) {
    if (!this.meta) return;
    if (version === null) this.meta.connections.delete(`${uid}/concept2`);
    else this.meta.connections.set(`${uid}/concept2`, version);
  }

  async getConnection(uid: string) { return this.conns.get(uid) ?? null; }
  async createAttempt(h: string, a: Concept2ConnectAttempt) { this.attempts.set(h, { ...a }); }
  async takeAttempt(h: string, now: number) {
    const a = this.attempts.get(h);
    if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
    a.status = 'used';
    return { ...a };
  }
  async finishAttempt(h: string, status: Concept2AttemptStatus, error: string | null) {
    const a = this.attempts.get(h);
    if (a) { a.status = status; a.error = error; }
  }
  async getAttempt(h: string) { return this.attempts.get(h) ?? null; }

  async connect(uid: string, init: { tokens: string; scope: string[] }, now: number) {
    if (this.deleting) return null;
    const prev = this.conns.get(uid);
    const prevVersion = prev?.connVersion ?? 0;
    const connVersion = prevVersion + 1;
    this.conns.set(uid, {
      provider: 'concept2', connVersion, tokens: init.tokens, scope: init.scope, status: 'syncing', errorCode: null,
      connectedAt: now, lastSyncAt: null, lastAttemptAt: null, lastFullReconcileAt: null, initialDone: false,
      notBefore: 0, failures: 0, leaseUntil: 0, workouts: 0, knownIds: {},
    });
    this.syncMeta(uid, connVersion);
    return { guard: { uid, generation: this.generation, connVersion }, prevVersion };
  }

  async beginDisconnect(uid: string, now: number) {
    const c = this.conns.get(uid);
    if (!c) return null;
    const oldVersion = c.connVersion;
    const disconnectVersion = oldVersion + 1;
    this.conns.set(uid, {
      ...c, status: 'disconnecting', connVersion: disconnectVersion, tokens: null, knownIds: {}, workouts: 0, notBefore: now, leaseUntil: 0,
    });
    this.syncMeta(uid, disconnectVersion);
    return { oldVersion, disconnectVersion };
  }

  async finishDisconnect(uid: string, disconnectVersion: number) {
    const c = this.conns.get(uid);
    if (c && c.status === 'disconnecting' && c.connVersion === disconnectVersion) {
      this.conns.set(uid, { ...c, status: 'disconnected', tokens: null, knownIds: {}, workouts: 0, leaseUntil: 0, notBefore: Number.MAX_SAFE_INTEGER });
      this.syncMeta(uid, disconnectVersion);
    }
  }

  async lease(uid: string, now: number, ms: number) {
    const c = this.conns.get(uid);
    if (this.deleting || !c || c.leaseUntil > now) return null;
    c.leaseUntil = now + ms;
    return { guard: { uid, generation: this.generation, connVersion: c.connVersion }, conn: { ...c } };
  }

  async update(g: SyncGuard, patch: Partial<Concept2Connection>) {
    const c = this.conns.get(g.uid);
    if (this.deleting || g.generation !== this.generation || !c || c.connVersion !== g.connVersion) return false;
    this.conns.set(g.uid, { ...c, ...patch });
    return true;
  }

  async dueConnections(now: number, limit: number) {
    return [...this.conns.entries()]
      .filter(([, c]) => c.status !== 'reconnect' && c.status !== 'disconnecting' && !c.sample && c.notBefore <= now && c.leaseUntil <= now)
      .slice(0, limit)
      .map(([uid]) => uid);
  }
}

function makeRowResult(overrides: Partial<Concept2Result> = {}): Concept2Result {
  return {
    id: 1001,
    date: '2026-12-10 08:20:00',
    timezone: 'Europe/London',
    date_utc: '2026-12-10 08:20:00',
    distance: 5000,
    type: 'rower',
    time: 12000, // 1200.0 s = 20 min
    workout_type: 'FixedDistanceSplits',
    source: 'ErgData',
    weight_class: 'H',
    verified: true,
    ranked: false,
    stroke_rate: 25,
    stroke_count: 500,
    calories_total: 290,
    wattminutes_total: 4200,
    drag_factor: 122,
    heart_rate: {
      average: 154,
      min: 112,
      max: 171,
      ending: 169,
      recovery: 118,
      zones: { time: { '1': 60, '2': 240, '3': 600, '4': 240, '5': 60 } },
    },
    workout: {
      splits: [
        { distance: 2500, time: 6050, stroke_rate: 24, calories_total: 143, heart_rate: { average: 149 } },
        { distance: 2500, time: 5950, stroke_rate: 26, calories_total: 147, heart_rate: { average: 159 } },
      ],
    },
    ...overrides,
  };
}

describe('Concept2 result mapper', () => {
  it('converts end timestamp, tenths of seconds, splits, HR zones, and 500m pace', () => {
    const w = mapConcept2Result(makeRowResult());
    expect(w).not.toBeNull();
    expect(w!.providerId).toBe('1001');
    expect(w!.e).toBe(Date.parse('2026-12-10T08:20:00Z'));
    expect(w!.s).toBe(Date.parse('2026-12-10T08:00:00Z'));
    expect(w!.dur).toBe(1200);
    expect(w!.dist).toBe(5000);
    expect(w!.en).toBe(290);
    expect(w!.hrAvg).toBe(154);
    expect(w!.hrMax).toBe(171);
    expect(w!.actName).toBe('Rowing');
    expect(w!.sport).toBe('rower');
    expect(w!.device).toBe('ErgData');
    expect(w!.tz).toBe('Europe/London');
    expect(w!.metrics).toMatchObject({
      workout_type: 'FixedDistanceSplits',
      stroke_rate_spm: 25,
      stroke_count: 500,
      drag_factor: 122,
      watt_minutes: 4200,
      pace_s_per_500m: 120,
      hr_min_bpm: 112,
      hr_ending_bpm: 169,
      hr_recovery_bpm: 118,
      weight_class: 'H',
      verified: true,
      ranked: false,
      hr_zone_1_s: 60,
      hr_zone_5_s: 60,
    });
    expect(w!.laps).toHaveLength(2);
    expect(w!.laps![0]).toMatchObject({
      kind: 'split',
      distance_m: 2500,
      duration_s: 605,
      pace_s_per_500m: 121,
      stroke_rate_spm: 24,
      hr_avg_bpm: 149,
    });
  });

  it('includes rest_time in start-to-end span while keeping dur as work time, and maps intervals', () => {
    const w = mapConcept2Result(makeRowResult({
      id: 2002,
      date_utc: '2026-12-10 09:00:00',
      time: 6000, // 10 min work
      rest_time: 3000, // 5 min rest
      rest_distance: 250,
      workout_type: 'FixedDistanceInterval',
      workout: {
        intervals: [
          { type: 'distance', distance: 500, time: 1100, rest_time: 600, rest_distance: 50, stroke_rate: 30 },
        ],
      },
    }));
    expect(w!.e).toBe(Date.parse('2026-12-10T09:00:00Z'));
    expect(w!.s).toBe(Date.parse('2026-12-10T08:45:00Z')); // 15 min total elapsed
    expect(w!.dur).toBe(600); // 10 min work only
    expect(w!.metrics).toMatchObject({ rest_duration_s: 300, rest_distance_m: 250 });
    expect(w!.laps![0]).toMatchObject({ kind: 'interval', interval_type: 'distance', rest_duration_s: 60, rest_distance_m: 50 });
  });

  it('maps BikeErg to Cycling with per-1000m pace, SkiErg to Cross Country Skiing, and falls back to date when date_utc is null', () => {
    const bike = mapConcept2Result(makeRowResult({
      type: 'bike',
      date: '2026-12-09 00:00:00',
      date_utc: null,
      timezone: 'Not/A_Zone',
      distance: 10000,
      time: 12000,
      workout: null,
    }));
    expect(bike!.actName).toBe('Cycling');
    expect(bike!.sport).toBe('bike');
    expect(bike!.tz).toBeNull();
    expect(bike!.metrics?.pace_s_per_1000m).toBe(120);
    expect(bike!.metrics?.pace_s_per_500m).toBeUndefined();

    const ski = mapConcept2Result(makeRowResult({ type: 'skierg', workout: null }));
    expect(ski!.actName).toBe('Cross Country Skiing');
  });
});

describe('Concept2Client', () => {
  it('exchanges code, refreshes token with scope, and handles invalid_grant as unauthorized', async () => {
    const seen: { url: string; body: string }[] = [];
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), body: String(init?.body ?? '') });
      if (seen.length === 1) {
        return new Response(JSON.stringify({ access_token: 'at1', refresh_token: 'rt1', expires_in: 604800 }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    }) as typeof fetch;

    const client = new Concept2Client(fetchFn, 'https://log.concept2.com', () => NOW);
    const g = await client.exchangeCode({ clientId: 'cid', clientSecret: 'csec', redirectUri: 'https://krok/cb', code: 'code1', scope: SCOPE });
    expect(g).toEqual({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: NOW + 604800_000 });
    expect(seen[0]!.body).toContain('scope=results%3Aread');

    await expect(client.refreshToken({ clientId: 'cid', clientSecret: 'csec', refreshToken: 'rt1', scope: SCOPE }))
      .rejects.toMatchObject({ code: 'unauthorized' } satisfies Partial<Concept2Error>);
  });

  it('skips malformed results and counts them', async () => {
    const fetchFn = (async () => new Response(JSON.stringify({
      data: [makeRowResult({ id: 1 }), { id: 'bad', type: 'rower' }],
      meta: { pagination: { current_page: 1, total_pages: 1, total: 2 } },
    }), { status: 200 })) as typeof fetch;
    const client = new Concept2Client(fetchFn);
    const page = await client.listResults('tok');
    expect(page.results).toHaveLength(1);
    expect(client.skipped).toBe(1);
  });
});

describe('Concept2 OAuth connect & disconnect', () => {
  it('blocks reviewer and synthetic users, enforces feature flag and testers', () => {
    expect(concept2OfferedTo('synthetic-monitor', true, '')).toBe(false);
    expect(concept2OfferedTo('krok-reviewer-directory', true, '')).toBe(false);
    expect(concept2OfferedTo('user-1', false, '')).toBe(false);
    expect(concept2OfferedTo('user-1', true, '')).toBe(true);
  });

  it('completes OAuth with results:read only, rejects replayed state, and purges on disconnect', async () => {
    const env = makeEnv(NOW);
    const { uid, meta, data } = env;
    const store = new MemConcept2Store(meta);
    const crypter = new FakeCrypter();
    const queued: string[] = [];
    const config = { clientId: 'cid', clientSecret: 'csec', redirectUri: 'https://krok-1d60a.web.app/connect/concept2/callback' };

    const start = await startConcept2Connect(
      { store, config, hit: async () => true, now: () => NOW, random: () => Buffer.alloc(32, 7) },
      uid,
      true,
    );
    const authUrl = new URL(start.authorizeUrl);
    expect(authUrl.searchParams.get('scope')).toBe('results:read');
    expect(authUrl.searchParams.get('scope')).not.toContain('user:read');
    const state = authUrl.searchParams.get('state')!;

    const client = new Concept2Client((async () =>
      new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_in: 604800 }), { status: 200 })) as typeof fetch, 'https://log.concept2.com', () => NOW);

    const redirect = await concept2Callback(
      { store, sources: { meta, data }, crypter, client, config, enqueueSync: async (u) => { queued.push(u); }, now: () => NOW },
      { state, code: 'abc' },
    );
    expect(redirect).toBe('krok-connect://concept2?status=ok');
    expect(queued).toEqual([uid]);

    // Replay of the same state is rejected.
    const replay = await concept2Callback(
      { store, sources: { meta, data }, crypter, client, config, enqueueSync: async () => {}, now: () => NOW },
      { state, code: 'abc' },
    );
    expect(replay).toBe('krok-connect://concept2?status=error');

    const res = await concept2ConnectResult(store, uid, { attempt: start.attempt }, true, () => NOW);
    expect(res.status).toBe('ok');
    expect(res.concept2.connected).toBe(true);

    // Seed a workout and disconnect -> purged immediately.
    await putRecords({ meta, data, now: () => NOW }, {
      uid, provider: 'concept2', label: 'Concept2', connVersion: 1, generation: 1,
      workouts: [mapConcept2Result(makeRowResult())!],
    });
    expect(await meta.getManifest(uid, extType('concept2', 'workout'))).not.toBeNull();

    await disconnectConcept2({ store, sources: { meta, data }, now: () => NOW + 1000 }, uid);
    expect(await concept2Status(store, uid, true)).toMatchObject({ connected: false, workouts: 0 });
    expect(await meta.getManifest(uid, extType('concept2', 'workout'))).toBeNull();
  });
});

describe('Concept2 sync, deletion reconciliation, and disconnect fencing', () => {
  it('imports history, refreshes expiring token, catches routine + >90d weekly deletions, and serves MCP tools', async () => {
    const env = makeEnv(NOW);
    const { uid, meta, data } = env;
    const store = new MemConcept2Store(meta);
    const crypter = new FakeCrypter();
    let clock = NOW;
    const sources: SourceStoreDeps = { meta, data, now: () => clock };

    // Start connected with an access token about to expire in 1 minute.
    const enc = await crypter.encrypt(uid, JSON.stringify({ accessToken: 'old_at', refreshToken: 'rt_1', expiresAt: clock + MIN }));
    await store.connect(uid, { tokens: enc, scope: [SCOPE] }, clock);

    const oldResult = makeRowResult({ id: 500, date_utc: '2026-07-01 07:20:00', date: '2026-07-01 07:20:00' }); // >90 days old
    const recentResult = makeRowResult({ id: 1001, date_utc: '2026-12-10 08:20:00', date: '2026-12-10 08:20:00' });
    let phase: 'initial' | 'routine' | 'weekly' = 'initial';
    let refreshed = false;

    const fetchFn = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes('/oauth/access_token')) {
        refreshed = true;
        return new Response(JSON.stringify({ access_token: 'new_at', refresh_token: 'rt_2', expires_in: 604800 }), { status: 200 });
      }
      if (phase === 'initial') {
        return new Response(JSON.stringify({ data: [oldResult, recentResult], meta: { pagination: { current_page: 1, total_pages: 1, total: 2 } } }), { status: 200 });
      }
      if (phase === 'routine') {
        // Recent result 1001 was deleted at Concept2; updated_after returns empty.
        return new Response(JSON.stringify({ data: [], meta: { pagination: { current_page: 1, total_pages: 1, total: 0 } } }), { status: 200 });
      }
      // Weekly full reconcile: oldResult 500 was also deleted!
      return new Response(JSON.stringify({ data: [], meta: { pagination: { current_page: 1, total_pages: 1, total: 0 } } }), { status: 200 });
    }) as typeof fetch;

    const client = new Concept2Client(fetchFn, 'https://log.concept2.com', () => clock);
    const deps = { store, sources, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => clock, sleep: async () => {} };

    // 1. Initial sync refreshes token and imports both workouts.
    const r1 = await syncConcept2User(deps, uid);
    expect(r1.outcome).toBe('ok');
    expect(r1.upserts).toBe(2);
    expect(refreshed).toBe(true);
    const decryptedAfter = JSON.parse(await crypter.decrypt(uid, (await store.getConnection(uid))!.tokens!));
    expect(decryptedAfter.refreshToken).toBe('rt_2');

    // Verify MCP get_workouts and get_workout return Concept2 data cleanly.
    const qDeps = { uid, tz: 'Europe/London', meta, data, now: () => clock };
    const list1 = await getWorkouts(qDeps, { start_date: '2026-06-01', end_date: '2026-12-15', activity: 'rowing' });
    expect((list1.workouts as { id: string; source: string }[]).map((w) => w.id)).toEqual(['concept2:500', 'concept2:1001']);
    const detail = await getWorkout(qDeps, { workout_id: 'concept2:1001' });
    expect((detail.service_summary as { laps: unknown[] }).laps).toHaveLength(2);

    // 2. Routine sync 3 hours later catches deletion of recent workout 1001.
    phase = 'routine';
    clock += 3 * 3_600_000;
    const r2 = await syncConcept2User(deps, uid);
    expect(r2.outcome).toBe('ok');
    expect(r2.removed).toBe(1);
    const list2 = await getWorkouts(qDeps, { start_date: '2026-06-01', end_date: '2026-12-15', activity: 'rowing' });
    expect((list2.workouts as { id: string }[]).map((w) => w.id)).toEqual(['concept2:500']);

    // 3. Weekly full reconciliation 7 days later catches deletion of >90-day workout 500.
    phase = 'weekly';
    clock += C2_SYNC.fullReconcileDays * DAY + 1000;
    const r3 = await syncConcept2User(deps, uid);
    expect(r3.outcome).toBe('ok');
    expect(r3.removed).toBe(1);
    const list3 = await getWorkouts(qDeps, { start_date: '2026-06-01', end_date: '2026-12-15', activity: 'rowing' });
    expect((list3.workouts as unknown[])).toHaveLength(0);
  });

  it('fences an in-flight sync when the user disconnects concurrently (no workouts restored)', async () => {
    const env = makeEnv(NOW);
    const { uid, meta, data } = env;
    const store = new MemConcept2Store(meta);
    const crypter = new FakeCrypter();
    const sources: SourceStoreDeps = { meta, data, now: () => NOW };

    const enc = await crypter.encrypt(uid, JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: NOW + DAY }));
    await store.connect(uid, { tokens: enc, scope: [SCOPE] }, NOW);

    const fetchFn = (async () => {
      // Simulate user tapping Disconnect while the sync is awaiting Concept2's API response!
      await disconnectConcept2({ store, sources, now: () => NOW + 100 }, uid);
      return new Response(JSON.stringify({ data: [makeRowResult()], meta: { pagination: { current_page: 1, total_pages: 1, total: 1 } } }), { status: 200 });
    }) as typeof fetch;

    const client = new Concept2Client(fetchFn, 'https://log.concept2.com', () => NOW);
    const res = await syncConcept2User({ store, sources, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => NOW, sleep: async () => {} }, uid);
    expect(res.outcome).toBe('discarded');
    expect(await meta.getManifest(uid, extType('concept2', 'workout'))).toBeNull();
    expect(await data.list(`data/${uid}/ext.concept2.workout/`)).toEqual([]);
  });

  it('marks connection reconnect on HTTP 401', async () => {
    const env = makeEnv(NOW);
    const { uid, meta, data } = env;
    const store = new MemConcept2Store(meta);
    const crypter = new FakeCrypter();
    const enc = await crypter.encrypt(uid, JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: NOW + DAY }));
    await store.connect(uid, { tokens: enc, scope: [SCOPE] }, NOW);

    const client = new Concept2Client((async () => new Response('', { status: 401 })) as typeof fetch);
    const res = await syncConcept2User(
      { store, sources: { meta, data, now: () => NOW }, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => NOW, sleep: async () => {} },
      uid,
    );
    expect(res.outcome).toBe('reconnect');
    expect((await store.getConnection(uid))?.status).toBe('reconnect');
  });

  it('preserves monotonic connVersion across disconnect + reconnect so an old in-flight sync cannot publish', async () => {
    const env = makeEnv(NOW);
    const { uid, meta, data } = env;
    const store = new MemConcept2Store(meta);
    const crypter = new FakeCrypter();
    const sources: SourceStoreDeps = { meta, data, now: () => NOW };

    const enc1 = await crypter.encrypt(uid, JSON.stringify({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: NOW + DAY }));
    const enc2 = await crypter.encrypt(uid, JSON.stringify({ accessToken: 'at2', refreshToken: 'rt2', expiresAt: NOW + DAY }));
    await store.connect(uid, { tokens: enc1, scope: [SCOPE] }, NOW);

    const fetchFn = (async () => {
      // User disconnects AND reconnects to a new Concept2 account while old sync (connVersion 1) is in flight.
      await disconnectConcept2({ store, sources, now: () => NOW + 100 }, uid);
      const reconnected = await store.connect(uid, { tokens: enc2, scope: [SCOPE] }, NOW + 200);
      expect(reconnected?.guard.connVersion).toBe(3); // 1 -> 2 (disconnect) -> 3 (reconnect), never restarts at 1!
      return new Response(JSON.stringify({ data: [makeRowResult({ id: 999 })], meta: { pagination: { current_page: 1, total_pages: 1, total: 1 } } }), { status: 200 });
    }) as typeof fetch;

    const client = new Concept2Client(fetchFn, 'https://log.concept2.com', () => NOW);
    const res = await syncConcept2User({ store, sources, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => NOW, sleep: async () => {} }, uid);
    expect(res.outcome).toBe('discarded');
    expect(await meta.getManifest(uid, extType('concept2', 'workout'))).toBeNull();
    expect((await store.getConnection(uid))?.tokens).toBe(enc2);
  });

  it('does not tombstone a recent workout whose date was edited to more than 90 days ago', async () => {
    const env = makeEnv(NOW);
    const { uid, meta, data } = env;
    const store = new MemConcept2Store(meta);
    const crypter = new FakeCrypter();
    let clock = NOW;
    const sources: SourceStoreDeps = { meta, data, now: () => clock };

    const enc = await crypter.encrypt(uid, JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: clock + DAY }));
    await store.connect(uid, { tokens: enc, scope: [SCOPE] }, clock);

    let phase: 'initial' | 'routine' = 'initial';
    const recent = makeRowResult({ id: 700, date_utc: '2026-12-10 08:20:00', date: '2026-12-10 08:20:00' });
    const movedOlder = makeRowResult({ id: 700, date_utc: '2026-07-01 08:20:00', date: '2026-07-01 08:20:00' });

    const fetchFn = (async (url: string | URL) => {
      const u = String(url);
      if (phase === 'initial') {
        return new Response(JSON.stringify({ data: [recent], meta: { pagination: { current_page: 1, total_pages: 1, total: 1 } } }), { status: 200 });
      }
      // Routine: 90-day listing omits 700, but updated_after returns 700 with its corrected older date.
      if (u.includes('updated_after=')) {
        return new Response(JSON.stringify({ data: [movedOlder], meta: { pagination: { current_page: 1, total_pages: 1, total: 1 } } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [], meta: { pagination: { current_page: 1, total_pages: 1, total: 0 } } }), { status: 200 });
    }) as typeof fetch;

    const client = new Concept2Client(fetchFn, 'https://log.concept2.com', () => clock);
    const deps = { store, sources, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => clock, sleep: async () => {} };

    expect((await syncConcept2User(deps, uid)).outcome).toBe('ok');
    phase = 'routine';
    clock += 3 * 3_600_000;
    const r2 = await syncConcept2User(deps, uid);
    expect(r2.outcome).toBe('ok');
    expect(r2.removed).toBe(0);

    const list = await getWorkouts({ uid, tz: 'Europe/London', meta, data, now: () => clock }, { start_date: '2026-06-01', end_date: '2026-12-15', activity: 'rowing' });
    expect((list.workouts as { id: string }[]).map((w) => w.id)).toEqual(['concept2:700']);
  });

  it('skips deletion reconciliation when a listing contains an unreadable result', async () => {
    const env = makeEnv(NOW);
    const { uid, meta, data } = env;
    const store = new MemConcept2Store(meta);
    const crypter = new FakeCrypter();
    let clock = NOW;
    const sources: SourceStoreDeps = { meta, data, now: () => clock };

    const enc = await crypter.encrypt(uid, JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: clock + DAY }));
    await store.connect(uid, { tokens: enc, scope: [SCOPE] }, clock);

    let phase: 'initial' | 'routine' = 'initial';
    const w1 = makeRowResult({ id: 801, date_utc: '2026-12-10 08:20:00', date: '2026-12-10 08:20:00' });
    const w2 = makeRowResult({ id: 802, date_utc: '2026-12-11 08:20:00', date: '2026-12-11 08:20:00' });

    const fetchFn = (async (url: string | URL) => {
      if (phase === 'initial') {
        return new Response(JSON.stringify({ data: [w1, w2], meta: { pagination: { current_page: 1, total_pages: 1, total: 2 } } }), { status: 200 });
      }
      if (String(url).includes('updated_after=')) {
        return new Response(JSON.stringify({ data: [], meta: { pagination: { current_page: 1, total_pages: 1, total: 0 } } }), { status: 200 });
      }
      // w2 came back malformed/unreadable; must NOT tombstone w2!
      return new Response(JSON.stringify({ data: [w1, { id: 802, type: 'rower' }], meta: { pagination: { current_page: 1, total_pages: 1, total: 2 } } }), { status: 200 });
    }) as typeof fetch;

    const client = new Concept2Client(fetchFn, 'https://log.concept2.com', () => clock);
    const deps = { store, sources, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => clock, sleep: async () => {} };

    expect((await syncConcept2User(deps, uid)).outcome).toBe('ok');
    phase = 'routine';
    clock += 3 * 3_600_000;
    const r2 = await syncConcept2User(deps, uid);
    expect(r2.outcome).toBe('ok');
    expect(r2.removed).toBe(0);
    const list = await getWorkouts({ uid, tz: 'Europe/London', meta, data, now: () => clock }, { start_date: '2026-12-01', end_date: '2026-12-15', activity: 'rowing' });
    expect((list.workouts as { id: string }[]).map((w) => w.id)).toEqual(['concept2:801', 'concept2:802']);
  });
});
