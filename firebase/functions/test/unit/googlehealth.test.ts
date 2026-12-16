import { describe, expect, it } from 'vitest';
import type { Crypter } from '../../src/finalsurge/crypto.js';
import { GoogleHealthClient, type GhDataPoint } from '../../src/googlehealth/client.js';
import { ALL_SCOPES, SCOPES, disconnectGoogleHealth, googleHealthCallback, googleHealthConnectResult, googleHealthOfferedTo, googleHealthStatus, startGoogleHealthConnect } from '../../src/googlehealth/connect.js';
import { buildDays, durationSec, localDay, mapExercise } from '../../src/googlehealth/map.js';
import type { GoogleHealthAttemptStatus, GoogleHealthConnectAttempt, GoogleHealthConnection, GoogleHealthStore, GoogleHealthSyncGuard } from '../../src/googlehealth/store.js';
import { revokeGoogleHealthToken, syncGoogleHealthUser } from '../../src/googlehealth/sync.js';
import { getDailyContext } from '../../src/query/health.js';
import { getWorkouts } from '../../src/query/workouts.js';
import { deps, makeEnv } from '../helpers/memory.js';

class FakeCrypter implements Crypter {
  async encrypt(uid: string, plaintext: string) { return `enc:${uid}:${plaintext}`; }
  async decrypt(uid: string, ciphertext: string) {
    const prefix = `enc:${uid}:`;
    if (!ciphertext.startsWith(prefix)) throw new Error('wrong_uid');
    return ciphertext.slice(prefix.length);
  }
}

class MemoryGoogleHealthStore implements GoogleHealthStore {
  conns = new Map<string, GoogleHealthConnection>();
  attempts = new Map<string, GoogleHealthConnectAttempt>();
  generations = new Map<string, number>();
  deleting = new Set<string>();
  onConnVersion?: (uid: string, v: number) => void;

  async getConnection(uid: string) { return this.conns.get(uid) ?? null; }
  async createAttempt(h: string, a: GoogleHealthConnectAttempt) { this.attempts.set(h, { ...a }); }
  async takeAttempt(h: string, now: number) {
    const a = this.attempts.get(h);
    if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
    a.status = 'used';
    return { ...a };
  }
  async finishAttempt(h: string, status: GoogleHealthAttemptStatus, error: string | null) {
    const a = this.attempts.get(h);
    if (a) { a.status = status; a.error = error; }
  }
  async getAttempt(h: string) { return this.attempts.get(h) ?? null; }
  async connect(uid: string, init: { tokens: string; scope: string[] }, now: number) {
    if (this.deleting.has(uid)) return null;
    const prevVersion = this.conns.get(uid)?.connVersion ?? 0;
    const connVersion = prevVersion + 1;
    const generation = this.generations.get(uid) ?? 1;
    this.conns.set(uid, {
      provider: 'googlehealth', connVersion, tokens: init.tokens, scope: init.scope,
      status: 'syncing', errorCode: null, connectedAt: now, lastSyncAt: null, lastAttemptAt: null,
      lastFullReconcileAt: null, initialDone: false, notBefore: 0, failures: 0, leaseUntil: 0,
      workouts: 0, days: 0, knownIds: {},
    });
    this.onConnVersion?.(uid, connVersion);
    return { guard: { uid, generation, connVersion }, prevVersion };
  }
  async beginDisconnect(uid: string, now: number) {
    const prev = this.conns.get(uid);
    if (!prev) return null;
    const oldVersion = prev.connVersion;
    const disconnectVersion = oldVersion + 1;
    const tokens = prev.tokens;
    this.conns.set(uid, { ...prev, connVersion: disconnectVersion, tokens: null, status: 'disconnecting', leaseUntil: now + 600_000 });
    this.onConnVersion?.(uid, disconnectVersion);
    return { oldVersion, disconnectVersion, tokens };
  }
  async finishDisconnect(uid: string, disconnectVersion: number) {
    const cur = this.conns.get(uid);
    if (cur && cur.connVersion === disconnectVersion && cur.status === 'disconnecting') {
      this.conns.set(uid, {
        provider: 'googlehealth', connVersion: disconnectVersion, tokens: null, scope: [], status: 'disconnected',
        errorCode: null, connectedAt: 0, lastSyncAt: null, lastAttemptAt: null, lastFullReconcileAt: null,
        initialDone: false, notBefore: Number.MAX_SAFE_INTEGER, failures: 0, leaseUntil: 0, workouts: 0, days: 0, knownIds: {},
      });
    }
  }
  async lease(uid: string, now: number, ms: number) {
    if (this.deleting.has(uid)) return null;
    const c = this.conns.get(uid);
    if (!c || c.sample || !c.tokens || c.status === 'disconnecting' || c.status === 'disconnected' || c.status === 'needs_reconnect' || c.leaseUntil > now) return null;
    c.leaseUntil = now + ms;
    c.lastAttemptAt = now;
    return { guard: { uid, generation: this.generations.get(uid) ?? 1, connVersion: c.connVersion }, conn: { ...c } };
  }
  async update(g: GoogleHealthSyncGuard, patch: Partial<GoogleHealthConnection>) {
    if (this.deleting.has(g.uid) || (this.generations.get(g.uid) ?? 1) !== g.generation) return false;
    const c = this.conns.get(g.uid);
    if (!c || c.connVersion !== g.connVersion || c.status === 'disconnecting' || c.status === 'disconnected') return false;
    this.conns.set(g.uid, { ...c, ...patch });
    return true;
  }
  async dueConnections(now: number, limit: number) {
    return [...this.conns.entries()]
      .filter(([, c]) => !c.sample && !!c.tokens && c.leaseUntil <= now && c.notBefore <= now && ['ok', 'syncing', 'error'].includes(c.status))
      .slice(0, limit)
      .map(([uid]) => uid);
  }
}


const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const cfg = { clientId: 'cid', clientSecret: 'secret', redirectUri: 'https://krok.example/connect/googlehealth/callback' };
const civil = (y: number, m: number, d: number) => ({ date: { year: y, month: m, day: d } });

const RUN: GhDataPoint = {
  name: 'users/me/dataTypes/exercise/dataPoints/ex1',
  dataSource: { device: { manufacturer: 'Google', displayName: 'Pixel Watch 3' } },
  exercise: {
    interval: { startTime: '2026-12-14T07:00:00Z', endTime: '2026-12-14T07:50:00Z', startUtcOffset: '3600s', endUtcOffset: '3600s' },
    exerciseType: 'RUNNING', displayName: 'Morning run', activeDuration: '2820s',
    metricsSummary: { caloriesKcal: 512.4, distanceMillimeters: '10020000', steps: '8100', averageHeartRateBeatsPerMinute: 151, elevationGainMillimeters: 42000 },
  },
};
const WALK: GhDataPoint = {
  name: 'users/me/dataTypes/exercise/dataPoints/ex2',
  exercise: { interval: { startTime: '2026-12-13T16:00:00Z', endTime: '2026-12-13T16:30:00Z' }, exerciseType: 'WALKING', activeDuration: '1800s', metricsSummary: {} },
};
const NIGHT: GhDataPoint = {
  name: 'users/me/dataTypes/sleep/dataPoints/s1',
  sleep: {
    interval: { startTime: '2026-12-13T22:30:00Z', endTime: '2026-12-14T06:30:00Z', endUtcOffset: '3600s' },
    metadata: { mainSleep: true },
    summary: { minutesAsleep: '440', minutesAwake: '40', stagesSummary: [{ type: 'LIGHT', minutes: '250' }, { type: 'DEEP', minutes: '90' }, { type: 'REM', minutes: '100' }, { type: 'AWAKE', minutes: '40' }] },
  },
};
const NAP: GhDataPoint = {
  name: 'users/me/dataTypes/sleep/dataPoints/s2',
  sleep: { interval: { startTime: '2026-12-14T13:00:00Z', endTime: '2026-12-14T13:30:00Z', endUtcOffset: '3600s' }, metadata: { mainSleep: false }, summary: { minutesAsleep: '25' } },
};
const RHR: GhDataPoint = { name: 'r1', dailyRestingHeartRate: { date: civil(2026, 12, 14), beatsPerMinute: '52' } };
const HRV: GhDataPoint = { name: 'h1', dailyHeartRateVariability: { date: civil(2026, 12, 14), averageHeartRateVariabilityMilliseconds: 48.27 } };
const SPO2: GhDataPoint = { name: 'o1', dailyOxygenSaturation: { date: civil(2026, 12, 14), averagePercentage: 96.4, lowerBoundPercentage: 93, upperBoundPercentage: 99 } };
const W1: GhDataPoint = { name: 'w1', weight: { weightGrams: 72800, sampleTime: { physicalTime: '2026-12-14T06:40:00Z', civilTime: civil(2026, 12, 14) } } };
const W2: GhDataPoint = { name: 'w2', weight: { weightGrams: 72500, sampleTime: { physicalTime: '2026-12-14T19:00:00Z', civilTime: civil(2026, 12, 14) } } };

describe('google health mapping', () => {
  it('maps exercise with units and never treats Google calories as active energy', () => {
    const w = mapExercise(RUN)!;
    expect(w).toMatchObject({
      providerId: 'ex1', s: Date.parse('2026-12-14T07:00:00Z'), e: Date.parse('2026-12-14T07:50:00Z'),
      actName: 'Running', sport: 'Morning run', dur: 2820, dist: 10020, en: null, hrAvg: 151, device: 'Google Pixel Watch 3',
    });
    expect(w.metrics).toEqual({ calories_kcal: 512.4, steps: 8100, elevation_gain_m: 42 });
    expect(mapExercise({ name: 'x', exercise: { interval: { startTime: 'bad' } } })).toBeNull();
    expect(mapExercise({ exercise: RUN.exercise })).toBeNull();
  });

  it('builds complete days: HRV as hrvRmssd, main sleep by the morning it ends, latest weight, steps', () => {
    const days = buildDays({ sleep: [NAP, NIGHT], restingHr: [RHR], hrv: [HRV], spo2: [SPO2], weight: [W1, W2], steps: [{ day: '2026-12-14', steps: 10420 }] });
    expect(days).toEqual([{ day: '2026-12-14', m: {
      steps: 10420, restingHr: 52, hrvRmssd: 48.3, spo2Avg: 96.4, googlehealth_spo2_low_pct: 93, googlehealth_spo2_high_pct: 99, bodyMassKg: 72.5,
      sleepAsleepMin: 440, sleepAwakeMin: 40, sleepInBedMin: 480, sleepCoreMin: 250, sleepDeepMin: 90, sleepRemMin: 100,
    } }]);
    expect(days[0]!.m.hrv).toBeUndefined();
  });

  it('parses durations and offsets', () => {
    expect(durationSec('12.5s')).toBe(12.5);
    expect(durationSec('abc')).toBeNull();
    expect(localDay(Date.parse('2026-12-14T23:30:00Z'), '3600s')).toBe('2026-12-15');
    expect(localDay(Date.parse('2026-12-14T02:00:00Z'), '-18000s')).toBe('2026-12-13');
  });
});

describe('google health connect', () => {
  it('is never offered to the reviewer or the synthetic monitor', () => {
    expect(googleHealthOfferedTo('synthetic-1', true, '')).toBe(false);
    expect(googleHealthOfferedTo('someone', false, '')).toBe(false);
    expect(googleHealthOfferedTo('someone', true, '')).toBe(true);
  });

  it('runs the PKCE flow, keeps only granted scopes, refuses unlinked accounts and replayed state', async () => {
    const store = new MemoryGoogleHealthStore();
    const crypter = new FakeCrypter();
    let n = 0;
    const start = await startGoogleHealthConnect({ store, config: cfg, hit: async () => true, now: () => 1000, random: (k) => Buffer.alloc(k, ++n) }, 'u1', true);
    const url = new URL(start.authorizeUrl);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')!.split(' ').sort()).toEqual([...ALL_SCOPES].sort());
    const state = url.searchParams.get('state')!;

    const calls: string[] = [];
    let linked = true;
    const client = new GoogleHealthClient(async (u, init) => {
      const s = String(u);
      calls.push(s);
      if (s.includes('/token')) {
        expect(String(init?.body)).toContain('code_verifier=');
        return jsonRes({ access_token: 'at', refresh_token: 'rt', expires_in: 3600, scope: `${SCOPES.activity} ${SCOPES.sleep} openid` });
      }
      if (s.includes('/revoke')) return jsonRes({});
      if (s.endsWith('/users/me/identity')) return linked ? jsonRes({ healthUserId: 'x' }) : jsonRes({ error: { status: 'FAILED_PRECONDITION', details: [{ reason: 'ACCOUNT_NOT_LINKED' }] } }, 400);
      return jsonRes({}, 404);
    });
    const queued: string[] = [];
    const cb = { store, crypter, client, config: cfg, enqueueSync: async (u: string) => { queued.push(u); }, now: () => 2000 };
    expect(await googleHealthCallback(cb, { state, code: 'c1' })).toBe('krok-connect://googlehealth?status=ok');
    expect(queued).toEqual(['u1']);
    const st = await googleHealthStatus(store, 'u1', true);
    expect(st).toMatchObject({ connected: true, granted: ['activity', 'sleep'] });
    expect(JSON.stringify(store.conns.get('u1'))).not.toContain('"rt"');
    // Replayed state is refused.
    expect(await googleHealthCallback(cb, { state, code: 'c1' })).toBe('krok-connect://googlehealth?status=error');
    const r = await googleHealthConnectResult(store, 'u1', { attempt: start.attempt }, true);
    expect(r.status).toBe('ok');

    // A Google account without Google Health linked: revoked, reported as not_linked.
    linked = false;
    const start2 = await startGoogleHealthConnect({ store, config: cfg, hit: async () => true, now: () => 3000, random: (k) => Buffer.alloc(k, ++n) }, 'u2', true);
    const state2 = new URL(start2.authorizeUrl).searchParams.get('state')!;
    expect(await googleHealthCallback({ ...cb, now: () => 3001 }, { state: state2, code: 'c2' })).toBe('krok-connect://googlehealth?status=error');
    expect((await googleHealthConnectResult(store, 'u2', { attempt: start2.attempt }, true)).error).toBe('not_linked');
    expect(calls.some((c) => c.includes('/revoke'))).toBe(true);
    expect(store.conns.has('u2')).toBe(false);

    // Declined at Google.
    const start3 = await startGoogleHealthConnect({ store, config: cfg, hit: async () => true, now: () => 4000, random: (k) => Buffer.alloc(k, ++n) }, 'u3', true);
    const state3 = new URL(start3.authorizeUrl).searchParams.get('state')!;
    expect(await googleHealthCallback({ ...cb, now: () => 4001 }, { state: state3, error: 'access_denied' })).toBe('krok-connect://googlehealth?status=denied');
  });

  it('refuses a grant with none of the Google Health scopes', async () => {
    const store = new MemoryGoogleHealthStore();
    const start = await startGoogleHealthConnect({ store, config: cfg, hit: async () => true, now: () => 1000 }, 'u1', true);
    const state = new URL(start.authorizeUrl).searchParams.get('state')!;
    let revoked = false;
    const client = new GoogleHealthClient(async (u) => {
      if (String(u).includes('/revoke')) { revoked = true; return jsonRes({}); }
      return jsonRes({ access_token: 'at', refresh_token: 'rt', expires_in: 3600, scope: 'openid' });
    });
    expect(await googleHealthCallback({ store, crypter: new FakeCrypter(), client, config: cfg, enqueueSync: async () => undefined, now: () => 2000 }, { state, code: 'c' })).toBe('krok-connect://googlehealth?status=error');
    expect(revoked).toBe(true);
    expect((await googleHealthConnectResult(store, 'u1', { attempt: start.attempt }, true)).error).toBe('no_scope');
  });
});

describe('google health sync', () => {
  function fakeGoogle(state: { exercises: GhDataPoint[]; sleep: GhDataPoint[]; weight: GhDataPoint[]; refreshed?: boolean; fail401?: boolean }) {
    const filters: string[] = [];
    const client = new GoogleHealthClient(async (u, init) => {
      const url = new URL(String(u));
      if (url.href.includes('oauth2.googleapis.com/token')) { state.refreshed = true; return jsonRes({ access_token: 'at-2', expires_in: 3600 }); }
      if (url.href.includes('oauth2.googleapis.com/revoke')) return jsonRes({});
      if (state.fail401) return jsonRes({ error: { code: 401 } }, 401);
      if (url.pathname.endsWith('dataPoints:dailyRollUp')) {
        const body = JSON.parse(String(init?.body)) as { range: { start: { date: { year: number; month: number; day: number } } } };
        expect(body.range.start.date.year).toBeGreaterThan(2000);
        return jsonRes({ rollupDataPoints: [{ civilStartTime: civil(2026, 12, 14), steps: { countSum: '10420' } }] });
      }
      const type = url.pathname.split('/dataTypes/')[1]!.split('/')[0]!;
      filters.push(url.searchParams.get('filter') ?? '');
      if (type === 'exercise') {
        // Two pages to exercise pagination.
        if (!url.searchParams.get('pageToken')) return jsonRes({ dataPoints: state.exercises.slice(0, 1), nextPageToken: state.exercises.length > 1 ? 'p2' : '' });
        return jsonRes({ dataPoints: state.exercises.slice(1) });
      }
      const pts: Record<string, GhDataPoint[]> = {
        sleep: state.sleep, weight: state.weight, 'daily-resting-heart-rate': [RHR], 'daily-heart-rate-variability': [HRV], 'daily-oxygen-saturation': [SPO2],
      };
      return jsonRes({ dataPoints: pts[type] ?? [] });
    });
    return { client, filters };
  }

  it('imports exercise and days, serves them source-labelled, removes deletions and purges on disconnect', async () => {
    const now = Date.parse('2026-12-15T12:00:00Z');
    const env = makeEnv(now);
    const store = new MemoryGoogleHealthStore();
    store.generations.set(env.uid, 1);
    store.onConnVersion = (uid, v) => { env.meta.connections.set(`${uid}/googlehealth`, v); };
    const crypter = new FakeCrypter();
    const sources = { meta: env.meta, data: env.data, now: () => env.now };
    await store.connect(env.uid, { tokens: await crypter.encrypt(env.uid, JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: now + 60_000 })), scope: [...ALL_SCOPES] }, now);

    const g = { exercises: [RUN, WALK], sleep: [NIGHT, NAP], weight: [W1, W2] } as Parameters<typeof fakeGoogle>[0];
    const { client, filters } = fakeGoogle(g);
    expect(await syncGoogleHealthUser({ store, sources, crypter, client, config: cfg, now: () => env.now }, env.uid)).toBe('ok');
    expect(g.refreshed).toBe(true);
    expect(filters.some((f) => f.startsWith('exercise.interval.civil_start_time >= "2024-12-15"'))).toBe(true);
    const conn = store.conns.get(env.uid)!;
    expect(conn).toMatchObject({ status: 'ok', workouts: 2, days: 1, knownDays: ['2026-12-14'] });

    const q = deps(env);
    const listed = await getWorkouts(q, { start_date: '2026-12-13', end_date: '2026-12-14', timezone: 'UTC' });
    expect((listed.workouts as Record<string, unknown>[]).map((w) => [w.id, w.source, w.source_kind])).toEqual([
      ['googlehealth:ex2', 'Google Health', 'service'], ['googlehealth:ex1', 'Google Health', 'service'],
    ]);
    const daily = await getDailyContext(q, { start_date: '2026-12-13', end_date: '2026-12-15', timezone: 'UTC' });
    const gh = daily.other_sources!.find((s) => s.source === 'Google Health')!;
    const d14 = gh.days!.find((d) => d.date === '2026-12-14') as Record<string, unknown>;
    expect(d14).toMatchObject({ steps: 10420, restingHr: 52, hrvRmssd: 48.3, bodyMassKg: 72.5, sleepAsleepMin: 440 });

    // Routine sync: the walk and the weigh-ins were deleted at Google.
    env.now = now + 3 * 3_600_000;
    store.conns.get(env.uid)!.notBefore = 0;
    g.exercises = [RUN];
    g.weight = [];
    expect(await syncGoogleHealthUser({ store, sources, crypter, client, config: cfg, now: () => env.now }, env.uid)).toBe('ok');
    const after = await getWorkouts(q, { start_date: '2026-12-13', end_date: '2026-12-14', timezone: 'UTC' });
    expect((after.workouts as Record<string, unknown>[]).map((w) => w.id)).toEqual(['googlehealth:ex1']);
    const daily2 = await getDailyContext(q, { start_date: '2026-12-14', end_date: '2026-12-14', timezone: 'UTC' });
    const d14b = daily2.other_sources!.find((s) => s.source === 'Google Health')!.days![0] as Record<string, unknown>;
    expect(d14b.bodyMassKg).toBeUndefined();
    expect(d14b.restingHr).toBe(52);

    // Disconnect: everything from Google Health is gone and the revoke is queued.
    const revokes: string[] = [];
    await disconnectGoogleHealth({ store, sources, enqueueRevokeToken: async (_u, t) => { revokes.push(t); } }, env.uid);
    expect(revokes).toHaveLength(1);
    const gone = await getWorkouts(q, { start_date: '2026-12-13', end_date: '2026-12-14', timezone: 'UTC' });
    expect(gone.workouts).toHaveLength(0);
    expect(await revokeGoogleHealthToken({ crypter, client }, env.uid, revokes[0]!, false)).toBe('done');
  });

  it('reads only granted data types and marks needs_reconnect when Google refuses the token', async () => {
    const now = Date.parse('2026-12-15T12:00:00Z');
    const env = makeEnv(now);
    const store = new MemoryGoogleHealthStore();
    store.generations.set(env.uid, 1);
    store.onConnVersion = (uid, v) => { env.meta.connections.set(`${uid}/googlehealth`, v); };
    const crypter = new FakeCrypter();
    const sources = { meta: env.meta, data: env.data, now: () => env.now };
    await store.connect(env.uid, { tokens: await crypter.encrypt(env.uid, JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: now + 3_600_000 })), scope: [SCOPES.sleep] }, now);
    const g = { exercises: [RUN], sleep: [NIGHT], weight: [W1] } as Parameters<typeof fakeGoogle>[0];
    const { client, filters } = fakeGoogle(g);
    expect(await syncGoogleHealthUser({ store, sources, crypter, client, config: cfg, now: () => env.now }, env.uid)).toBe('ok');
    expect(filters.every((f) => f.startsWith('sleep.'))).toBe(true);
    expect(store.conns.get(env.uid)!.workouts).toBe(0);

    env.now = now + 3 * 3_600_000;
    store.conns.get(env.uid)!.notBefore = 0;
    g.fail401 = true;
    expect(await syncGoogleHealthUser({ store, sources, crypter, client, config: cfg, now: () => env.now }, env.uid)).toBe('needs_reconnect');
    expect(store.conns.get(env.uid)!.status).toBe('needs_reconnect');
  });

  it('writes nothing when a listing does not finish', async () => {
    const now = Date.parse('2026-12-15T12:00:00Z');
    const env = makeEnv(now);
    const store = new MemoryGoogleHealthStore();
    store.generations.set(env.uid, 1);
    store.onConnVersion = (uid, v) => { env.meta.connections.set(`${uid}/googlehealth`, v); };
    const crypter = new FakeCrypter();
    await store.connect(env.uid, { tokens: await crypter.encrypt(env.uid, JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: now + 3_600_000 })), scope: [SCOPES.sleep] }, now);
    let page = 0;
    const client = new GoogleHealthClient(async () => jsonRes({ dataPoints: [NIGHT], nextPageToken: `p${++page}` }));
    expect(await syncGoogleHealthUser({ store, sources: { meta: env.meta, data: env.data, now: () => env.now }, crypter, client, config: cfg, now: () => env.now }, env.uid)).toBe('error');
    expect(store.conns.get(env.uid)).toMatchObject({ status: 'error', errorCode: 'changed', days: 0 });
    const daily = await getDailyContext(deps(env), { start_date: '2026-12-14', end_date: '2026-12-14', timezone: 'UTC' });
    expect(daily.other_sources ?? []).toHaveLength(0);
  });
});

describe('google health review fixes', () => {
  async function setup(scope: string[], expiresIn: number) {
    const now = Date.parse('2026-12-15T12:00:00Z');
    const env = makeEnv(now);
    const store = new MemoryGoogleHealthStore();
    store.generations.set(env.uid, 1);
    store.onConnVersion = (uid, v) => { env.meta.connections.set(`${uid}/googlehealth`, v); };
    const crypter = new FakeCrypter();
    await store.connect(env.uid, { tokens: await crypter.encrypt(env.uid, JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: now + expiresIn })), scope }, now);
    return { now, env, store, crypter, sources: { meta: env.meta, data: env.data, now: () => env.now } };
  }

  it('a missing client secret or a refused KROK client is retried later, never "connect again"', async () => {
    const { env, store, crypter, sources } = await setup([SCOPES.sleep], 60_000);
    const client = new GoogleHealthClient(async () => jsonRes({ error: 'invalid_client' }, 401));
    expect(await syncGoogleHealthUser({ store, sources, crypter, client, config: { ...cfg, clientSecret: '' }, now: () => env.now }, env.uid)).toBe('error');
    expect(store.conns.get(env.uid)!.status).toBe('error');
    store.conns.get(env.uid)!.notBefore = 0;
    expect(await syncGoogleHealthUser({ store, sources, crypter, client, config: cfg, now: () => env.now }, env.uid)).toBe('error');
    expect(store.conns.get(env.uid)).toMatchObject({ status: 'error', errorCode: 'server' });
  });

  it('a project-side 403 is KROK\'s problem; a refused permission parks the connection until reconnect', async () => {
    const { env, store, crypter, sources } = await setup([SCOPES.sleep], 3_600_000);
    let body: unknown = { error: { status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] } };
    const client = new GoogleHealthClient(async () => jsonRes(body, 403));
    expect(await syncGoogleHealthUser({ store, sources, crypter, client, config: cfg, now: () => env.now }, env.uid)).toBe('error');
    expect(store.conns.get(env.uid)!.errorCode).toBe('server');
    store.conns.get(env.uid)!.notBefore = 0;
    body = { error: { status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } };
    expect(await syncGoogleHealthUser({ store, sources, crypter, client, config: cfg, now: () => env.now }, env.uid)).toBe('needs_reconnect');
    expect(store.conns.get(env.uid)!.notBefore).toBe(Number.MAX_SAFE_INTEGER);
    expect(await store.dueConnections(env.now, 10)).toEqual([]);
  });

  it('lists a two-year history in 90-day windows so busy accounts never hit the page limit', async () => {
    const { env, store, crypter, sources } = await setup([SCOPES.activity], 3_600_000);
    const windows: string[] = [];
    const client = new GoogleHealthClient(async (u) => {
      const url = new URL(String(u));
      if (url.pathname.endsWith(':dailyRollUp')) return jsonRes({ rollupDataPoints: [] });
      windows.push(url.searchParams.get('filter')!);
      // 50 pages of 25 per window: more than one undivided listing of 60 pages could hold over two years.
      const page = Number(url.searchParams.get('pageToken') ?? 0);
      return jsonRes({ dataPoints: [], nextPageToken: page < 49 ? String(page + 1) : '' });
    });
    expect(await syncGoogleHealthUser({ store, sources, crypter, client, config: cfg, now: () => env.now }, env.uid)).toBe('ok');
    const distinct = new Set(windows);
    expect(distinct.size).toBe(9);
    expect([...distinct][0]).toBe('exercise.interval.civil_start_time >= "2024-12-15" AND exercise.interval.civil_start_time < "2025-03-15"');
  });

  it('never stores a nap as the night, and days without steps get no 0', () => {
    const napOnly = buildDays({ sleep: [{ ...NAP, sleep: { ...(NAP.sleep as object), metadata: {} } }], restingHr: [], hrv: [], spo2: [], weight: [], steps: [] });
    expect(napOnly).toEqual([]);
    const longNoFlag: GhDataPoint = { name: 's3', sleep: { interval: { startTime: '2026-12-13T23:00:00Z', endTime: '2026-12-14T06:00:00Z' }, summary: { minutesAsleep: '400' } } };
    expect(buildDays({ sleep: [longNoFlag, NAP], restingHr: [], hrv: [], spo2: [], weight: [], steps: [] })[0]!.m.sleepAsleepMin).toBe(400);
    expect(buildDays({ sleep: [], restingHr: [], hrv: [], spo2: [], weight: [], steps: [{ day: '2026-12-14', steps: 0 }] })).toEqual([]);
  });
});

