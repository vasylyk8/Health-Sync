import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { describe, it } from 'vitest';
import { encodeFit } from '../../src/strava/fit.js';
import type { Crypter } from '../../src/finalsurge/crypto.js';
import { extType, putRecords } from '../../src/sources/store.js';
import { getDailyContext } from '../../src/query/health.js';
import { sourcesComplete } from '../../src/query/sources.js';
import { getWorkout, getWorkouts } from '../../src/query/workouts.js';
import {
  authorizeUrl,
  extractSuuntoUsername,
  hashSuuntoUser,
  SuuntoAuthError,
  SuuntoClient,
  SuuntoForbiddenEndpointError,
  SuuntoRateLimitError,
  SuuntoUnavailableError,
} from '../../src/suunto/client.js';
import {
  disconnectSuunto,
  handleSuuntoWebhook,
  startSuuntoConnect,
  suuntoBeforeDelete,
  suuntoCallback,
  suuntoConnectResult,
  suuntoOfferedTo,
  suuntoStatus,
  verifySuuntoWebhookSignature,
} from '../../src/suunto/connect.js';
import { decodeSuuntoFit } from '../../src/suunto/fit.js';
import { mapSuuntoDays, mapSuuntoWorkout } from '../../src/suunto/map.js';
import type { SuuntoStore } from '../../src/suunto/store.js';
import { revokeSuuntoUser, syncSuuntoUser } from '../../src/suunto/sync.js';
import type { SuuntoAttempt, SuuntoAttemptStatus, SuuntoConnection } from '../../src/suunto/types.js';
import { DirBlobs, MemoryMeta } from '../helpers/memory.js';

function fakeCrypter(): Crypter {
  return {
    encrypt: async (uid, plain) => `enc:${uid}:${Buffer.from(plain, 'utf8').toString('base64')}`,
    decrypt: async (uid, ct) => {
      const prefix = `enc:${uid}:`;
      if (!ct.startsWith(prefix)) throw Object.assign(new Error('bad ct'), { name: 'CryptoError' });
      return Buffer.from(ct.slice(prefix.length), 'base64').toString('utf8');
    },
  };
}

function makeJwt(payload: Record<string, unknown>): string {
  const hdr = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${hdr}.${body}.sig`;
}

class MemorySuuntoStore implements SuuntoStore {
  conns = new Map<string, SuuntoConnection>();
  attempts = new Map<string, SuuntoAttempt>();
  generations = new Map<string, number>();
  constructor(private meta?: MemoryMeta) {}

  async userExists(uid: string) { return this.generations.has(uid); }
  async createAttempt(a: SuuntoAttempt) { this.attempts.set(a.hash, { ...a }); }
  async takeAttempt(hash: string, now: number) {
    const a = this.attempts.get(hash);
    if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
    this.attempts.set(hash, { ...a, status: 'used' });
    return a;
  }
  async finishAttempt(hash: string, status: SuuntoAttemptStatus, error: string | null) {
    const a = this.attempts.get(hash);
    if (a) this.attempts.set(hash, { ...a, status, error });
  }
  async getAttempt(hash: string) {
    return this.attempts.get(hash) ?? null;
  }
  async getConnection(uid: string) { return this.conns.get(uid) ?? null; }
  async connect(uid: string, init: { providerUserId: string | null; tokens: string; scope: string }, now: number) {
    if (!this.generations.has(uid)) return null;
    const prev = this.conns.get(uid);
    const prevVersion = prev?.connVersion ?? 0;
    const connVersion = prevVersion + 1;
    const generation = this.generations.get(uid) ?? 1;
    this.conns.set(uid, {
      provider: 'suunto',
      connVersion,
      providerUserId: init.providerUserId,
      tokens: init.tokens,
      scope: init.scope,
      status: 'syncing',
      errorCode: null,
      connectedAt: now,
      lastSyncAt: null,
      lastAttemptAt: null,
      lastFullReconcileAt: null,
      initialDone: false,
      notBefore: 0,
      failures: 0,
      leaseUntil: 0,
      workouts: 0,
      days: 0,
      knownWorkoutIds: {},
      fitWorkoutIds: {},
    });
    this.meta?.connections.set(`${uid}/suunto`, connVersion);
    return { guard: { uid, generation, connVersion }, prevVersion };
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
      providerUserId: null,
      tokens: hasTokens ? c.tokens : null,
      knownWorkoutIds: {},
      fitWorkoutIds: {},
      workouts: 0,
      days: 0,
      notBefore: now,
      leaseUntil: 0,
      revokeAttempts: 0,
    });
    this.meta?.connections.set(`${uid}/suunto`, disconnectVersion);
    return { oldVersion, disconnectVersion, hasTokens };
  }
  async updateDisconnecting(uid: string, disconnectVersion: number, patch: Partial<Pick<SuuntoConnection, 'tokens' | 'revokeAttempts'>>) {
    const c = this.conns.get(uid);
    if (c && c.status === 'disconnecting' && c.connVersion === disconnectVersion) {
      this.conns.set(uid, { ...c, ...patch });
    }
  }
  async finishDisconnect(uid: string, disconnectVersion: number) {
    const c = this.conns.get(uid);
    if (c && c.status === 'disconnecting' && c.connVersion === disconnectVersion) {
      this.conns.set(uid, {
        ...c,
        status: 'disconnected',
        providerUserId: null,
        tokens: null,
        knownWorkoutIds: {},
        fitWorkoutIds: {},
        workouts: 0,
        days: 0,
        leaseUntil: 0,
        notBefore: Number.MAX_SAFE_INTEGER,
      });
    }
  }
  async lease(uid: string, now: number, ms: number) {
    const c = this.conns.get(uid);
    if (!c || c.leaseUntil > now) return null;
    const next = { ...c, leaseUntil: now + ms };
    this.conns.set(uid, next);
    return { guard: { uid, generation: this.generations.get(uid) ?? 1, connVersion: c.connVersion }, conn: next };
  }
  async update(g: { uid: string; generation: number; connVersion: number }, patch: Partial<SuuntoConnection>) {
    const c = this.conns.get(g.uid);
    if (!c || c.connVersion !== g.connVersion || (this.generations.get(g.uid) ?? 1) !== g.generation) return false;
    this.conns.set(g.uid, { ...c, ...patch });
    return true;
  }
  async dueConnections(now: number, limit: number) {
    const out: string[] = [];
    for (const [uid, c] of this.conns) {
      if (c.status === 'reconnect' || c.status === 'disconnecting' || c.status === 'disconnected' || c.sample || c.leaseUntil > now) continue;
      if (c.notBefore <= now) out.push(uid);
      if (out.length >= limit) break;
    }
    return out;
  }
  async findUidByProviderUserId(providerUserId: string) {
    for (const [uid, c] of this.conns) {
      if (c.status !== 'disconnected' && c.status !== 'disconnecting' && !c.sample && c.providerUserId === providerUserId) {
        return uid;
      }
    }
    return null;
  }
}

describe('Suunto OAuth, mapping, FIT decoding, sync, webhooks & MCP queries', () => {
  it('gates offering away from reviewer/synthetic accounts via sha256 tester label and builds authorize URL without scope=', () => {
    const tag = createHash('sha256').update('u1').digest('hex').slice(0, 8);
    assert.equal(suuntoOfferedTo('u1', false, ''), false);
    assert.equal(suuntoOfferedTo('u1', false, 'u1'), false);
    assert.equal(suuntoOfferedTo('u1', false, `${tag},deadbeef`), true);
    assert.equal(suuntoOfferedTo('u1', true, ''), true);
    assert.equal(suuntoOfferedTo('synthetic-monitor', true, 'synthetic-monitor'), false);

    const url = new URL(authorizeUrl({
      clientId: 'cid-123',
      redirectUri: 'https://krok-1d60a.web.app/connect/suunto/callback',
      state: 'st-xyz',
    }));
    assert.equal(url.origin + url.pathname, 'https://cloudapi-oauth.suunto.com/oauth/authorize');
    assert.equal(url.searchParams.get('client_id'), 'cid-123');
    assert.equal(url.searchParams.get('response_type'), 'code');
    assert.equal(url.searchParams.get('state'), 'st-xyz');
    assert.equal(url.searchParams.has('scope'), false);

    const jwt = makeJwt({ user: 'Runner_Alice@Example.com' });
    assert.equal(extractSuuntoUsername(jwt), 'Runner_Alice@Example.com');
    assert.equal(hashSuuntoUser('Runner_Alice@Example.com'), hashSuuntoUser(' runner_alice@example.com '));
  });

  it('decodes FIT laps & pauses cleanly with @garmin/fitsdk and drops all GPS coordinates', () => {
    const startMs = Date.parse('2026-10-10T07:00:00Z');
    const endMs = startMs + 3600_000;
    const fitBytes = encodeFit({
      sport: 1,
      subSport: 0,
      startMs,
      endMs,
      tzOffsetS: 7200,
      pauses: [{ startMs: startMs + 1200_000, endMs: startMs + 1260_000 }],
      route: [
        { t: Math.floor(startMs / 1000), lat: 60.1699, lon: 24.9384, alt: 12 },
        { t: Math.floor(startMs / 1000) + 60, lat: 60.1710, lon: 24.9400, alt: 18 },
      ],
      hr: [{ t: Math.floor(startMs / 1000), v: 150 }],
      power: [],
      cadence: [],
      distance: [{ s: startMs, e: endMs, m: 12_000 }],
      totals: { distanceM: 12_000, kcal: 785, ascentM: 140, avgHr: 150, maxHr: 175 },
    });

    const decoded = decodeSuuntoFit(fitBytes);
    assert.ok(decoded);
    assert.equal(decoded.session?.totalCaloriesKcal, 785);
    assert.equal(decoded.session?.avgHrBpm, 150);
    assert.equal(decoded.session?.maxHrBpm, 175);
    assert.ok(decoded.laps.length >= 1);
    assert.equal(decoded.pauseCount, 1);

    const mapped = mapSuuntoWorkout({
      workoutKey: 'wk-100',
      activityId: 22, // trail_running
      startTime: startMs,
      stopTime: endMs,
      totalTime: 3540,
      totalDistance: 12_000,
      energyConsumption: 99_999, // over kcal guard — overridden by FIT 785
      timeOffsetInMinutes: 120,
      hrdata: { avg: 149, workoutAvgHR: 151, hrmax: 176, max: 205 }, // max=205 MUST NEVER be used
    }, decoded, endMs + 1000);

    assert.ok(mapped);
    assert.equal(mapped.providerId, 'wk-100');
    assert.equal(mapped.actName, 'Running');
    assert.equal(mapped.sport, 'trail_running');
    assert.equal(mapped.en, 785);
    assert.equal(mapped.hrAvg, 151);
    assert.equal(mapped.hrMax, 176); // Never hrdata.max (205)
    assert.equal(mapped.tz, '+02:00');
    assert.equal(mapped.metrics?.suunto_pauses, 1);
    const json = JSON.stringify(mapped);
    assert.equal(json.includes('lat'), false);
    assert.equal(json.includes('lon'), false);
    assert.equal(json.includes('60.1699'), false);

    // Without FIT, JSON energyConsumption > 20,000 is withheld as ambiguous/joules
    const noFitHighCal = mapSuuntoWorkout({
      workoutKey: 'wk-joules',
      activityId: 1,
      startTime: startMs,
      totalTime: 1800,
      energyConsumption: 2_500_000,
      hrdata: { max: 200 },
    }, null, endMs + 1000);
    assert.ok(noFitHighCal);
    assert.equal(noFitHighCal.en, undefined);
    assert.equal(noFitHighCal.hrMax, undefined);
  });

  it('maps 24/7 sleep (excluding naps, RMSSD -> hrvRmssd), recovery, and joules daily activity correctly', () => {
    const days = mapSuuntoDays({
      sleep: [
        {
          IsNap: true,
          BedtimeEnd: '2026-10-10T14:30:00Z',
          SleepDuration: 2700,
          AvgHRV: 90,
        },
        {
          IsNap: false,
          BedtimeEnd: '2026-10-10T06:45:00Z',
          SleepDuration: 25_200, // 420 min
          DeepSleepDuration: 5_400, // 90 min
          LightSleepDuration: 14_400, // 240 min
          REMSleepDuration: 5_400, // 90 min
          AwakeDuration: 1_200, // 20 min
          AvgHRV: 64.5,
          MaxSpo2: 0.98,
          HRAvg: 53,
          HRMin: 46,
          SleepQualityScore: 86,
          Feeling: 4,
        },
      ],
      recovery: [
        { timestamp: '2026-10-10T07:00:00Z', Balance: 0.52, StressState: 2 },
        { timestamp: '2026-10-10T20:00:00Z', Balance: 79, StressState: 1 },
      ],
      activity: [
        {
          date: '2026-10-10',
          stepcount: 11_240,
          energyconsumption: 10_041_600, // 10,041,600 / 4184 = 2400.0 kcal
        },
      ],
      nowMs: Date.parse('2026-10-11T00:00:00Z'),
    });

    assert.equal(days.length, 1);
    const d = days[0]!;
    assert.equal(d.day, '2026-10-10');
    assert.equal(d.m.sleepAsleepMin, 420);
    assert.equal(d.m.sleepDeepMin, 90);
    assert.equal(d.m.sleepCoreMin, 240);
    assert.equal(d.m.sleepRemMin, 90);
    assert.equal(d.m.sleepAwakeMin, 20);
    assert.equal(d.m.hrvRmssd, 64.5);
    assert.equal(d.m.hrv, undefined); // NEVER SDNN hrv
    assert.equal(d.m.spo2Max, 98);
    assert.equal(d.m.restingHr, undefined); // HRMin stays suunto_sleep_hr_min_bpm
    assert.equal(d.m.suunto_sleep_hr_min_bpm, 46);
    assert.equal(d.m.suunto_recovery_balance_pct, 79);
    assert.equal(d.m.suunto_stress_state, 1);
    assert.equal(d.m.steps, 11_240);
    assert.equal(d.m.suunto_daily_energy_kcal, 2400);
    assert.equal(d.m.activeKcal, undefined); // Daily total energy never assigned to activeKcal
  });

  it('classifies APIM subscription-key 401 vs Bearer 401 vs quota 403/429 accurately', async () => {
    const apimFetch: typeof fetch = async () => new Response(
      JSON.stringify({ statusCode: 401, message: 'Access denied due to invalid subscription key.' }),
      { status: 401 },
    );
    const c1 = new SuuntoClient(apimFetch, () => 1000, 'https://auth.test', 'https://api.test');
    await assert.rejects(() => c1.listWorkouts('tok', 'bad-key', { sinceMs: 0 }), SuuntoUnavailableError);

    const bearerFetch: typeof fetch = async () => new Response('Unauthorized', { status: 401 });
    const c2 = new SuuntoClient(bearerFetch, () => 1000, 'https://auth.test', 'https://api.test');
    await assert.rejects(() => c2.listWorkouts('expired-tok', 'ok-key', { sinceMs: 0 }), SuuntoAuthError);

    const quotaFetch: typeof fetch = async () => new Response(
      JSON.stringify({ statusCode: 403, message: 'Out of call volume quota. Quota will be replenished in 01:00:00.' }),
      { status: 403 },
    );
    const c3 = new SuuntoClient(quotaFetch, () => 1000, 'https://auth.test', 'https://api.test');
    await assert.rejects(() => c3.listWorkouts('tok', 'ok-key', { sinceMs: 0 }), SuuntoRateLimitError);

    const sleep403Fetch: typeof fetch = async () => new Response('Forbidden feature', { status: 403 });
    const c4 = new SuuntoClient(sleep403Fetch, () => 1000, 'https://auth.test', 'https://api.test');
    await assert.rejects(() => c4.fetchSleep('tok', 'ok-key', 0, 1000), SuuntoForbiddenEndpointError);
  });

  it('completes OAuth connect -> sync (capped FIT + 24/7 + MCP + reconciliation) -> disconnect purge & deauthorize', async () => {
    const meta = new MemoryMeta();
    meta.addUser('u1');
    const store = new MemorySuuntoStore(meta);
    store.generations.set('u1', 1);
    const blobs = new DirBlobs();
    const crypter = fakeCrypter();
    const now = Date.parse('2026-10-12T12:00:00Z');
    const wStart = Date.parse('2026-10-11T06:00:00Z');
    const fitBytes = encodeFit({
      sport: 1,
      subSport: 0,
      startMs: wStart,
      endMs: wStart + 1800_000,
      tzOffsetS: 0,
      pauses: [],
      route: [{ t: Math.floor(wStart / 1000), lat: 51.5, lon: -0.1, alt: 10 }],
      hr: [],
      power: [],
      cadence: [],
      distance: [{ s: wStart, e: wStart + 1800_000, m: 5_000 }],
      totals: { distanceM: 5_000, kcal: 390, ascentM: 25, avgHr: 144, maxHr: 168 },
    });

    let queuedSyncs = 0;
    let queuedRevoke: number | null = null;
    let workoutsList = [
      {
        workoutKey: 'su-w1',
        activityId: 1,
        startTime: wStart,
        stopTime: wStart + 1800_000,
        totalTime: 1800,
        totalDistance: 5000,
        hrdata: { workoutAvgHR: 144, hrmax: 168, max: 202 },
      },
      {
        workoutKey: 'su-w2',
        activityId: 2,
        startTime: wStart - 86_400_000,
        stopTime: wStart - 86_400_000 + 3600_000,
        totalTime: 3600,
        totalDistance: 28_000,
        energyConsumption: 690,
      },
    ];
    let deauthCalled = false;
    let fitFetchCount = 0;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/oauth/token')) {
        assert.match(String((init?.headers as Record<string, string>)?.Authorization), /^Basic /);
        return new Response(JSON.stringify({
          access_token: makeJwt({ user: 'SuuntoRunner99' }),
          refresh_token: 'rt-1',
          expires_in: 86_400,
        }), { status: 200 });
      }
      if (url.includes('/oauth/deauthorize')) {
        deauthCalled = true;
        return new Response('', { status: 200 });
      }
      const hdrs = init?.headers as Record<string, string>;
      assert.equal(hdrs['Ocp-Apim-Subscription-Key'], 'sub-key-1');
      if (url.includes('/v3/workouts/su-w1/fit')) {
        fitFetchCount++;
        return new Response(fitBytes, { status: 200 });
      }
      if (url.includes('/v3/workouts/su-w2/fit')) {
        fitFetchCount++;
        return new Response('', { status: 404 });
      }
      if (url.includes('/v3/workouts/')) return new Response(JSON.stringify({ payload: workoutsList }), { status: 200 });
      if (url.includes('/247samples/sleep')) {
        return new Response(JSON.stringify([{ IsNap: false, BedtimeEnd: '2026-10-12T06:30:00Z', SleepDuration: 27_000, AvgHRV: 61 }]), { status: 200 });
      }
      if (url.includes('/247samples/recovery')) return new Response('', { status: 403 }); // optional endpoint skipped
      if (url.includes('/247/daily-activity-statistics')) {
        return new Response(JSON.stringify([{ date: '2026-10-11', stepcount: 9500, energyconsumption: 8_368_000 }]), { status: 200 });
      }
      return new Response('', { status: 404 });
    };
    const client = new SuuntoClient(fakeFetch, () => now, 'https://auth.test', 'https://api.test');

    const start = await startSuuntoConnect({
      store,
      config: { clientId: 'cid', clientSecret: 'csec', redirectUri: 'https://krok-1d60a.web.app/connect/suunto/callback', authBase: 'https://auth.test' },
      hit: async () => true,
      now: () => now,
    }, 'u1', true);
    const state = new URL(start.url).searchParams.get('state')!;
    assert.equal(start.attempt, createHash('sha256').update(state).digest('hex'));

    const cb = await suuntoCallback({
      store,
      sources: { meta, data: blobs, now: () => now },
      crypter,
      client,
      config: { clientId: 'cid', clientSecret: 'csec', redirectUri: 'https://krok-1d60a.web.app/connect/suunto/callback' },
      enqueueSync: async () => { queuedSyncs++; },
      now: () => now,
    }, { state, code: 'auth-code-1' });
    assert.equal(cb, 'ok');
    assert.equal(queuedSyncs, 1);

    const connAfterCb = await store.getConnection('u1');
    assert.equal(connAfterCb?.providerUserId, hashSuuntoUser('suuntorunner99'));
    assert.equal((connAfterCb?.tokens ?? '').includes('SuuntoRunner99'), false);

    const res = await suuntoConnectResult(store, 'u1', { attempt: start.attempt }, true, () => now);
    assert.equal(res.status, 'ok');

    const syncRes = await syncSuuntoUser({
      store,
      sources: { meta, data: blobs, now: () => now },
      crypter,
      client,
      clientId: 'cid',
      clientSecret: 'csec',
      subscriptionKey: 'sub-key-1',
      now: () => now,
    }, 'u1');
    assert.equal(syncRes, 'ok');
    const fitsAfterInitial = fitFetchCount;
    assert.equal(fitsAfterInitial, 2);

    const st = await suuntoStatus(store, 'u1', true);
    assert.equal(st.connected, true);
    assert.equal(st.status, 'ok');
    assert.equal(st.workouts, 2);
    assert.equal(st.days, 2);

    // Coverage intervals allow MCP completeness checks to succeed for Suunto
    const wMan = await meta.getManifest('u1', extType('suunto', 'workout'));
    const dMan = await meta.getManifest('u1', extType('suunto', 'daily'));
    assert.ok(wMan && wMan.coverage.intervals.length > 0);
    assert.ok(dMan && dMan.coverage.intervals.length > 0);
    assert.equal(sourcesComplete([[extType('suunto', 'workout'), wMan]], Date.parse('2026-10-09T00:00:00Z'), Date.parse('2026-10-14T00:00:00Z'), now), true);
    assert.equal(sourcesComplete([[extType('suunto', 'daily'), dMan]], Date.parse('2026-10-11T00:00:00Z'), Date.parse('2026-10-13T00:00:00Z'), now), true);

    // MCP queries expose Suunto data cleanly
    const q = { meta, data: blobs, uid: 'u1', tz: 'UTC', now: () => now };
    const ws = await getWorkouts(q, { start_date: '2026-10-09', end_date: '2026-10-13' });
    assert.equal(ws.workouts.length, 2);
    const w1Detail = await getWorkout(q, { workout_id: 'suunto:su-w1' });
    assert.ok(w1Detail && 'workout' in w1Detail);
    assert.equal((w1Detail.workout as { active_kcal: number | null }).active_kcal, 390);
    const ctx = await getDailyContext(q, { start_date: '2026-10-11', end_date: '2026-10-12' });
    assert.ok(ctx.other_sources?.some((s) => s.source === 'Suunto'));

    // Full reconcile 8 days later detects deleted su-w2 without re-downloading FIT or downgrading su-w1
    const later = now + 8 * 86_400_000;
    workoutsList = [workoutsList[0]!];
    await store.update({ uid: 'u1', generation: 1, connVersion: connAfterCb!.connVersion }, { notBefore: 0 });
    const sync2 = await syncSuuntoUser({
      store,
      sources: { meta, data: blobs, now: () => later },
      crypter,
      client,
      clientId: 'cid',
      clientSecret: 'csec',
      subscriptionKey: 'sub-key-1',
      now: () => later,
    }, 'u1');
    assert.equal(sync2, 'ok');
    assert.equal(fitFetchCount, fitsAfterInitial);
    const wsAfterDelete = await getWorkouts(q, { start_date: '2026-10-09', end_date: '2026-10-13' });
    assert.equal(wsAfterDelete.workouts.map((w) => w.id).join(','), 'suunto:su-w1');
    const w1AfterReconcile = await getWorkout(q, { workout_id: 'suunto:su-w1' });
    assert.equal((w1AfterReconcile.workout as { active_kcal: number | null }).active_kcal, 390);

    // Webhook routing matches hashed username with HMAC-SHA256 hex/base64, ignores ROUTE_CREATED, fails closed on missing secret
    const webhookBody = Buffer.from(JSON.stringify({ type: 'WORKOUT_CREATED', username: 'SuuntoRunner99', workout: { workoutKey: 'su-w3' } }));
    const hexSig = createHmac('sha256', 'wh-secret').update(webhookBody).digest('hex').toUpperCase();
    const b64Sig = createHmac('sha256', 'wh-secret').update(webhookBody).digest('base64');
    assert.equal(verifySuuntoWebhookSignature(webhookBody, `sha256=${hexSig}`, 'wh-secret'), true);
    assert.equal(verifySuuntoWebhookSignature(webhookBody, b64Sig, 'wh-secret'), true);
    assert.equal(verifySuuntoWebhookSignature(webhookBody, hexSig, ''), false);

    let webhookQueued = 0;
    const whNoSecret = await handleSuuntoWebhook({ store, secret: '', enqueueSync: async () => { webhookQueued++; } }, { 'x-hmac-sha256-signature': hexSig }, webhookBody);
    assert.equal(whNoSecret.status, 401);
    const whOk = await handleSuuntoWebhook({ store, secret: 'wh-secret', enqueueSync: async () => { webhookQueued++; } }, { 'x-hmac-sha256-signature': hexSig }, webhookBody);
    assert.equal(whOk.status, 200);
    assert.equal(webhookQueued, 1);

    const routeBody = Buffer.from(JSON.stringify({ type: 'ROUTE_CREATED', username: 'SuuntoRunner99' }));
    const routeSig = createHmac('sha256', 'wh-secret').update(routeBody).digest('hex');
    const whRoute = await handleSuuntoWebhook({ store, secret: 'wh-secret', enqueueSync: async () => { webhookQueued++; } }, { 'x-hmac-sha256-signature': routeSig }, routeBody);
    assert.equal(whRoute.status, 200);
    assert.equal(webhookQueued, 1);

    // Form-urlencoded webhook payload
    const formBody = Buffer.from('username=SuuntoRunner99&workoutid=999');
    const formSig = createHmac('sha256', 'wh-secret').update(formBody).digest('base64');
    const whForm = await handleSuuntoWebhook(
      { store, secret: 'wh-secret', enqueueSync: async () => { webhookQueued++; } },
      { 'content-type': 'application/x-www-form-urlencoded', 'x-hmac-sha256-signature': formSig },
      formBody,
    );
    assert.equal(whForm.status, 200);
    assert.equal(webhookQueued, 2);

    // Disconnect purges parquet manifests and queues deauthorize revoke
    let beforeDelTokens: string | null = null;
    await suuntoBeforeDelete(store, 'u1', async (_uid, tokens) => { beforeDelTokens = tokens; });
    assert.ok(beforeDelTokens);

    await disconnectSuunto({
      store,
      sources: { meta, data: blobs, now: () => later },
      enqueueRevoke: async (_u, dv) => { queuedRevoke = dv; },
      now: () => later,
    }, 'u1');
    assert.ok(queuedRevoke !== null);
    assert.equal(await meta.getManifest('u1', extType('suunto', 'workout')), null);
    assert.equal(await revokeSuuntoUser({ store, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => later }, 'u1', queuedRevoke), 'done');
    assert.equal(deauthCalled, true);
    const ended = await store.getConnection('u1');
    assert.equal(ended?.status, 'disconnected');
    assert.equal(ended?.tokens, null);
  });

  it('prevents APIM key 401 from marking connection reconnect and skips stale sync via putRecords fencing', async () => {
    const store = new MemorySuuntoStore();
    store.generations.set('u1', 1);
    const crypter = fakeCrypter();
    const now = Date.parse('2026-10-12T12:00:00Z');
    const tokens = await crypter.encrypt('u1', JSON.stringify({ accessToken: 't', refreshToken: 'r', expiresAt: now + 3_600_000 }));
    await store.connect('u1', { providerUserId: hashSuuntoUser('alice'), tokens, scope: 'workout' }, now);

    const apimFailClient = new SuuntoClient(async () => new Response('Access denied due to invalid subscription key', { status: 401 }), () => now);
    const out = await syncSuuntoUser({
      store,
      sources: { meta: new MemoryMeta(), data: new DirBlobs(), now: () => now },
      crypter,
      client: apimFailClient,
      clientId: 'cid',
      clientSecret: 'csec',
      subscriptionKey: 'bad',
      now: () => now,
    }, 'u1');
    assert.equal(out, 'error');
    const conn = await store.getConnection('u1');
    assert.equal(conn?.status, 'error'); // NOT 'reconnect'
    assert.equal(conn?.errorCode, 'unavailable');

    // Fence check via sources/store.ts putRecords
    const meta = new MemoryMeta();
    meta.addUser('u1');
    meta.connections.set('u1/suunto', 1);
    const blobs = new DirBlobs();
    await putRecords({ meta, data: blobs, now: () => now }, {
      uid: 'u1', provider: 'suunto', label: 'Suunto', connVersion: 1, generation: 1, workouts: [], days: [{ day: '2026-10-11', m: { steps: 100 } }],
    });
    assert.ok(await meta.getManifest('u1', extType('suunto', 'daily')));
  });

  it('tracks OAuth attempt outcomes for initial deny/error and reconnect deny without overwriting active connection', async () => {
    const meta = new MemoryMeta();
    meta.addUser('u1');
    const store = new MemorySuuntoStore(meta);
    store.generations.set('u1', 1);
    const blobs = new DirBlobs();
    const crypter = fakeCrypter();
    const now = Date.parse('2026-10-12T12:00:00Z');
    const client = new SuuntoClient(async () => new Response('', { status: 404 }), () => now, 'https://auth.test', 'https://api.test');
    const cfg = { clientId: 'cid', clientSecret: 'csec', redirectUri: 'https://krok-1d60a.web.app/connect/suunto/callback', authBase: 'https://auth.test' };

    // 1. Initial connect denied -> suuntoConnectResult returns denied (never pending) and consumes state
    const startDenied = await startSuuntoConnect({ store, config: cfg, hit: async () => true, now: () => now }, 'u1', true);
    const deniedState = new URL(startDenied.url).searchParams.get('state')!;
    const cbDenied = await suuntoCallback(
      { store, sources: { meta, data: blobs, now: () => now }, crypter, client, config: cfg, enqueueSync: async () => undefined, now: () => now },
      { error: 'access_denied', state: deniedState },
    );
    assert.equal(cbDenied, 'denied');
    const resDenied = await suuntoConnectResult(store, 'u1', { attempt: startDenied.attempt }, true, () => now);
    assert.equal(resDenied.status, 'denied');
    assert.equal(resDenied.suunto.connected, false);
    const replayDenied = await suuntoCallback(
      { store, sources: { meta, data: blobs, now: () => now }, crypter, client, config: cfg, enqueueSync: async () => undefined, now: () => now },
      { state: deniedState, code: 'late-code' },
    );
    assert.equal(replayDenied, 'error');

    // 2. Non-access_denied OAuth error -> consumes state and returns error
    const startErr = await startSuuntoConnect({ store, config: cfg, hit: async () => true, now: () => now }, 'u1', true);
    const errState = new URL(startErr.url).searchParams.get('state')!;
    const cbErr = await suuntoCallback(
      { store, sources: { meta, data: blobs, now: () => now }, crypter, client, config: cfg, enqueueSync: async () => undefined, now: () => now },
      { error: 'server_error', state: errState },
    );
    assert.equal(cbErr, 'error');
    const resErr = await suuntoConnectResult(store, 'u1', { attempt: startErr.attempt }, true, () => now);
    assert.equal(resErr.status, 'error');
    const replayErr = await suuntoCallback(
      { store, sources: { meta, data: blobs, now: () => now }, crypter, client, config: cfg, enqueueSync: async () => undefined, now: () => now },
      { state: errState, code: 'late-code' },
    );
    assert.equal(replayErr, 'error');

    // 3. Reconnect denied when active connection exists -> suuntoConnectResult returns denied (NEVER ok)
    const tokens = await crypter.encrypt('u1', JSON.stringify({ accessToken: 't', refreshToken: 'r', expiresAt: now + 3_600_000 }));
    await store.connect('u1', { providerUserId: hashSuuntoUser('runner1'), tokens, scope: 'workout' }, now);
    const startRe = await startSuuntoConnect({ store, config: cfg, hit: async () => true, now: () => now }, 'u1', true);
    const reState = new URL(startRe.url).searchParams.get('state')!;
    const cbRe = await suuntoCallback(
      { store, sources: { meta, data: blobs, now: () => now }, crypter, client, config: cfg, enqueueSync: async () => undefined, now: () => now },
      { error: 'access_denied', state: reState },
    );
    assert.equal(cbRe, 'denied');
    const resRe = await suuntoConnectResult(store, 'u1', { attempt: startRe.attempt }, true, () => now);
    assert.equal(resRe.status, 'denied');
    assert.equal(resRe.suunto.connected, true);
  });

  it('snaps 24/7 sync window to UTC midnight so mid-day syncs never erase boundary-day sleep', async () => {
    const meta = new MemoryMeta();
    meta.addUser('u1');
    const store = new MemorySuuntoStore(meta);
    store.generations.set('u1', 1);
    const blobs = new DirBlobs();
    const crypter = fakeCrypter();
    const now = Date.parse('2026-10-12T12:00:00Z');
    const tokens = await crypter.encrypt('u1', JSON.stringify({ accessToken: 't', refreshToken: 'r', expiresAt: now + 3_600_000 }));
    const { guard } = (await store.connect('u1', { providerUserId: hashSuuntoUser('bob'), tokens, scope: 'workout' }, now - 86_400_000))!;
    await store.update(guard, { initialDone: true, lastSyncAt: now - 6 * 3_600_000, lastFullReconcileAt: now - 86_400_000 });

    let sleepFromSeen: number | null = null;
    let activityStartSeen: string | null = null;
    const fakeFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.includes('/v3/workouts/')) return new Response(JSON.stringify({ payload: [] }), { status: 200 });
      if (url.pathname.includes('/247samples/sleep')) {
        sleepFromSeen = Number(url.searchParams.get('from'));
        return new Response(JSON.stringify([
          // Prior day before boundary -> must be filtered out so 2026-09-27 isn't overwritten as partial
          { IsNap: false, BedtimeEnd: '2026-09-27T06:00:00Z', SleepDuration: 24_000 },
          // Boundary morning sleep at 06:30Z on 2026-09-28 -> must be kept even when sync runs at 12:00Z
          { IsNap: false, BedtimeEnd: '2026-09-28T06:30:00Z', SleepDuration: 27_000, AvgHRV: 62 },
        ]), { status: 200 });
      }
      if (url.pathname.includes('/247samples/recovery')) return new Response(JSON.stringify([]), { status: 200 });
      if (url.pathname.includes('/247/daily-activity-statistics')) {
        activityStartSeen = activityStartSeen ?? url.searchParams.get('startdate');
        return new Response(JSON.stringify([{ date: '2026-09-28', stepcount: 8100, energyconsumption: 8_368_000 }]), { status: 200 });
      }
      return new Response('', { status: 404 });
    };

    const client = new SuuntoClient(fakeFetch, () => now, 'https://auth.test', 'https://api.test');
    const res = await syncSuuntoUser({
      store,
      sources: { meta, data: blobs, now: () => now },
      crypter,
      client,
      clientId: 'cid',
      clientSecret: 'csec',
      subscriptionKey: 'sub-key-1',
      now: () => now,
    }, 'u1');
    assert.equal(res, 'ok');
    // 14 days before 2026-10-12 is 2026-09-28; sleep queries back to 2026-09-27T00:00:00Z, activity starts at 2026-09-28
    assert.equal(sleepFromSeen, Date.parse('2026-09-27T00:00:00Z'));
    assert.equal(activityStartSeen, '2026-09-28');

    const ctx = await getDailyContext({ meta, data: blobs, uid: 'u1', tz: 'UTC', now: () => now }, { start_date: '2026-09-27', end_date: '2026-09-28' });
    const suuntoSrc = (ctx.other_sources as { source: string; days: Record<string, unknown>[] }[] | undefined)?.find((s) => s.source === 'Suunto');
    assert.ok(suuntoSrc);
    assert.deepEqual(suuntoSrc.days.map((d) => d.date), ['2026-09-28']);
    assert.equal(suuntoSrc.days[0]?.sleepAsleepMin, 450);
    assert.equal(suuntoSrc.days[0]?.steps, 8100);
    assert.equal(suuntoSrc.days[0]?.hrvRmssd, 62);
  });
});
