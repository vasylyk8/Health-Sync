import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Crypter } from '../../src/finalsurge/crypto.js';
import { PolarClient, PolarError } from '../../src/polar/client.js';
import {
  disconnectPolar,
  handlePolarWebhook,
  POLAR_V4_SCOPES,
  polarCallback,
  polarConnectResult,
  polarOfferedTo,
  polarStatus,
  polarUserKey,
  startPolarConnect,
  verifyPolarWebhookSignature,
} from '../../src/polar/connect.js';
import { mapSportToApple, mapV3Exercise, mapV4Session, mergePolarDays, selectPolarDaySteps } from '../../src/polar/map.js';
import type { PolarAttemptStatus, PolarConnectAttempt, PolarConnection, PolarGuard, PolarStore } from '../../src/polar/store.js';
import { revokePolarTokens, revokePolarUser, syncPolarUser } from '../../src/polar/sync.js';
import { getDailyContext } from '../../src/query/health.js';
import { getWorkout, getWorkouts } from '../../src/query/workouts.js';
import { extType, putRecords } from '../../src/sources/store.js';
import { makeEnv } from '../helpers/memory.js';

const fakeCrypter: Crypter = {
  encrypt: async (uid, plain) => `enc:${uid}:${plain}`,
  decrypt: async (uid, cipher) => {
    const prefix = `enc:${uid}:`;
    if (!cipher.startsWith(prefix)) throw Object.assign(new Error('bad cipher'), { name: 'CryptoError' });
    return cipher.slice(prefix.length);
  },
};

class MemPolarStore implements PolarStore {
  conns = new Map<string, PolarConnection>();
  attempts = new Map<string, PolarConnectAttempt>();

  async getConnection(uid: string) { return this.conns.get(uid) ?? null; }
  async createAttempt(h: string, a: PolarConnectAttempt) { this.attempts.set(h, { ...a }); }
  async takeAttempt(h: string, now: number) {
    const a = this.attempts.get(h);
    if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
    a.status = 'used';
    return { ...a };
  }
  async finishAttempt(h: string, status: PolarAttemptStatus, error: string | null) {
    const a = this.attempts.get(h);
    if (a) { a.status = status; a.error = error; }
  }
  async getAttempt(h: string) { return this.attempts.get(h) ?? null; }

  async connectV4(uid: string, init: { token: string; scope: string[] }, now: number) {
    const old = this.conns.get(uid);
    const fresh = !old || old.status === 'disconnecting' || old.sample === true;
    const connVersion = fresh ? (old?.connVersion ?? 0) + 1 : old.connVersion;
    const authVersion = (old?.authVersion ?? 0) + 1;
    this.conns.set(uid, {
      provider: 'polar', connVersion, authVersion,
      v4: { token: init.token, scope: init.scope, status: 'ok', errorCode: null, connectedAt: now, initialDone: fresh ? false : (old.v4?.initialDone ?? false), backfillCursor: fresh ? null : (old.v4?.backfillCursor ?? null) },
      v3: fresh ? null : old.v3,
      v3UserKey: fresh ? null : old.v3UserKey,
      status: 'syncing', errorCode: null, connectedAt: fresh ? now : old.connectedAt,
      lastSyncAt: fresh ? null : old.lastSyncAt, lastAttemptAt: null, notBefore: 0, failures: 0, leaseUntil: 0,
      workouts: fresh ? 0 : old.workouts, days: fresh ? 0 : old.days,
    });
    return { guard: { uid, generation: 1, connVersion, authVersion } };
  }

  async connectV3(uid: string, init: { token: string; userKey: string }, now: number) {
    const old = this.conns.get(uid);
    const fresh = !old || old.status === 'disconnecting' || old.sample === true;
    const connVersion = fresh ? (old?.connVersion ?? 0) + 1 : old.connVersion;
    const authVersion = (old?.authVersion ?? 0) + 1;
    this.conns.set(uid, {
      provider: 'polar', connVersion, authVersion,
      v4: fresh ? null : old.v4,
      v3: { token: init.token, status: 'ok', errorCode: null, connectedAt: now },
      v3UserKey: init.userKey,
      status: 'syncing', errorCode: null, connectedAt: fresh ? now : old.connectedAt,
      lastSyncAt: fresh ? null : old.lastSyncAt, lastAttemptAt: null, notBefore: 0, failures: 0, leaseUntil: 0,
      workouts: fresh ? 0 : old.workouts, days: fresh ? 0 : old.days,
    });
    return { guard: { uid, generation: 1, connVersion, authVersion } };
  }

  async beginDisconnect(uid: string, now: number) {
    const c = this.conns.get(uid);
    if (!c) return null;
    if (c.status === 'disconnecting') {
      return { connVersion: c.connVersion, v4Token: c.v4?.token ?? null, v3Token: c.v3?.token ?? null };
    }
    c.status = 'disconnecting';
    c.authVersion = (c.authVersion ?? 0) + 1;
    c.v3UserKey = null;
    c.leaseUntil = 0;
    c.notBefore = now;
    c.revokeAttempts = 0;
    return { connVersion: c.connVersion, v4Token: c.v4?.token ?? null, v3Token: c.v3?.token ?? null };
  }

  async finishDisconnect(uid: string, connVersion: number) {
    const c = this.conns.get(uid);
    if (c && c.connVersion === connVersion && c.status === 'disconnecting') this.conns.delete(uid);
  }

  async lease(uid: string, now: number, ms: number) {
    const c = this.conns.get(uid);
    if (!c || c.leaseUntil > now) return null;
    c.leaseUntil = now + ms;
    return { guard: { uid, generation: 1, connVersion: c.connVersion, authVersion: c.authVersion ?? 0 }, conn: { ...c } };
  }

  async update(g: PolarGuard, patch: Partial<PolarConnection>) {
    const c = this.conns.get(g.uid);
    if (!c || c.connVersion !== g.connVersion || (c.authVersion ?? 0) !== g.authVersion) return false;
    Object.assign(c, patch);
    return true;
  }

  async dueConnections(now: number, limit: number) {
    return [...this.conns.entries()]
      .filter(([, c]) => {
        if (c.sample || c.status === 'disconnecting' || c.notBefore > now) return false;
        const v4Healthy = Boolean(c.v4 && c.v4.status !== 'reconnect');
        const v3Healthy = Boolean(c.v3 && c.v3.status !== 'reconnect');
        return v4Healthy || v3Healthy;
      })
      .slice(0, limit)
      .map(([uid]) => uid);
  }

  async findUidByV3UserKey(userKey: string) {
    for (const [uid, c] of this.conns) {
      if (c.v3UserKey === userKey && c.status !== 'disconnecting') return uid;
    }
    return null;
  }
}

const jsonRes = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

describe('Polar mappers and data correctness', () => {
  it('maps Polar sports to Apple Health activity families', () => {
    expect(mapSportToApple('TRAIL_RUNNING')).toBe('Running');
    expect(mapSportToApple('STRENGTH_TRAINING')).toBe('Traditional Strength Training');
    expect(mapSportToApple('CROSS_COUNTRY_SKIING')).toBe('Cross Country Skiing');
    expect(mapSportToApple('ROAD_BIKING')).toBe('Cycling');
    expect(mapSportToApple('UNKNOWN_SPORT_XYZ')).toBe('Other');
  });

  it('maps v4 training sessions with laps, strength sets and Polar-native metrics', () => {
    const sports = new Map([['1', 'RUNNING'], ['15', 'STRENGTH_TRAINING']]);
    const w = mapV4Session({
      identifier: { id: 'sess-123' },
      startTime: '2026-12-10T07:30:00',
      stopTime: '2026-12-10T08:15:00',
      timezoneOffsetMinutes: 120,
      durationMillis: 2_700_000,
      distanceMeters: 8500,
      calories: 540,
      hrAvg: 152,
      hrMax: 174,
      trainingLoad: 92,
      trainingBenefit: 'TEMPO_TRAINING',
      recoveryTimeMillis: 54_000_000,
      sport: { id: '1' },
      product: { modelName: 'Polar Vantage V3' },
      trainingLoadReport: { cardioLoad: 88, muscleLoad: 42, perceivedLoad: 70 },
      exercises: [{
        runningIndex: 62,
        ascentMeters: 110,
        descentMeters: 105,
        laps: { laps: [{ durationMillis: 300_000, distanceMeters: 1000, statistics: { hrAvg: 150, hrMax: 160 } }] },
        strengthTrainingResults: {
          completedRounds: [{ completedSets: [{ exerciseName: 'Squat', repetitions: 8, weightKg: 80 }] }],
        },
      }],
    }, sports);
    expect(w).not.toBeNull();
    expect(w!.providerId).toBe('sess-123');
    expect(w!.actName).toBe('Running');
    expect(w!.sport).toBe('RUNNING');
    expect(w!.device).toBe('Polar Vantage V3');
    expect(w!.dur).toBe(2700);
    expect(w!.dist).toBe(8500);
    expect(w!.laps).toEqual([{ durationSec: 300, distanceM: 1000, hrAvgBpm: 150, hrMaxBpm: 160 }]);
    expect(w!.sets).toEqual([{ exercise: 'Squat', reps: 8, weightKg: 80 }]);
    expect(w!.metrics).toMatchObject({
      polar_training_load: 92,
      polar_training_benefit: 'TEMPO_TRAINING',
      polar_recovery_time_min: 900,
      polar_cardio_load: 88,
      polar_muscle_load: 42,
      polar_perceived_load: 70,
      polar_running_index: 62,
      polar_ascent_m: 110,
      polar_descent_m: 105,
    });
  });

  it('maps v3 exercises when v4 is not connected', () => {
    const w = mapV3Exercise({
      id: 'ex99',
      start_time: '2026-12-10T09:00:00',
      start_time_utc_offset: 60,
      duration: 'PT45M',
      distance: 10_000,
      calories: 620,
      detailed_sport_info: 'RUNNING',
      heart_rate: { average: 155, maximum: 178 },
      device: 'Polar Pacer Pro',
      training_load: 105,
    });
    expect(w).toMatchObject({
      providerId: 'ex99', actName: 'Running', dur: 2700, dist: 10_000, en: 620, hrAvg: 155, hrMax: 178, device: 'Polar Pacer Pro',
    });
  });

  it('never sums Polar steps across multiple devices and deduplicates overlapping minute buckets', () => {
    const steps = selectPolarDaySteps([
      {
        deviceReference: { deviceId: 'WATCH_A' },
        activitySamples: [
          { stepSamples: { startTime: '08:00:00', interval: '60000', steps: [100, 120, 80, 50] } },
          // Overlapping minute 08:01 (120 vs 110 -> keeps 120)
          { stepSamples: { startTime: '08:01:00', interval: '60000', steps: [110] } },
        ],
      },
      {
        deviceReference: { deviceId: 'BAND_B' },
        activitySamples: [
          { stepSamples: { startTime: '08:00:00', interval: '60000', steps: [95, 115] } },
        ],
      },
    ]);
    // WATCH_A has 4 active minutes (350 steps), BAND_B has 2 active minutes (210 steps) -> picks WATCH_A only (350, never 560).
    expect(steps).toBe(350);
  });

  it('maps Nightly Recharge RMSSD to hrvRmssd (never hrv), sleep stages, Cardio Load and SleepWise', () => {
    const days = mergePolarDays({
      v4Sleeps: [{
        sleepDate: '2026-12-10',
        sleepEvaluation: {
          asleepDuration: 'PT7H30M',
          phaseDurations: { deep: 'PT1H30M', rem: 'PT2H', light: 'PT4H', wake: 'PT20M' },
          analysis: { efficiencyPercent: 92.4, continuityIndex: 4.1 },
        },
        sleepScore: { sleepScore: 84 },
      }],
      v4Recharge: [{
        sleepResultDate: '2026-12-10',
        meanNightlyRecoveryRmssd: 68.5,
        meanNightlyRecoveryRri: 1020,
        meanNightlyRecoveryRespirationInterval: 4000, // 15 breaths/min
        ansStatus: 4.2,
        ansRate: 4,
        recoveryIndicator: 5,
      }],
      v4Calendar: [{
        physicalInformation: { dateTime: '2026-12-10T08:00:00', weight: 72.4, restingHeartRate: 49, vo2Max: 56, maximumHeartRate: 192, functionalThresholdPower: 280 },
      }],
      v4Temps: [{
        stopTime: '2026-12-10T07:00:00Z',
        temperatureMeasurementSamples: [{ temperatureCelsius: 36.4 }, { temperatureCelsius: 36.6 }],
      }],
      v3CardioLoad: [{ date: '2026-12-10', cardio_load: 75, cardio_load_ratio: 1.08, strain: 68, tolerance: 63, cardio_load_status: 'PRODUCTIVE' }],
      v3Alertness: [{ period_start_time: '2026-12-10T07:00:00', grade: 8.5, grade_classification: 'HIGH' }],
      v3Bedtime: [{ period_start_time: '2026-12-10T22:00:00', preferred_sleep_period_start_time: '2026-12-10T22:45:00', preferred_sleep_period_end_time: '2026-12-11T06:45:00', quality: 'GOOD' }],
    });
    expect(days).toHaveLength(1);
    const m = days[0]!.m;
    expect(m.hrvRmssd).toBe(68.5);
    expect(m.hrv).toBeUndefined(); // SDNN must never be populated from Polar RMSSD
    expect(m.respiratoryRate).toBe(15);
    expect(m.sleepAsleepMin).toBe(450);
    expect(m.sleepDeepMin).toBe(90);
    expect(m.sleepRemMin).toBe(120);
    expect(m.sleepCoreMin).toBe(240);
    expect(m.polar_sleep_score).toBe(84);
    expect(m.bodyMassKg).toBe(72.4);
    expect(m.restingHr).toBe(49);
    expect(m.vo2max).toBe(56);
    expect(m.polar_skin_temp_c).toBe(36.5);
    expect(m.polar_cardio_load).toBe(75);
    expect(m.polar_cardio_load_status).toBe('PRODUCTIVE');
    expect(m.polar_sleepwise_grade).toBe(8.5);
    expect(m.polar_sleepwise_bedtime_start).toBe('2026-12-10T22:45:00');
  });
});

describe('Polar OAuth connect (v4 + v3), webhooks and disconnect', () => {
  it('never requests profile:read or tests:read (ECG) on v4 and blocks reviewer/synthetic accounts', () => {
    expect(POLAR_V4_SCOPES).not.toContain('profile:read');
    expect(POLAR_V4_SCOPES).not.toContain('tests:read');
    expect(polarOfferedTo('krok-reviewer-directory', true, '')).toBe(false);
    expect(polarOfferedTo('synthetic-monitor', true, '')).toBe(false);
    expect(polarOfferedTo('user-1', true, '')).toBe(true);
    expect(polarOfferedTo('user-1', false, '')).toBe(false);
  });

  it('connects v4 then v3 preserving partial/combined states, rejects replayed state, and purges on disconnect', async () => {
    const store = new MemPolarStore();
    const env = makeEnv(1_700_000_000_000);
    const { meta, data } = env;
    const queued: string[] = [];
    const cfg = { v4ClientId: 'cid4', v4ClientSecret: 'sec4', v3ClientId: 'cid3', v3ClientSecret: 'sec3', redirectUri: 'https://krok.test/connect/polar/callback' };

    const client = new PolarClient(async (input) => {
      const url = String(input);
      if (url.includes('/oauth/token')) return jsonRes({ access_token: 'v4-acc', refresh_token: 'v4-ref', expires_in: 43200, scope: 'training_sessions:read sleep:read' });
      if (url.includes('/v2/oauth2/token')) return jsonRes({ access_token: 'v3-acc', expires_in: 31535999, x_user_id: 424242 });
      if (url.endsWith('/v3/users')) return jsonRes({ 'polar-user-id': 424242 }, 200);
      return jsonRes({}, 404);
    });

    // Step 1: v4 Full history
    const s4 = await startPolarConnect({ store, config: cfg, hit: async () => true, random: () => Buffer.alloc(32, 1) }, env.uid, { api: 'v4' }, true);
    expect(s4.authorizeUrl).toContain('https://auth.polar.com/oauth/authorize');
    const state4 = new URL(s4.authorizeUrl).searchParams.get('state')!;
    const ret4 = await polarCallback({ store, crypter: fakeCrypter, client, config: cfg, enqueueSync: async (u) => { queued.push(u); } }, { state: state4, code: 'code4' });
    expect(ret4).toBe('krok-connect://polar?status=ok&api=v4');
    // Replay rejected
    const replay = await polarCallback({ store, crypter: fakeCrypter, client, config: cfg, enqueueSync: async () => {} }, { state: state4, code: 'code4' });
    expect(replay).toBe('krok-connect://polar?status=error');

    const res4 = await polarConnectResult(store, env.uid, { attempt: s4.attempt }, true);
    expect(res4.status).toBe('ok');
    expect(res4.polar.history.connected).toBe(true);
    expect(res4.polar.live.connected).toBe(false);

    // Step 2: v3 Live sync (preserves v4!)
    const s3 = await startPolarConnect({ store, config: cfg, hit: async () => true, random: () => Buffer.alloc(32, 2) }, env.uid, { api: 'v3' }, true);
    expect(s3.authorizeUrl).toContain('https://flow.polar.com/oauth2/authorization');
    const state3 = new URL(s3.authorizeUrl).searchParams.get('state')!;
    const ret3 = await polarCallback({ store, crypter: fakeCrypter, client, config: cfg, enqueueSync: async (u) => { queued.push(u); } }, { state: state3, code: 'code3' });
    expect(ret3).toBe('krok-connect://polar?status=ok&api=v3');

    const st = await polarStatus(store, env.uid, true);
    expect(st.connected).toBe(true);
    expect(st.history.connected).toBe(true);
    expect(st.live.connected).toBe(true);
    expect(queued).toEqual([env.uid, env.uid]);

    // Webhook verifies HMAC signature and queues sync
    const rawBody = Buffer.from(JSON.stringify({ event: 'EXERCISE', user_id: 424242, entity_id: 'e1' }));
    const sig = createHmac('sha256', 'wh-secret').update(rawBody).digest('hex');
    expect(verifyPolarWebhookSignature(rawBody, sig, 'wh-secret')).toBe(true);
    const ping = await handlePolarWebhook({ store, secret: 'wh-secret', enqueueSync: async () => {} }, { 'polar-webhook-event': 'PING' }, Buffer.from('{}'));
    expect(ping.status).toBe(200);
    const bad = await handlePolarWebhook({ store, secret: 'wh-secret', enqueueSync: async () => {} }, { 'polar-webhook-signature': 'deadbeef' }, rawBody);
    expect(bad.status).toBe(401);
    const good = await handlePolarWebhook({ store, secret: 'wh-secret', enqueueSync: async (u) => { queued.push(`wh:${u}`); } }, { 'polar-webhook-signature': sig }, rawBody);
    expect(good.status).toBe(200);
    expect(queued.at(-1)).toBe(`wh:${env.uid}`);
    expect(store.conns.get(env.uid)?.v3UserKey).toBe(polarUserKey('424242'));

    // Disconnect purges stored Polar records immediately
    meta.connections.set(`${env.uid}/polar`, 1);
    await putRecords({ meta, data, now: () => 1_700_000_000_000 }, {
      uid: env.uid, provider: 'polar', label: 'Polar', connVersion: 1, generation: 1,
      days: [{ day: '2026-12-10', m: { hrvRmssd: 65 } }],
    });
    expect(await meta.getManifest(env.uid, extType('polar', 'daily'))).not.toBeNull();
    await disconnectPolar({ store, sources: { meta, data }, enqueueRevoke: async (u) => { queued.push(`rev:${u}`); } }, env.uid);
    expect(await meta.getManifest(env.uid, extType('polar', 'daily'))).toBeNull();
    expect((await polarStatus(store, env.uid, true)).connected).toBe(false);
  });
});

describe('Polar sync, deletion reconciliation (workouts + days) and revoke', () => {
  it('syncs v4 + v3, refreshes expired v4 tokens, reconciles deleted workouts and days, and revokes on disconnect', async () => {
    const store = new MemPolarStore();
    const nowMs = Date.parse('2026-12-15T12:00:00Z');
    const env = makeEnv(nowMs);
    const { meta, data, uid } = env;
    meta.connections.set(`${uid}/polar`, 1);

    await store.connectV4(uid, {
      token: await fakeCrypter.encrypt(uid, JSON.stringify({ accessToken: 'old-acc', refreshToken: 'ref-1', expiresAt: nowMs - 1000 })),
      scope: [...POLAR_V4_SCOPES],
    }, nowMs);
    await store.connectV3(uid, {
      token: await fakeCrypter.encrypt(uid, JSON.stringify({ accessToken: 'v3-acc', xUserId: '777' })),
      userKey: polarUserKey('777'),
    }, nowMs);
    // Mark initialDone true so routine 7-day sync runs directly
    store.conns.get(uid)!.v4!.initialDone = true;

    let deletedAtPolar = false;
    let refreshed = false;
    let deregistered = false;
    let revokedV4 = false;

    const client = new PolarClient(async (input, init) => {
      const url = String(input);
      if (url.includes('/oauth/token')) {
        refreshed = true;
        return jsonRes({ access_token: 'new-acc', refresh_token: 'ref-2', expires_in: 43200, scope: 'training_sessions:read' });
      }
      if (url.includes('/oauth/revoke')) { revokedV4 = true; return jsonRes({}, 200); }
      if (url.endsWith('/v3/users/777') && init?.method === 'DELETE') { deregistered = true; return jsonRes(null, 204); }
      if (url.includes('/v4/data/sports/list')) return jsonRes({ sports: [{ id: { id: '1' }, name: 'RUNNING' }] });
      if (url.includes('/v4/data/training-sessions/list')) {
        if (deletedAtPolar) return jsonRes({ trainingSessions: [] });
        return jsonRes({
          trainingSessions: [{
            identifier: { id: 'w1' }, startTime: '2026-12-12T08:00:00Z', stopTime: '2026-12-12T08:30:00Z',
            durationMillis: 1_800_000, distanceMeters: 5000, calories: 350, hrAvg: 148, hrMax: 165, sport: { id: '1' },
          }],
        });
      }
      if (url.includes('/v4/data/sleeps')) {
        if (deletedAtPolar) return jsonRes({ nightSleeps: [] });
        return jsonRes({
          nightSleeps: [{ sleepDate: '2026-12-12', sleepEvaluation: { asleepDuration: 'PT7H' }, sleepScore: { sleepScore: 81 } }],
        });
      }
      if (url.includes('/v4/data/nightly-recharge-results')) return jsonRes({ nightlyRechargeResults: { nightlyRechargeResults: [] } });
      if (url.includes('/v4/data/activity/list')) return jsonRes({ activities: { activityDays: [] } });
      if (url.includes('/v4/data/calendar/list')) return jsonRes({ data: { entries: [] } });
      if (url.includes('/v4/data/temperature-measurements')) return jsonRes({ temperatureMeasurementPeriod: [] });
      if (url.includes('/v3/users/cardio-load')) {
        if (deletedAtPolar) return jsonRes([]);
        return jsonRes([{ date: '2026-12-12', cardio_load: 64, cardio_load_status: 'MAINTAINING' }]);
      }
      if (url.includes('/v3/users/sleepwise/')) return jsonRes([]);
      return jsonRes({}, 404);
    });

    const cfg = { v4ClientId: 'cid4', v4ClientSecret: 'sec4', v3ClientId: 'cid3', v3ClientSecret: 'sec3' };
    const syncDeps = { store, sources: { meta, data, now: () => nowMs }, crypter: fakeCrypter, client, config: cfg, now: () => nowMs, sleep: async () => {} };

    // First sync: imports workout w1 and day 2026-12-12 (with v4 sleep + v3 Cardio Load!)
    const r1 = await syncPolarUser(syncDeps, uid);
    expect(r1.outcome).toBe('ok');
    expect(refreshed).toBe(true);
    expect(r1.workouts).toBe(1);
    expect(r1.days).toBe(1);

    const qDeps = { meta, data, uid, tz: 'UTC', now: () => nowMs };
    const ws1 = await getWorkouts(qDeps, { start_date: '2026-12-10', end_date: '2026-12-15' });
    expect((ws1.workouts as { id: string; source: string }[]).map((w) => [w.id, w.source])).toEqual([['polar:w1', 'Polar']]);
    const wDetail = await getWorkout(qDeps, { workout_id: 'polar:w1' });
    expect(wDetail.service_summary).toBeDefined();

    const dc1 = await getDailyContext(qDeps, { start_date: '2026-12-10', end_date: '2026-12-15' });
    const polarDays1 = (dc1.other_sources as { source: string; days: Record<string, unknown>[] }[])[0]!.days;
    expect(polarDays1).toHaveLength(1);
    expect(polarDays1[0]).toMatchObject({ date: '2026-12-12', sleepAsleepMin: 420, polar_sleep_score: 81, polar_cardio_load: 64 });

    // Second sync: workout w1 and day 2026-12-12 deleted at Polar -> both tombstoned!
    deletedAtPolar = true;
    const r2 = await syncPolarUser({ ...syncDeps, sources: { meta, data, now: () => nowMs + 60_000 }, now: () => nowMs + 60_000 }, uid);
    expect(r2.outcome).toBe('ok');
    expect(r2.removedWorkouts).toBe(1);
    expect(r2.removedDays).toBe(1);

    const ws2 = await getWorkouts(qDeps, { start_date: '2026-12-10', end_date: '2026-12-15' });
    expect(ws2.workouts).toEqual([]);
    const dc2 = await getDailyContext(qDeps, { start_date: '2026-12-10', end_date: '2026-12-15' });
    expect(dc2.other_sources).toBeUndefined();

    // Revoke after disconnect calls both v3 deregister and v4 revoke
    await store.beginDisconnect(uid, nowMs + 120_000);
    const rev = await revokePolarUser(syncDeps, uid);
    expect(rev).toBe('done');
    expect(deregistered).toBe(true);
    expect(revokedV4).toBe(true);
    expect(store.conns.has(uid)).toBe(false);
  });

  it('classifies HTTP 401/403 as unauthorized/forbidden', async () => {
    const client = new PolarClient(async () => jsonRes({}, 403));
    await expect(client.listSports('tok')).rejects.toMatchObject({ name: 'PolarError', code: 'forbidden' });
    const c429 = new PolarClient(async () => jsonRes({}, 429, { 'Retry-After': '120' }));
    await expect(c429.listSports('tok')).rejects.toBeInstanceOf(PolarError);
  });

  it('preserves earlier v4 daily metrics when v3 returns out-of-window dates and keeps workout/day counts stable on repeat syncs', async () => {
    const store = new MemPolarStore();
    const nowMs = Date.parse('2026-12-15T12:00:00Z');
    const env = makeEnv(nowMs);
    const { meta, data, uid } = env;
    meta.connections.set(`${uid}/polar`, 1);

    // Pre-seed an earlier day (2026-12-01, outside the 7-day routine window) with full v4 sleep + RMSSD
    await putRecords({ meta, data, now: () => nowMs - 86_400_000 }, {
      uid, provider: 'polar', label: 'Polar', connVersion: 1, generation: 1,
      days: [{ day: '2026-12-01', m: { sleepAsleepMin: 460, hrvRmssd: 72, polar_sleep_score: 88 } }],
    });

    await store.connectV4(uid, {
      token: await fakeCrypter.encrypt(uid, JSON.stringify({ accessToken: 'v4-acc', refreshToken: 'ref', expiresAt: nowMs + 3_600_000 })),
      scope: [...POLAR_V4_SCOPES],
    }, nowMs);
    await store.connectV3(uid, {
      token: await fakeCrypter.encrypt(uid, JSON.stringify({ accessToken: 'v3-acc', xUserId: '777' })),
      userKey: polarUserKey('777'),
    }, nowMs);
    store.conns.get(uid)!.v4!.initialDone = true;

    const client = new PolarClient(async (input) => {
      const url = String(input);
      if (url.includes('/v4/data/sports/list')) return jsonRes({ sports: [{ id: { id: '1' }, name: 'RUNNING' }] });
      if (url.includes('/v4/data/training-sessions/list')) {
        return jsonRes({
          trainingSessions: [{
            identifier: { id: 'w1' }, startTime: '2026-12-12T08:00:00Z', stopTime: '2026-12-12T08:30:00Z',
            durationMillis: 1_800_000, distanceMeters: 5000, calories: 350, hrAvg: 148, hrMax: 165, sport: { id: '1' },
          }],
        });
      }
      if (url.includes('/v4/data/sleeps')) return jsonRes({ nightSleeps: [{ sleepDate: '2026-12-12', sleepEvaluation: { asleepDuration: 'PT7H' } }] });
      if (url.includes('/v4/data/nightly-recharge-results')) return jsonRes({ nightlyRechargeResults: { nightlyRechargeResults: [] } });
      if (url.includes('/v4/data/activity/list')) return jsonRes({ activities: { activityDays: [] } });
      if (url.includes('/v4/data/calendar/list')) return jsonRes({ data: { entries: [] } });
      if (url.includes('/v4/data/temperature-measurements')) return jsonRes({ temperatureMeasurementPeriod: [] });
      // v3 returns an older date (2026-12-01) outside the 7-day v4 window, plus an in-window date (2026-12-12)
      if (url.includes('/v3/users/cardio-load')) {
        return jsonRes([
          { date: '2026-12-01', cardio_load: 50, cardio_load_status: 'MAINTAINING' },
          { date: '2026-12-12', cardio_load: 64, cardio_load_status: 'PRODUCTIVE' },
        ]);
      }
      if (url.includes('/v3/users/sleepwise/')) return jsonRes([]);
      return jsonRes({}, 404);
    });

    const cfg = { v4ClientId: 'cid4', v4ClientSecret: 'sec4', v3ClientId: 'cid3', v3ClientSecret: 'sec3' };
    const syncDeps = { store, sources: { meta, data, now: () => nowMs }, crypter: fakeCrypter, client, config: cfg, now: () => nowMs, sleep: async () => {} };

    await syncPolarUser(syncDeps, uid);
    // Earlier v4 day 2026-12-01 MUST keep its v4 sleep & RMSSD (never overwritten by v3-only cardio_load)
    const dc = await getDailyContext({ meta, data, uid, tz: 'UTC', now: () => nowMs }, { start_date: '2026-12-01', end_date: '2026-12-15' });
    const polarDays = (dc.other_sources as { source: string; days: Record<string, unknown>[] }[])[0]!.days;
    const dec1 = polarDays.find((d) => d.date === '2026-12-01');
    expect(dec1).toMatchObject({ date: '2026-12-01', sleepAsleepMin: 460, hrvRmssd: 72, polar_sleep_score: 88 });

    // Repeating routine sync with the same workout & day must NOT inflate conn.workouts / conn.days
    const c1 = store.conns.get(uid)!;
    expect(c1.workouts).toBe(1);
    expect(c1.days).toBe(1);
    await syncPolarUser({ ...syncDeps, sources: { meta, data, now: () => nowMs + 60_000 }, now: () => nowMs + 60_000 }, uid);
    const c2 = store.conns.get(uid)!;
    expect(c2.workouts).toBe(1);
    expect(c2.days).toBe(1);
  });

  it('fences in-flight v4 sync when v3 connects mid-sync via authVersion', async () => {
    const store = new MemPolarStore();
    const nowMs = Date.parse('2026-12-15T12:00:00Z');
    const env = makeEnv(nowMs);
    const { meta, data, uid } = env;
    meta.connections.set(`${uid}/polar`, 1);

    await store.connectV4(uid, {
      token: await fakeCrypter.encrypt(uid, JSON.stringify({ accessToken: 'v4-acc', refreshToken: 'ref', expiresAt: nowMs + 3_600_000 })),
      scope: [...POLAR_V4_SCOPES],
    }, nowMs);
    store.conns.get(uid)!.v4!.initialDone = true;

    const client = new PolarClient(async (input) => {
      const url = String(input);
      if (url.includes('/v4/data/sports/list')) {
        // Simulate v3 connecting while v4 sync is in flight
        await store.connectV3(uid, {
          token: await fakeCrypter.encrypt(uid, JSON.stringify({ accessToken: 'v3-new', xUserId: '888' })),
          userKey: polarUserKey('888'),
        }, nowMs + 100);
        return jsonRes({ sports: [] });
      }
      if (url.includes('/v4/data/training-sessions/list')) return jsonRes({ trainingSessions: [] });
      if (url.includes('/v4/data/sleeps')) return jsonRes({ nightSleeps: [] });
      if (url.includes('/v4/data/nightly-recharge-results')) return jsonRes({ nightlyRechargeResults: { nightlyRechargeResults: [] } });
      if (url.includes('/v4/data/activity/list')) return jsonRes({ activities: { activityDays: [] } });
      if (url.includes('/v4/data/calendar/list')) return jsonRes({ data: { entries: [] } });
      if (url.includes('/v4/data/temperature-measurements')) return jsonRes({ temperatureMeasurementPeriod: [] });
      return jsonRes({}, 404);
    });

    const cfg = { v4ClientId: 'cid4', v4ClientSecret: 'sec4', v3ClientId: 'cid3', v3ClientSecret: 'sec3' };
    const r = await syncPolarUser({ store, sources: { meta, data, now: () => nowMs }, crypter: fakeCrypter, client, config: cfg, now: () => nowMs, sleep: async () => {} }, uid);
    expect(r.outcome).toBe('discarded');
    // Newly connected v3 must remain intact
    expect(store.conns.get(uid)?.v3).not.toBeNull();
    expect(store.conns.get(uid)?.v3UserKey).toBe(polarUserKey('888'));
  });

  it('keeps scheduling partial-reconnect connections and revokes tokens directly on account deletion', async () => {
    const store = new MemPolarStore();
    const nowMs = Date.parse('2026-12-15T12:00:00Z');
    const env = makeEnv(nowMs);
    const { meta, data, uid } = env;

    await store.connectV4(uid, {
      token: await fakeCrypter.encrypt(uid, JSON.stringify({ accessToken: 'v4-acc', refreshToken: 'ref-del', expiresAt: nowMs + 3_600_000 })),
      scope: [...POLAR_V4_SCOPES],
    }, nowMs);
    await store.connectV3(uid, {
      token: await fakeCrypter.encrypt(uid, JSON.stringify({ accessToken: 'v3-acc', xUserId: '999' })),
      userKey: polarUserKey('999'),
    }, nowMs);

    // One half needs reconnect while the other is healthy -> still scheduled
    const conn = store.conns.get(uid)!;
    conn.status = 'reconnect';
    conn.v3!.status = 'reconnect';
    conn.v4!.status = 'ok';
    expect(await store.dueConnections(nowMs, 10)).toEqual([uid]);

    // Both halves need reconnect -> no longer scheduled
    conn.v4!.status = 'reconnect';
    expect(await store.dueConnections(nowMs, 10)).toEqual([]);

    // Account deletion captures encrypted tokens and revokes them directly even after connection doc is deleted
    let capturedTokens: { v4Token: string | null; v3Token: string | null } | undefined;
    await disconnectPolar({
      store,
      sources: { meta, data },
      enqueueRevoke: async (_u, tokens) => { capturedTokens = tokens; },
      throwOnQueueError: true,
    }, uid);
    expect(capturedTokens?.v4Token).toBeTruthy();
    expect(capturedTokens?.v3Token).toBeTruthy();

    // Simulate purgeUserData deleting the connection doc before the task runs
    store.conns.delete(uid);

    let deregistered = false;
    let revokedV4 = false;
    const client = new PolarClient(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/v3/users/999') && init?.method === 'DELETE') { deregistered = true; return jsonRes(null, 204); }
      if (url.includes('/oauth/revoke')) { revokedV4 = true; return jsonRes({}, 200); }
      return jsonRes({}, 404);
    });

    await revokePolarTokens(
      { crypter: fakeCrypter, client, config: { v4ClientId: 'cid4', v4ClientSecret: 'sec4', v3ClientId: 'cid3', v3ClientSecret: 'sec3' } },
      uid,
      capturedTokens!,
    );
    expect(deregistered).toBe(true);
    expect(revokedV4).toBe(true);
  });
});
