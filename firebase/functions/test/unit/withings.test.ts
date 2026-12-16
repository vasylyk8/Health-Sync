import { describe, expect, it } from 'vitest';
import {
  ALLOWED_MEASTYPES,
  WithingsClient,
  WithingsError,
  signWithings,
  type WithingsActivity,
  type WithingsMeasureGroup,
  type WithingsSleepSummary,
  type WithingsWorkout,
} from '../../src/withings/client.js';
import {
  SCOPE,
  disconnectWithings,
  startWithingsConnect,
  withingsBeforeDelete,
  withingsCallback,
  withingsConnectResult,
  withingsOfferedTo,
  withingsStatus,
} from '../../src/withings/connect.js';
import { buildWithingsDays, mapWithingsCategory, mapWithingsWorkout } from '../../src/withings/map.js';
import type {
  WithingsAttemptStatus,
  WithingsConnectAttempt,
  WithingsConnection,
  WithingsStore,
} from '../../src/withings/store.js';
import { WT_SYNC, revokeWithingsToken, revokeWithingsUser, syncWithingsUser } from '../../src/withings/sync.js';
import type { Crypter } from '../../src/finalsurge/crypto.js';
import type { SyncGuard } from '../../src/finalsurge/store.js';
import { getDailyContext } from '../../src/query/health.js';
import { getWorkouts } from '../../src/query/workouts.js';
import { extType, type SourceStoreDeps } from '../../src/sources/store.js';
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

class MemWithingsStore implements WithingsStore {
  conns = new Map<string, WithingsConnection>();
  attempts = new Map<string, WithingsConnectAttempt>();
  generation = 1;
  deleting = false;
  constructor(private readonly meta?: Env['meta']) {}

  private syncMeta(uid: string, version: number | null) {
    if (!this.meta) return;
    if (version === null) this.meta.connections.delete(`${uid}/withings`);
    else this.meta.connections.set(`${uid}/withings`, version);
  }

  async getConnection(uid: string) { return this.conns.get(uid) ?? null; }
  async createAttempt(h: string, a: WithingsConnectAttempt) { this.attempts.set(h, { ...a }); }
  async takeAttempt(h: string, now: number) {
    const a = this.attempts.get(h);
    if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
    a.status = 'used';
    return { ...a };
  }
  async finishAttempt(h: string, status: WithingsAttemptStatus, error: string | null) {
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
      provider: 'withings', connVersion, tokens: init.tokens, scope: init.scope, status: 'syncing', errorCode: null,
      connectedAt: now, lastSyncAt: null, lastAttemptAt: null, lastFullReconcileAt: null, initialDone: false,
      notBefore: 0, failures: 0, leaseUntil: 0, workouts: 0, days: 0, knownWorkoutIds: {},
    });
    if (this.meta && !this.meta.users.has(uid)) {
      this.meta.users.set(uid, { generation: this.generation, deleting: false, createdAt: 0, lastVisibleAt: null, tz: 'UTC', connections: {}, links: {} });
    }
    this.syncMeta(uid, connVersion);
    return { guard: { uid, generation: this.generation, connVersion }, prevVersion };
  }

  async beginDisconnect(uid: string, now: number) {
    const c = this.conns.get(uid);
    if (!c || c.status === 'disconnected') return null;
    const oldVersion = c.connVersion;
    const disconnectVersion = oldVersion + 1;
    const hasTokens = typeof c.tokens === 'string' && c.tokens.length > 0 && !c.sample;
    this.conns.set(uid, {
      ...c,
      status: 'disconnecting',
      connVersion: disconnectVersion,
      tokens: hasTokens ? c.tokens : null,
      knownWorkoutIds: {},
      workouts: 0,
      days: 0,
      notBefore: now,
      leaseUntil: 0,
      revokeAttempts: 0,
    });
    this.syncMeta(uid, disconnectVersion);
    return { oldVersion, disconnectVersion, hasTokens };
  }

  async finishDisconnect(uid: string, disconnectVersion: number) {
    const c = this.conns.get(uid);
    if (c && c.status === 'disconnecting' && c.connVersion === disconnectVersion) {
      this.conns.set(uid, {
        ...c,
        status: 'disconnected',
        tokens: null,
        knownWorkoutIds: {},
        workouts: 0,
        days: 0,
        leaseUntil: 0,
        notBefore: Number.MAX_SAFE_INTEGER,
      });
    }
  }

  async lease(uid: string, now: number, ms: number) {
    const c = this.conns.get(uid);
    if (this.deleting || !c || c.leaseUntil > now) return null;
    c.leaseUntil = now + ms;
    return { guard: { uid, generation: this.generation, connVersion: c.connVersion }, conn: { ...c } };
  }

  async update(g: SyncGuard, patch: Partial<WithingsConnection>) {
    const c = this.conns.get(g.uid);
    if (this.deleting || this.generation !== g.generation || !c || c.connVersion !== g.connVersion) return false;
    this.conns.set(g.uid, { ...c, ...patch });
    return true;
  }

  async dueConnections(now: number, limit: number) {
    const out: string[] = [];
    for (const [uid, c] of this.conns) {
      if (c.notBefore <= now && c.status !== 'reconnect' && c.status !== 'disconnecting' && c.status !== 'disconnected' && !c.sample && c.leaseUntil <= now) {
        out.push(uid);
        if (out.length >= limit) break;
      }
    }
    return out;
  }
}

const jsonRes = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const sampleMeasureGroup = (overrides: Partial<WithingsMeasureGroup> = {}): WithingsMeasureGroup => ({
  grpid: 1001,
  date: Math.floor(Date.parse('2026-12-14T07:30:00Z') / 1000),
  category: 1,
  timezone: 'Europe/Paris',
  measures: [
    { type: 1, value: 72450, unit: -3 },  // 72.45 kg
    { type: 6, value: 164, unit: -1 },    // 16.4 %
    { type: 5, value: 60570, unit: -3 },  // 60.57 kg
    { type: 76, value: 57400, unit: -3 }, // 57.4 kg muscle
    { type: 88, value: 3170, unit: -3 },  // 3.17 kg bone
    { type: 77, value: 44200, unit: -3 }, // 44.2 kg hydration
    { type: 170, value: 4, unit: 0 },     // 4 visceral fat
    { type: 91, value: 68, unit: -1 },    // 6.8 m/s PWV
    { type: 54, value: 98, unit: 0 },     // 98 % SpO2
    { type: 71, value: 367, unit: -1 },   // 36.7 C body temp
    { type: 123, value: 51, unit: 0 },    // 51 VO2max
    // Prohibited types that must be strictly dropped even if ever returned:
    { type: 9, value: 78, unit: 0 },      // Diastolic BP
    { type: 10, value: 122, unit: 0 },    // Systolic BP
    { type: 135, value: 90, unit: 0 },    // QRS (ECG)
    { type: 139, value: 0, unit: 0 },     // AFib
    { type: 182, value: 95, unit: 0 },    // Blood glucose
  ],
  ...overrides,
});

const sampleActivity = (overrides: Partial<WithingsActivity> = {}): WithingsActivity => ({
  date: '2026-12-14',
  timezone: 'Europe/Paris',
  steps: 10420,
  distance: 7850.4,
  elevation: 45,
  active: 2700, // 45 min
  calories: 412.5,
  totalcalories: 2180.0,
  hr_average: 68,
  hr_min: 49,
  hr_max: 142,
  ...overrides,
});

const sampleSleep = (overrides: Partial<WithingsSleepSummary> = {}): WithingsSleepSummary => ({
  id: 501,
  date: '2026-12-14',
  timezone: 'Europe/Paris',
  startdate: Math.floor(Date.parse('2026-12-13T23:00:00Z') / 1000),
  enddate: Math.floor(Date.parse('2026-12-14T06:45:00Z') / 1000),
  data: {
    total_sleep_time: 26400,    // 440 min
    total_timeinbed: 27900,     // 465 min
    lightsleepduration: 14400,  // 240 min
    deepsleepduration: 6000,    // 100 min
    remsleepduration: 6000,     // 100 min
    wakeupduration: 1500,       // 25 min
    rr_average: 14.5,
    rr_min: 12,
    rr_max: 17,
    sleep_score: 88,
    sleep_efficiency: 0.946,
    snoring: 420,               // 7 min
    breathing_disturbances_intensity: 2,
    hr_average: 54,
    hr_min: 48,
    hr_max: 66,
    sleep_latency: 600,         // 10 min
  },
  ...overrides,
});

const sampleWorkout = (overrides: Partial<WithingsWorkout> = {}): WithingsWorkout => ({
  id: 9001,
  category: 2, // Running
  timezone: 'Europe/Paris',
  startdate: Math.floor(Date.parse('2026-12-14T08:00:00Z') / 1000),
  enddate: Math.floor(Date.parse('2026-12-14T08:45:00Z') / 1000),
  date: '2026-12-14',
  data: {
    effduration: 2640,
    distance: 8420,
    calories: 590,
    hr_average: 154,
    hr_max: 174,
    hr_min: 118,
    hr_zone_0: 120,
    hr_zone_1: 600,
    hr_zone_2: 1500,
    hr_zone_3: 420,
    steps: 7200,
    elevation: 84,
  },
  ...overrides,
});

describe('Withings mappers', () => {
  it('maps allowlisted body, activity, and sleep metrics and strictly drops BP, ECG, and glucose', () => {
    const days = buildWithingsDays({
      measures: [
        sampleMeasureGroup(),
        // Objective (category=2) must be ignored
        sampleMeasureGroup({ grpid: 1002, category: 2, measures: [{ type: 1, value: 65000, unit: -3 }] }),
      ],
      activities: [sampleActivity()],
      sleeps: [sampleSleep()],
    });
    expect(days).toHaveLength(1);
    const m = days[0]!.m;
    expect(days[0]!.day).toBe('2026-12-14');
    // Body composition
    expect(m.bodyMassKg).toBe(72.45);
    expect(m.bodyFatPct).toBe(16.4);
    expect(m.leanMassKg).toBe(60.57);
    expect(m.withings_muscle_mass_kg).toBe(57.4);
    expect(m.withings_bone_mass_kg).toBe(3.17);
    expect(m.withings_hydration_kg).toBe(44.2);
    expect(m.withings_visceral_fat).toBe(4);
    expect(m.withings_pwv_mps).toBe(6.8);
    expect(m.spo2Avg).toBe(98);
    expect(m.bodyTempC).toBe(36.7);
    expect(m.vo2max).toBe(51);
    // Activity
    expect(m.steps).toBe(10420);
    expect(m.walkRunDistanceM).toBe(7850.4);
    expect(m.activeKcal).toBe(412.5);
    expect(m.withings_total_kcal).toBe(2180);
    expect(m.exerciseMin).toBe(45);
    expect(m.hrAvg).toBe(68);
    // Sleep
    expect(m.sleepAsleepMin).toBe(440);
    expect(m.sleepInBedMin).toBe(465);
    expect(m.sleepCoreMin).toBe(240);
    expect(m.sleepDeepMin).toBe(100);
    expect(m.sleepRemMin).toBe(100);
    expect(m.sleepAwakeMin).toBe(25);
    expect(m.respiratoryRate).toBe(14.5);
    expect(m.withings_sleep_score).toBe(88);
    expect(m.withings_sleep_efficiency_pct).toBe(94.6);
    expect(m.withings_snoring_min).toBe(7);
    expect(m.withings_sleep_latency_min).toBe(10);
    // Strictly no prohibited keys
    const keys = Object.keys(m).join(',');
    expect(keys).not.toMatch(/\bbp\b|blood|pressure|systolic|diastolic|ecg|afib|qrs|glucose/i);
  });

  it('keeps the longest sleep summary when multiple summaries share the same morning date', () => {
    const nap = sampleSleep({ id: 500, data: { total_sleep_time: 1800, sleep_score: 40 } });
    const main = sampleSleep({ id: 501, data: { total_sleep_time: 27000, sleep_score: 90 } });
    const days = buildWithingsDays({ measures: [], activities: [], sleeps: [main, nap] });
    expect(days[0]!.m.sleepAsleepMin).toBe(450);
    expect(days[0]!.m.withings_sleep_score).toBe(90);
  });

  it('maps Withings workouts and categories accurately', () => {
    const w = mapWithingsWorkout(sampleWorkout());
    expect(w).not.toBeNull();
    expect(w!.providerId).toBe('9001');
    expect(w!.actName).toBe('Running');
    expect(w!.sport).toBe('running');
    expect(w!.dur).toBe(2640);
    expect(w!.dist).toBe(8420);
    expect(w!.en).toBe(590);
    expect(w!.hrAvg).toBe(154);
    expect(w!.hrMax).toBe(174);
    expect(w!.tz).toBe('Europe/Paris');
    expect(w!.metrics?.steps).toBe(7200);
    expect(w!.metrics?.floors_climbed).toBe(84);
    expect(w!.metrics?.hr_zone_2_s).toBe(1500);

    expect(mapWithingsCategory(6)).toEqual({ actName: 'Cycling', sport: 'bicycling' });
    expect(mapWithingsCategory(16)).toEqual({ actName: 'Traditional Strength Training', sport: 'lift_weights' });
    expect(mapWithingsCategory(18)).toEqual({ actName: 'Elliptical', sport: 'elliptical' });
    expect(mapWithingsCategory(19)).toEqual({ actName: 'Pilates', sport: 'pilates' });
    expect(mapWithingsCategory(20)).toEqual({ actName: 'Basketball', sport: 'basketball' });
    expect(mapWithingsCategory(28)).toEqual({ actName: 'Yoga', sport: 'yoga' });
    expect(mapWithingsCategory(187)).toEqual({ actName: 'Rowing', sport: 'rowing' });
    expect(mapWithingsCategory(999)).toEqual({ actName: 'Other', sport: 'category_999' });
  });

  it('preserves zero-valued daily activity counters and maps elevation as flightsClimbed', () => {
    const days = buildWithingsDays({
      measures: [],
      activities: [sampleActivity({ steps: 0, distance: 0, calories: 0, totalcalories: 1650, elevation: 0, active: 0, hr_average: 0 })],
      sleeps: [],
    });
    expect(days).toHaveLength(1);
    expect(days[0]!.m.steps).toBe(0);
    expect(days[0]!.m.walkRunDistanceM).toBe(0);
    expect(days[0]!.m.activeKcal).toBe(0);
    expect(days[0]!.m.flightsClimbed).toBe(0);
    expect(days[0]!.m.exerciseMin).toBe(0);
    // Physiological HR = 0 is invalid and still dropped
    expect(days[0]!.m.hrAvg).toBeUndefined();
  });
});

describe('WithingsClient', () => {
  it('requests only allowlisted non-prohibited meastypes and parses Withings status errors', async () => {
    const forbidden = [9, 10, 135, 136, 137, 138, 139, 182];
    for (const id of forbidden) expect(ALLOWED_MEASTYPES).not.toContain(id);

    let capturedBody = '';
    const client = new WithingsClient(async (_url, init) => {
      capturedBody = String(init?.body ?? '');
      return jsonRes({ status: 0, body: { measuregrps: [sampleMeasureGroup()], more: 0, offset: 0 } });
    });
    const page = await client.getMeasures('tok', { startdate: 1000, enddate: 2000 });
    expect(page.items).toHaveLength(1);
    const params = new URLSearchParams(capturedBody);
    expect(params.get('action')).toBe('getmeas');
    expect(params.get('category')).toBe('1');
    const types = (params.get('meastypes') ?? '').split(',').map(Number);
    for (const id of forbidden) expect(types).not.toContain(id);

    // Rate limit status 601
    const rateClient = new WithingsClient(async () => jsonRes({ status: 601, error: 'Too Many Requests' }));
    await expect(rateClient.getMeasures('tok')).rejects.toMatchObject({ code: 'rate_limited' });

    // Unauthorized status 401
    const authClient = new WithingsClient(async () => jsonRes({ status: 401, error: 'invalid_token' }));
    await expect(authClient.getMeasures('tok')).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('signs getnonce and revoke requests with HMAC-SHA256', async () => {
    const calls: { url: string; body: URLSearchParams }[] = [];
    const client = new WithingsClient(async (url, init) => {
      const body = new URLSearchParams(String(init?.body ?? ''));
      calls.push({ url: String(url), body });
      if (body.get('action') === 'getnonce') return jsonRes({ status: 0, body: { nonce: 'nonce-abc' } });
      return jsonRes({ status: 0, body: {} });
    }, undefined, () => 1_700_000_000_000);

    await client.revokeUser({ clientId: 'cid', clientSecret: 'sec', userid: '42' });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.body.get('signature')).toBe(signWithings('sec', ['getnonce', 'cid', '1700000000']));
    expect(calls[1]!.body.get('action')).toBe('revoke');
    expect(calls[1]!.body.get('userid')).toBe('42');
    expect(calls[1]!.body.get('signature')).toBe(signWithings('sec', ['revoke', 'cid', 'nonce-abc']));
  });
});

describe('Withings OAuth, disconnect, and beforeDelete', () => {
  it('enforces feature flag, excludes reviewer and synthetic accounts, and skips user.info scope', async () => {
    expect(withingsOfferedTo('user-1', false, '')).toBe(false);
    expect(withingsOfferedTo('user-1', true, '')).toBe(true);
    expect(withingsOfferedTo('synthetic-monitor', true, '')).toBe(false);

    const store = new MemWithingsStore();
    const started = await startWithingsConnect({
      store,
      config: { clientId: 'cid', clientSecret: '', redirectUri: 'https://krok.app/connect/withings/callback' },
      hit: async () => true,
      now: () => NOW,
    }, 'u1', true);
    const url = new URL(started.authorizeUrl);
    expect(url.origin + url.pathname).toBe('https://account.withings.com/oauth2_user/authorize2');
    expect(url.searchParams.get('scope')).toBe(SCOPE);
    expect(url.searchParams.get('scope')).not.toContain('user.info');
  });

  it('completes OAuth callback once, rejects replay, and revokes on disconnect and account deletion', async () => {
    const env = makeEnv();
    const store = new MemWithingsStore(env.meta);
    const crypter = new FakeCrypter();
    const queued: string[] = [];
    const revoked: string[] = [];
    const client = new WithingsClient(async (_url, init) => {
      const body = new URLSearchParams(String(init?.body ?? ''));
      const action = body.get('action');
      if (action === 'requesttoken') {
        return jsonRes({
          status: 0,
          body: { userid: '98765', access_token: 'at-1', refresh_token: 'rt-1', expires_in: 10800 },
        });
      }
      if (action === 'getnonce') return jsonRes({ status: 0, body: { nonce: 'n1' } });
      if (action === 'revoke') { revoked.push(body.get('userid') ?? ''); return jsonRes({ status: 0, body: {} }); }
      return jsonRes({ status: 0, body: {} });
    }, undefined, () => NOW);

    const started = await startWithingsConnect({
      store,
      config: { clientId: 'cid', clientSecret: 'sec', redirectUri: 'https://krok.app/connect/withings/callback' },
      hit: async () => true,
      now: () => NOW,
    }, 'u1', true);
    const state = new URL(started.authorizeUrl).searchParams.get('state')!;

    const cbDeps = {
      store,
      sources: { meta: env.meta, data: env.data },
      crypter,
      client,
      config: { clientId: 'cid', clientSecret: 'sec', redirectUri: 'https://krok.app/connect/withings/callback' },
      enqueueSync: async (u: string) => { queued.push(u); },
      now: () => NOW,
    };
    const redirect = await withingsCallback(cbDeps, { state, code: 'auth-code' });
    expect(redirect).toBe('krok-connect://withings?status=ok');
    expect(queued).toEqual(['u1']);

    // Replay must fail
    const replay = await withingsCallback(cbDeps, { state, code: 'auth-code' });
    expect(replay).toBe('krok-connect://withings?status=error');

    const res = await withingsConnectResult(store, 'u1', { attempt: started.attempt }, true, () => NOW);
    expect(res.status).toBe('ok');
    expect(res.withings.connected).toBe(true);

    // Account deletion hook queues encrypted tokens
    const deleteQueued: string[] = [];
    await withingsBeforeDelete({ store, enqueueRevokeToken: async (_u, t) => { deleteQueued.push(t); } }, 'u1');
    expect(deleteQueued).toHaveLength(1);
    const delOutcome = await revokeWithingsToken({ crypter, client, clientId: 'cid', clientSecret: 'sec' }, 'u1', deleteQueued[0]!, false);
    expect(delOutcome).toBe('done');
    expect(revoked).toEqual(['98765']);

    // Disconnect bumps connVersion, purges data, queues revoke, and retries if clientSecret is temporarily missing
    const revokeQueued: string[] = [];
    await disconnectWithings({
      store,
      sources: { meta: env.meta, data: env.data },
      enqueueRevoke: async (u) => { revokeQueued.push(u); },
      now: () => NOW + MIN,
    }, 'u1');
    expect(revokeQueued).toEqual(['u1']);
    expect((await withingsStatus(store, 'u1', true)).connected).toBe(false);

    const retryMissingSecret = await revokeWithingsUser({
      store,
      sources: { meta: env.meta, data: env.data, now: () => NOW + MIN },
      crypter,
      client,
      clientId: 'cid',
      clientSecret: '',
      now: () => NOW + MIN,
    }, 'u1');
    expect(retryMissingSecret).toBe('retry');
    expect(store.conns.get('u1')?.status).toBe('disconnecting');
    expect(store.conns.get('u1')?.tokens).not.toBeNull();

    const revRes = await revokeWithingsUser({
      store,
      sources: { meta: env.meta, data: env.data, now: () => NOW + 2 * MIN },
      crypter,
      client,
      clientId: 'cid',
      clientSecret: 'sec',
      now: () => NOW + 2 * MIN,
    }, 'u1');
    expect(revRes).toBe('done');
    expect(store.conns.get('u1')?.status).toBe('disconnected');
    expect(store.conns.get('u1')?.tokens).toBeNull();
    expect(store.conns.get('u1')?.connVersion).toBe(2);
  });
});

describe('Withings sync and MCP integration', () => {
  it('syncs daily + workouts, refreshes tokens, serves other_sources in get_daily_context, and deduplicates workouts', async () => {
    const env = makeEnv();
    const store = new MemWithingsStore(env.meta);
    const crypter = new FakeCrypter();
    const sources: SourceStoreDeps = { meta: env.meta, data: env.data, now: () => NOW };

    // Connect with an about-to-expire token so refresh path is exercised
    const initTokens = await crypter.encrypt('u1', JSON.stringify({
      accessToken: 'old-at', refreshToken: 'old-rt', expiresAt: NOW + 60_000, userid: '777',
    }));
    await store.connect('u1', { tokens: initTokens, scope: SCOPE.split(',') }, NOW);

    let refreshed = false;
    const client = new WithingsClient(async (_url, init) => {
      const body = new URLSearchParams(String(init?.body ?? ''));
      const action = body.get('action');
      if (action === 'requesttoken' && body.get('grant_type') === 'refresh_token') {
        refreshed = true;
        return jsonRes({
          status: 0,
          body: { userid: '777', access_token: 'new-at', refresh_token: 'new-rt', expires_in: 10800 },
        });
      }
      if (action === 'getmeas') return jsonRes({ status: 0, body: { measuregrps: [sampleMeasureGroup()], more: 0, offset: 0 } });
      if (action === 'getactivity') return jsonRes({ status: 0, body: { activities: [sampleActivity()], more: 0, offset: 0 } });
      if (action === 'getsummary') return jsonRes({ status: 0, body: { series: [sampleSleep()], more: 0, offset: 0 } });
      if (action === 'getworkouts') return jsonRes({ status: 0, body: { series: [sampleWorkout()], more: 0, offset: 0 } });
      return jsonRes({ status: 0, body: {} });
    }, undefined, () => NOW);

    const out = await syncWithingsUser({
      store, sources, crypter, client, clientId: 'cid', clientSecret: 'sec', now: () => NOW, sleep: async () => {},
    }, 'u1');
    expect(out.outcome).toBe('ok');
    expect(refreshed).toBe(true);
    expect(out.days).toBe(1);
    expect(out.workouts).toBe(1);
    expect(await env.meta.getManifest('u1', extType('withings', 'daily'))).not.toBeNull();
    expect(await env.meta.getManifest('u1', extType('withings', 'workout'))).not.toBeNull();

    // Query via MCP daily context tool: Withings appears under other_sources, never merged into Apple Health days
    const q = { uid: 'u1', meta: env.meta, data: env.data, now: () => NOW, tz: 'Europe/Paris' };
    const daily = await getDailyContext(q, { start_date: '2026-12-13', end_date: '2026-12-15' });
    expect(daily.other_sources).toHaveLength(1);
    expect(daily.other_sources![0]!.source).toBe('Withings');
    const wtDay = daily.other_sources![0]!.days!.find((d) => d.date === '2026-12-14') as Record<string, unknown>;
    expect(wtDay.bodyMassKg).toBe(72.5);
    expect(wtDay.sleepAsleepMin).toBe(440);
    expect(wtDay.steps).toBe(10420);

    // Query via MCP get_workouts: Withings workout appears with source "Withings" and source_kind "service"
    const wList = await getWorkouts(q, { start_date: '2026-12-13', end_date: '2026-12-15' });
    expect(wList.workouts).toHaveLength(1);
    expect(wList.workouts[0]!.id).toBe('withings:9001');
    expect(wList.workouts[0]!.source).toBe('Withings');
    expect(wList.workouts[0]!.source_kind).toBe('service');
  });

  it('fences concurrent disconnect during sync so late publish is discarded', async () => {
    const env = makeEnv();
    const store = new MemWithingsStore(env.meta);
    const crypter = new FakeCrypter();
    const sources: SourceStoreDeps = { meta: env.meta, data: env.data, now: () => NOW };
    const initTokens = await crypter.encrypt('u1', JSON.stringify({
      accessToken: 'at', refreshToken: 'rt', expiresAt: NOW + 3_600_000, userid: '777',
    }));
    await store.connect('u1', { tokens: initTokens, scope: SCOPE.split(',') }, NOW);

    const client = new WithingsClient(async (_url, init) => {
      const body = new URLSearchParams(String(init?.body ?? ''));
      const action = body.get('action');
      if (action === 'getworkouts') {
        // User disconnects mid-sync!
        await store.beginDisconnect('u1', NOW + 1000);
        return jsonRes({ status: 0, body: { series: [sampleWorkout()], more: 0, offset: 0 } });
      }
      if (action === 'getmeas') return jsonRes({ status: 0, body: { measuregrps: [sampleMeasureGroup()], more: 0, offset: 0 } });
      if (action === 'getactivity') return jsonRes({ status: 0, body: { activities: [], more: 0, offset: 0 } });
      if (action === 'getsummary') return jsonRes({ status: 0, body: { series: [], more: 0, offset: 0 } });
      return jsonRes({ status: 0, body: {} });
    }, undefined, () => NOW);

    const out = await syncWithingsUser({
      store, sources, crypter, client, clientId: 'cid', clientSecret: 'sec', now: () => NOW, sleep: async () => {},
    }, 'u1');
    expect(out.outcome).toBe('discarded');
    expect(await env.meta.getManifest('u1', extType('withings', 'daily'))).toBeNull();
    expect(await env.meta.getManifest('u1', extType('withings', 'workout'))).toBeNull();
  });

  it('marks reconnect on 401/unauthorized during sync', async () => {
    const env = makeEnv();
    const store = new MemWithingsStore(env.meta);
    const crypter = new FakeCrypter();
    const sources: SourceStoreDeps = { meta: env.meta, data: env.data, now: () => NOW };
    const initTokens = await crypter.encrypt('u1', JSON.stringify({
      accessToken: 'at', refreshToken: 'rt', expiresAt: NOW + 3_600_000, userid: '777',
    }));
    await store.connect('u1', { tokens: initTokens, scope: SCOPE.split(',') }, NOW);

    const client = new WithingsClient(async () => jsonRes({ status: 401, error: 'invalid_token' }));
    const out = await syncWithingsUser({
      store, sources, crypter, client, clientId: 'cid', clientSecret: 'sec', now: () => NOW, sleep: async () => {},
    }, 'u1');
    expect(out.outcome).toBe('reconnect');
    expect(store.conns.get('u1')?.status).toBe('reconnect');
  });

  it('fetches 24h measure buffer before dailyStartYmd and rejects truncated daily listings', async () => {
    const env = makeEnv();
    const store = new MemWithingsStore(env.meta);
    const crypter = new FakeCrypter();
    const sources: SourceStoreDeps = { meta: env.meta, data: env.data, now: () => NOW };
    const initTokens = await crypter.encrypt('u1', JSON.stringify({
      accessToken: 'at', refreshToken: 'rt', expiresAt: NOW + 3_600_000, userid: '777',
    }));
    const { guard } = (await store.connect('u1', { tokens: initTokens, scope: SCOPE.split(',') }, NOW))!;
    await store.update(guard, { initialDone: true, lastSyncAt: NOW - 3 * 3_600_000, lastFullReconcileAt: NOW - DAY });

    let measStartSec = 0;
    const truncatedClient = new WithingsClient(async (_url, init) => {
      const body = new URLSearchParams(String(init?.body ?? ''));
      const action = body.get('action');
      if (action === 'getmeas') {
        measStartSec = Number(body.get('startdate'));
        // Always says more: 1 with advancing offset so fetchPaged hits maxPages and returns complete: false
        const off = Number(body.get('offset') ?? 0) + 1;
        return jsonRes({ status: 0, body: { measuregrps: [], more: 1, offset: off } });
      }
      if (action === 'getactivity') return jsonRes({ status: 0, body: { activities: [], more: 0, offset: 0 } });
      if (action === 'getsummary') return jsonRes({ status: 0, body: { series: [], more: 0, offset: 0 } });
      return jsonRes({ status: 0, body: { series: [], more: 0, offset: 0 } });
    }, undefined, () => NOW);

    const out = await syncWithingsUser({
      store, sources, crypter, client: truncatedClient, clientId: 'cid', clientSecret: 'sec', now: () => NOW, sleep: async () => {},
    }, 'u1');
    expect(out.outcome).toBe('error');
    expect(out.code).toBe('changed');
    // Measure startdate is 24h before dailyStartYmd 00:00Z (not noon of dailyStartYmd)
    const dailyStartYmd = new Date(NOW - WT_SYNC.routineDailyDays * DAY).toISOString().slice(0, 10);
    expect(measStartSec).toBe(Math.floor((Date.parse(`${dailyStartYmd}T00:00:00Z`) - DAY) / 1000));
    expect(await env.meta.getManifest('u1', extType('withings', 'daily'))).toBeNull();
  });

  it('never tombstones workouts older than the 730-day window during weekly full reconciliation', async () => {
    const env = makeEnv();
    const store = new MemWithingsStore(env.meta);
    const crypter = new FakeCrypter();
    const sources: SourceStoreDeps = { meta: env.meta, data: env.data, now: () => NOW };
    const initTokens = await crypter.encrypt('u1', JSON.stringify({
      accessToken: 'at', refreshToken: 'rt', expiresAt: NOW + 3_600_000, userid: '777',
    }));
    const { guard } = (await store.connect('u1', { tokens: initTokens, scope: SCOPE.split(',') }, NOW))!;
    await store.update(guard, {
      initialDone: true,
      lastSyncAt: NOW - 8 * DAY,
      lastFullReconcileAt: NOW - 8 * DAY,
      knownWorkoutIds: {
        'old-beyond-730d': NOW - 800 * DAY,
        'deleted-in-window': NOW - 100 * DAY,
      },
      workouts: 2,
    });

    const client = new WithingsClient(async (_url, init) => {
      const body = new URLSearchParams(String(init?.body ?? ''));
      const action = body.get('action');
      if (action === 'getmeas') return jsonRes({ status: 0, body: { measuregrps: [], more: 0, offset: 0 } });
      if (action === 'getactivity') return jsonRes({ status: 0, body: { activities: [], more: 0, offset: 0 } });
      if (action === 'getsummary') return jsonRes({ status: 0, body: { series: [], more: 0, offset: 0 } });
      return jsonRes({ status: 0, body: { series: [], more: 0, offset: 0 } });
    }, undefined, () => NOW);

    const out = await syncWithingsUser({
      store, sources, crypter, client, clientId: 'cid', clientSecret: 'sec', now: () => NOW, sleep: async () => {},
    }, 'u1');
    expect(out.outcome).toBe('ok');
    expect(out.removed).toBe(1); // Only deleted-in-window tombstoned; old-beyond-730d kept!
    expect(Object.keys(store.conns.get('u1')?.knownWorkoutIds ?? {})).toEqual(['old-beyond-730d']);
  });

  it('does not tombstone a recent workout edited to an older date during routine sync', async () => {
    const env = makeEnv();
    const store = new MemWithingsStore(env.meta);
    const crypter = new FakeCrypter();
    const sources: SourceStoreDeps = { meta: env.meta, data: env.data, now: () => NOW };
    const initTokens = await crypter.encrypt('u1', JSON.stringify({
      accessToken: 'at', refreshToken: 'rt', expiresAt: NOW + 3_600_000, userid: '777',
    }));
    const { guard } = (await store.connect('u1', { tokens: initTokens, scope: SCOPE.split(',') }, NOW))!;
    // Seed prior state: initialDone = true, lastFullReconcileAt = NOW - DAY, knownWorkoutIds has 9001 (recent) and 9002 (deleted)
    await store.update(guard, {
      initialDone: true,
      lastSyncAt: NOW - 3 * 3_600_000,
      lastFullReconcileAt: NOW - DAY,
      knownWorkoutIds: {
        '9001': NOW - 5 * DAY,
        '9002': NOW - 4 * DAY,
      },
      workouts: 2,
    });

    const olderStart = Math.floor((NOW - 120 * DAY) / 1000);
    const client = new WithingsClient(async (_url, init) => {
      const body = new URLSearchParams(String(init?.body ?? ''));
      const action = body.get('action');
      if (action === 'getworkouts') {
        if (body.has('lastupdate')) {
          // 9001 was edited to 120 days ago, so it appears in lastupdate!
          return jsonRes({ status: 0, body: { series: [sampleWorkout({ id: 9001, startdate: olderStart, enddate: olderStart + 1800 })], more: 0, offset: 0 } });
        }
        // Recent 90-day listing has neither 9001 (moved older) nor 9002 (deleted)
        return jsonRes({ status: 0, body: { series: [], more: 0, offset: 0 } });
      }
      if (action === 'getmeas') return jsonRes({ status: 0, body: { measuregrps: [], more: 0, offset: 0 } });
      if (action === 'getactivity') return jsonRes({ status: 0, body: { activities: [], more: 0, offset: 0 } });
      if (action === 'getsummary') return jsonRes({ status: 0, body: { series: [], more: 0, offset: 0 } });
      return jsonRes({ status: 0, body: {} });
    }, undefined, () => NOW);

    const out = await syncWithingsUser({
      store, sources, crypter, client, clientId: 'cid', clientSecret: 'sec', now: () => NOW, sleep: async () => {},
    }, 'u1');
    expect(out.outcome).toBe('ok');
    expect(out.removed).toBe(1); // Only 9002 tombstoned, NOT 9001!
    expect(Object.keys(store.conns.get('u1')?.knownWorkoutIds ?? {})).toEqual(['9001']);
  });
});

describe('WT_SYNC constants', () => {
  it('uses safe pacing and 2-year history', () => {
    expect(WT_SYNC.historyDays).toBe(730);
    expect(WT_SYNC.spacingMs).toBeGreaterThanOrEqual(200);
    expect(new WithingsError('rate_limited', 'slow down').name).toBe('WithingsError');
  });
});
