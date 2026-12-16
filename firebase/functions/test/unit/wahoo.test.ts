import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { WahooClient, WahooError } from '../../src/wahoo/client.js';
import {
  disconnectWahoo,
  startWahooConnect,
  stateHash,
  wahooBeforeDelete,
  wahooCallback,
  wahooConnectResult,
  wahooOfferedTo,
  wahooStatus,
} from '../../src/wahoo/connect.js';
import { mapWahooPowerZones, mapWahooWorkout, parseWahooNumber } from '../../src/wahoo/map.js';
import type { WahooConnectAttempt, WahooConnection, WahooStore } from '../../src/wahoo/store.js';
import { handleWahooWebhook, revokeWahooToken, revokeWahooUser, syncWahooUser } from '../../src/wahoo/sync.js';
import type { Crypter } from '../../src/finalsurge/crypto.js';
import { DirBlobs, MemoryMeta } from '../helpers/memory.js';
import { extType } from '../../src/sources/store.js';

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

class MemoryWahooStore implements WahooStore {
  conns = new Map<string, WahooConnection>();
  attempts = new Map<string, WahooConnectAttempt>();
  generations = new Map<string, number>();

  async getConnection(uid: string) { return this.conns.get(uid) ?? null; }
  async createAttempt(h: string, a: WahooConnectAttempt) { this.attempts.set(h, { ...a }); }
  async takeAttempt(h: string, now: number) {
    const a = this.attempts.get(h);
    if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
    this.attempts.set(h, { ...a, status: 'used' });
    return a;
  }
  async finishAttempt(h: string, status: WahooConnectAttempt['status'], error: string | null) {
    const a = this.attempts.get(h);
    if (a) this.attempts.set(h, { ...a, status, error });
  }
  async getAttempt(h: string) { return this.attempts.get(h) ?? null; }
  async connect(uid: string, init: { tokens: string; providerUserId: string; scope: string[] }, now: number) {
    const prev = this.conns.get(uid);
    const prevVersion = prev?.connVersion ?? 0;
    const connVersion = prevVersion + 1;
    const generation = this.generations.get(uid) ?? 1;
    this.conns.set(uid, {
      provider: 'wahoo', connVersion, providerUserId: init.providerUserId, tokens: init.tokens, scope: init.scope,
      status: 'syncing', errorCode: null, connectedAt: now, lastSyncAt: null, lastAttemptAt: null,
      lastFullReconcileAt: null, initialDone: false, notBefore: 0, failures: 0, leaseUntil: 0,
      workouts: 0, days: 0, knownWorkoutIds: {},
    });
    return { guard: { uid, generation, connVersion }, prevVersion };
  }
  async beginDisconnect(uid: string, now: number) {
    const c = this.conns.get(uid);
    if (!c || c.status === 'disconnected') return null;
    const oldVersion = c.connVersion;
    const disconnectVersion = oldVersion + 1;
    const hasTokens = typeof c.tokens === 'string' && c.tokens.length > 0 && !c.sample;
    this.conns.set(uid, {
      ...c, status: 'disconnecting', connVersion: disconnectVersion, providerUserId: null,
      tokens: hasTokens ? c.tokens : null, knownWorkoutIds: {}, workouts: 0, days: 0,
      notBefore: now, leaseUntil: 0, revokeAttempts: 0,
    });
    return { oldVersion, disconnectVersion, hasTokens };
  }
  async updateDisconnecting(uid: string, disconnectVersion: number, patch: Partial<Pick<WahooConnection, 'tokens' | 'revokeAttempts'>>) {
    const c = this.conns.get(uid);
    if (c && c.status === 'disconnecting' && c.connVersion === disconnectVersion) {
      this.conns.set(uid, { ...c, ...patch });
    }
  }
  async finishDisconnect(uid: string, disconnectVersion: number) {
    const c = this.conns.get(uid);
    if (c && c.status === 'disconnecting' && c.connVersion === disconnectVersion) {
      this.conns.set(uid, {
        ...c, status: 'disconnected', providerUserId: null, tokens: null, knownWorkoutIds: {},
        workouts: 0, days: 0, leaseUntil: 0, notBefore: Number.MAX_SAFE_INTEGER,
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
  async update(g: { uid: string; generation: number; connVersion: number }, patch: Partial<WahooConnection>) {
    const c = this.conns.get(g.uid);
    if (!c || c.connVersion !== g.connVersion || (this.generations.get(g.uid) ?? 1) !== g.generation) return false;
    this.conns.set(g.uid, { ...c, ...patch });
    return true;
  }
  async dueConnections(now: number, limit: number) {
    const out: string[] = [];
    for (const [uid, c] of this.conns) {
      if (c.notBefore <= now && c.status !== 'reconnect' && c.status !== 'disconnecting' && c.status !== 'disconnected' && !c.sample && c.leaseUntil <= now) {
        out.push(uid);
      }
      if (out.length >= limit) break;
    }
    return out;
  }
  async findUidByProviderUserId(providerUserId: string) {
    for (const [uid, c] of this.conns) {
      if (c.providerUserId === providerUserId && c.status !== 'disconnected' && c.status !== 'disconnecting' && !c.sample) {
        return uid;
      }
    }
    return null;
  }
}

function jsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

describe('wahoo mapper', () => {
  it('parses Wahoo decimal strings and numbers safely', () => {
    assert.equal(parseWahooNumber('24909.71'), 24909.71);
    assert.equal(parseWahooNumber(150), 150);
    assert.equal(parseWahooNumber('  '), null);
    assert.equal(parseWahooNumber(null), null);
    assert.equal(parseWahooNumber('not-a-number'), null);
  });

  it('maps completed Wahoo ride without storing FIT/GPS and converts work to kJ', () => {
    const w = mapWahooWorkout({
      id: 56519,
      starts: '2026-12-10T09:00:00.000Z',
      minutes: 60,
      name: 'Morning Ride',
      workout_type_id: 15,
      workout_summary: {
        id: 8297,
        ascent_accum: '450.00',
        cadence_avg: '88.50',
        calories_accum: '840.00',
        distance_accum: '34200.50',
        duration_active_accum: '3600.00',
        duration_paused_accum: '120.00',
        duration_total_accum: '3720.00',
        heart_rate_avg: '148.20',
        power_bike_np_last: '232.00',
        power_bike_tss_last: '82.40',
        power_avg: '215.00',
        speed_avg: '9.50',
        work_accum: '774000.00',
        time_zone: 'America/Toronto',
        manual: false,
        edited: true,
        fitness_app_id: 6,
      },
    });
    assert.ok(w);
    assert.equal(w.providerId, '56519');
    assert.equal(w.actName, 'Cycling');
    assert.equal(w.sport, 'biking_road');
    assert.equal(w.dur, 3600);
    assert.equal(w.e - w.s, 3720_000);
    assert.equal(w.dist, 34200.5);
    assert.equal(w.en, 840);
    assert.equal(w.hrAvg, 148.2);
    assert.equal(w.tz, 'America/Toronto');
    assert.deepEqual(w.metrics, {
      wahoo_ascent_m: 450,
      wahoo_cadence_avg_rpm: 88.5,
      wahoo_power_avg_w: 215,
      wahoo_power_np_w: 232,
      wahoo_power_tss: 82.4,
      wahoo_speed_avg_mps: 9.5,
      wahoo_work_kj: 774,
      wahoo_duration_paused_s: 120,
      wahoo_edited: true,
    });
  });

  it('skips incomplete workouts and third-party workouts (fitness_app_id >= 1000)', () => {
    assert.equal(mapWahooWorkout({ id: 1, starts: '2026-12-10T09:00:00Z', workout_summary: null }), null);
    assert.equal(
      mapWahooWorkout({
        id: 2,
        starts: '2026-12-10T09:00:00Z',
        workout_type_id: 0,
        workout_summary: { id: 9, duration_active_accum: '1800', fitness_app_id: 1002 },
      }),
      null,
    );
  });

  it('maps power zones preferring cycling family and latest updated_at', () => {
    const days = mapWahooPowerZones([
      { id: 1, workout_type_family_id: 1, ftp: 300, updated_at: '2026-12-12T10:00:00Z' },
      {
        id: 2, workout_type_family_id: 0, ftp: 265, critical_power: 258, zone_count: 7,
        zone_1: 145, zone_2: 199, zone_3: 238, zone_4: 278, zone_5: 318, zone_6: 397,
        updated_at: '2026-12-11T08:00:00Z',
      },
    ], '2026-12-15');
    assert.equal(days.length, 1);
    assert.equal(days[0]!.day, '2026-12-11');
    assert.equal(days[0]!.m.wahoo_ftp_w, 265);
    assert.equal(days[0]!.m.wahoo_critical_power_w, 258);
    assert.equal(days[0]!.m.wahoo_power_zone_4_w, 278);
  });
});

describe('wahoo connect, sync, disconnect, and webhook', () => {
  it('enforces rollout flag and never offers to synthetic monitor', () => {
    assert.equal(wahooOfferedTo('synthetic-monitor', true, ''), false);
    assert.equal(wahooOfferedTo('user-1', false, ''), false);
    assert.equal(wahooOfferedTo('user-1', true, ''), true);
  });

  it('completes OAuth connect, syncs workouts & power zones, tombstones deletions, and revokes on disconnect', async () => {
    const store = new MemoryWahooStore();
    const meta = new MemoryMeta();
    meta.addUser('u1');
    const data = new DirBlobs();
    const crypter = fakeCrypter();
    const now = Date.parse('2026-12-15T12:00:00Z');
    const enqueued: string[] = [];
    const revoked: string[] = [];
    let workoutListCall = 0;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/oauth/token')) {
        return jsonResp({ access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 7200 });
      }
      if (url.endsWith('/v1/user')) {
        return jsonResp({ id: 60462, email: 'ignored@example.com', first: 'Ignored' });
      }
      if (url.includes('/v1/workouts')) {
        workoutListCall++;
        if (workoutListCall === 1) {
          return jsonResp({
            workouts: [
              {
                id: 101, starts: '2026-12-14T08:00:00Z', workout_type_id: 12,
                workout_summary: { id: 201, duration_active_accum: '3000', distance_accum: '25000', power_avg: '210', fitness_app_id: 1 },
              },
              {
                id: 102, starts: '2026-12-13T08:00:00Z', workout_type_id: 0,
                workout_summary: { id: 202, duration_active_accum: '1800', distance_accum: '15000', fitness_app_id: 1 },
              },
            ],
            total: 2, page: 1, per_page: 50,
          });
        }
        return jsonResp({
          workouts: [
            {
              id: 101, starts: '2026-12-14T08:00:00Z', workout_type_id: 12,
              workout_summary: { id: 201, duration_active_accum: '3000', distance_accum: '25000', power_avg: '215', fitness_app_id: 1 },
            },
          ],
          total: 1, page: 1, per_page: 50,
        });
      }
      if (url.endsWith('/v1/power_zones')) {
        return jsonResp([{ id: 1, workout_type_family_id: 0, ftp: 270, updated_at: '2026-12-14T00:00:00Z' }]);
      }
      if (url.endsWith('/v1/permissions') && init?.method === 'DELETE') {
        revoked.push(String((init.headers as Record<string, string>)?.Authorization ?? ''));
        return new Response(null, { status: 204 });
      }
      return new Response('not found', { status: 404 });
    };

    const client = new WahooClient(fakeFetch, () => now);
    const config = { clientId: 'cid', clientSecret: 'csec', redirectUri: 'https://krok.app/connect/wahoo/callback' };

    const started = await startWahooConnect(
      { store, config, hit: async () => true, now: () => now, random: () => Buffer.alloc(32, 7) },
      'u1',
      true,
    );
    const state = new URL(started.authorizeUrl).searchParams.get('state')!;
    assert.equal(stateHash(state), started.attempt);
    assert.equal(new URL(started.authorizeUrl).searchParams.get('scope'), 'user_read workouts_read power_zones_read offline_data');

    const redirect = await wahooCallback(
      { store, sources: { meta, data }, crypter, client, config, enqueueSync: async (u) => { enqueued.push(u); }, now: () => now },
      { state, code: 'auth-code-1' },
    );
    assert.equal(redirect, 'krok-connect://wahoo?status=ok');
    assert.deepEqual(enqueued, ['u1']);

    const res = await wahooConnectResult(store, 'u1', { attempt: started.attempt }, true, () => now);
    assert.equal(res.status, 'ok');
    assert.equal(res.wahoo.connected, true);

    // Webhook routes by providerUserId (60462)
    assert.equal(await handleWahooWebhook({ store, expectedToken: 'secret-tok', enqueueSync: async (u) => { enqueued.push(u); } }, { webhook_token: 'wrong', event_type: 'workout_summary', user: { id: 60462 } }), 401);
    assert.equal(await handleWahooWebhook({ store, expectedToken: 'secret-tok', enqueueSync: async (u) => { enqueued.push(u); } }, { webhook_token: 'secret-tok', event_type: 'workout_summary', user: { id: 60462 } }), 200);
    assert.deepEqual(enqueued, ['u1', 'u1']);

    // Initial sync
    meta.connections.set('u1/wahoo', 1);
    const s1 = await syncWahooUser({ store, sources: { meta, data, now: () => now }, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => now }, 'u1');
    assert.equal(s1, 'ok');
    const st1 = await wahooStatus(store, 'u1', true);
    assert.equal(st1.workouts, 2);
    assert.equal(st1.days, 1);

    // Second sync: workout 102 deleted -> tombstoned
    const later = now + 4 * 3_600_000;
    const s2 = await syncWahooUser({ store, sources: { meta, data, now: () => later }, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => later }, 'u1');
    assert.equal(s2, 'ok');
    const st2 = await wahooStatus(store, 'u1', true);
    assert.equal(st2.workouts, 1);
    const man = await meta.getManifest('u1', extType('wahoo', 'workout'));
    assert.ok(man?.files._tombstones?.length);

    // Disconnect purges data and revokes permissions
    const revokeQueue: { uid: string; v: number }[] = [];
    await disconnectWahoo(
      { store, sources: { meta, data }, enqueueRevoke: async (u, v) => { revokeQueue.push({ uid: u, v }); }, now: () => later },
      'u1',
    );
    assert.equal((await wahooStatus(store, 'u1', true)).connected, false);
    assert.equal(await meta.getManifest('u1', extType('wahoo', 'workout')), null);
    assert.equal(revokeQueue.length, 1);

    const revRes = await revokeWahooUser({ store, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => later }, 'u1', revokeQueue[0]!.v);
    assert.equal(revRes, 'done');
    assert.equal(revoked.length, 1);
    assert.equal(store.conns.get('u1')?.tokens, null);
    assert.equal(store.conns.get('u1')?.status, 'disconnected');
  });

  it('marks connection reconnect on 401 and handles account deletion revoke', async () => {
    const store = new MemoryWahooStore();
    const meta = new MemoryMeta();
    const data = new DirBlobs();
    const crypter = fakeCrypter();
    const now = Date.parse('2026-12-15T12:00:00Z');
    const tokens = await crypter.encrypt('u2', JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresAt: now + 3600_000 }));
    await store.connect('u2', { tokens, providerUserId: '999', scope: ['user_read', 'workouts_read'] }, now);

    const client401 = new WahooClient(async () => new Response('unauthorized', { status: 401 }), () => now);
    const out = await syncWahooUser({ store, sources: { meta, data, now: () => now }, crypter, client: client401, clientId: 'cid', clientSecret: 'csec', now: () => now }, 'u2');
    assert.equal(out, 'reconnect');
    assert.equal(store.conns.get('u2')?.status, 'reconnect');

    const queued: string[] = [];
    await wahooBeforeDelete({ store, enqueueRevokeToken: async (_u, t) => { queued.push(t); } }, 'u2');
    assert.equal(queued.length, 1);
    const revOut = await revokeWahooToken({ crypter, client: client401, clientId: 'cid', clientSecret: 'csec', now: () => now }, 'u2', queued[0]!);
    assert.equal(revOut, 'done');
  });

  it('respects 429 rate-limit reset header', async () => {
    const client = new WahooClient(async () => new Response('too many', { status: 429, headers: { 'X-RateLimit-Reset': '300' } }));
    await assert.rejects(
      () => client.listWorkouts('tok'),
      (err: unknown) => err instanceof WahooError && err.code === 'rate_limit' && err.retryAfterSec === 300,
    );
  });

  it('refreshes expired token and persists rotated grant before calling Wahoo API (10-token rule)', async () => {
    const store = new MemoryWahooStore();
    const meta = new MemoryMeta();
    meta.addUser('u3');
    const data = new DirBlobs();
    const crypter = fakeCrypter();
    const now = Date.parse('2026-12-15T12:00:00Z');
    const expired = await crypter.encrypt('u3', JSON.stringify({ accessToken: 'old-acc', refreshToken: 'old-ref', expiresAt: now - 1000 }));
    await store.connect('u3', { tokens: expired, providerUserId: '303', scope: ['user_read', 'workouts_read'] }, now);
    meta.connections.set('u3/wahoo', 1);

    const calls: string[] = [];
    const client = new WahooClient(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/oauth/token')) {
        return jsonResp({ access_token: 'new-acc', refresh_token: 'new-ref', expires_in: 7200 });
      }
      if (url.includes('/v1/workouts')) {
        // Verify rotated tokens were already persisted before the API call
        const persisted = JSON.parse(await crypter.decrypt('u3', store.conns.get('u3')!.tokens!));
        assert.equal(persisted.accessToken, 'new-acc');
        assert.equal(persisted.refreshToken, 'new-ref');
        return jsonResp({ workouts: [], total: 0, page: 1, per_page: 50 });
      }
      if (url.endsWith('/v1/power_zones')) return jsonResp([]);
      return new Response('not found', { status: 404 });
    }, () => now);

    const out = await syncWahooUser({ store, sources: { meta, data, now: () => now }, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => now }, 'u3');
    assert.equal(out, 'ok');
    assert.ok(calls.some((u) => u.endsWith('/oauth/token')));
    assert.ok(calls.some((u) => u.includes('/v1/workouts')));
  });

  it('fences in-flight sync when connVersion changes and never tombstones workout straddling cutoffMs', async () => {
    const store = new MemoryWahooStore();
    const meta = new MemoryMeta();
    meta.addUser('u4');
    const data = new DirBlobs();
    const crypter = fakeCrypter();
    const now = Date.parse('2026-12-15T12:00:00Z');
    const cutoffMs = now - 90 * 86_400_000;
    const tokens = await crypter.encrypt('u4', JSON.stringify({ accessToken: 'a4', refreshToken: 'r4', expiresAt: now + 3600_000 }));
    await store.connect('u4', { tokens, providerUserId: '404', scope: ['user_read', 'workouts_read'] }, now);
    meta.connections.set('u4/wahoo', 1);
    // Pre-seed a workout that starts 10 min BEFORE cutoffMs and ends 50 min AFTER cutoffMs
    const straddleStart = cutoffMs - 10 * 60_000;
    store.conns.get('u4')!.initialDone = true;
    store.conns.get('u4')!.lastFullReconcileAt = now;
    store.conns.get('u4')!.knownWorkoutIds = { 'straddle-1': straddleStart };

    const client = new WahooClient(async (input) => {
      const url = String(input);
      if (url.includes('/v1/workouts')) {
        return jsonResp({
          workouts: [{
            id: 999, starts: new Date(straddleStart).toISOString(), workout_type_id: 0,
            workout_summary: { id: 1, duration_active_accum: '3600', fitness_app_id: 1 },
          }],
          total: 1, page: 1, per_page: 50,
        });
      }
      if (url.endsWith('/v1/power_zones')) return jsonResp([]);
      return new Response('not found', { status: 404 });
    }, () => now);

    const s1 = await syncWahooUser({ store, sources: { meta, data, now: () => now }, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => now }, 'u4');
    assert.equal(s1, 'ok');
    assert.ok('straddle-1' in store.conns.get('u4')!.knownWorkoutIds, 'straddling workout must not be tombstoned');

    // Now simulate concurrent disconnect bumping connVersion in MemoryMeta before publish
    meta.connections.set('u4/wahoo', 2);
    const s2 = await syncWahooUser({ store, sources: { meta, data, now: () => now + 1000 }, crypter, client, clientId: 'cid', clientSecret: 'csec', now: () => now + 1000 }, 'u4');
    assert.equal(s2, 'skipped');
  });

  it('persists rotated tokens on revoke retry and finishes disconnect after MAX_REVOKE_ATTEMPTS', async () => {
    const store = new MemoryWahooStore();
    const crypter = fakeCrypter();
    const now = Date.parse('2026-12-15T12:00:00Z');
    const expired = await crypter.encrypt('u5', JSON.stringify({ accessToken: 'old', refreshToken: 'ref-once', expiresAt: now - 1000 }));
    await store.connect('u5', { tokens: expired, providerUserId: '505', scope: ['user_read'] }, now);
    const disc = await store.beginDisconnect('u5', now);
    assert.ok(disc);

    let refreshCount = 0;
    const client500 = new WahooClient(async (input) => {
      const url = String(input);
      if (url.endsWith('/oauth/token')) {
        refreshCount++;
        return jsonResp({ access_token: `acc-${refreshCount}`, refresh_token: `ref-${refreshCount}`, expires_in: 7200 });
      }
      if (url.endsWith('/v1/permissions')) return new Response('down', { status: 503 });
      return new Response('not found', { status: 404 });
    }, () => now);

    for (let i = 1; i <= 4; i++) {
      const r = await revokeWahooUser({ store, crypter, client: client500, clientId: 'cid', clientSecret: 'csec', now: () => now }, 'u5', disc.disconnectVersion);
      assert.equal(r, 'retry');
      assert.equal(store.conns.get('u5')?.revokeAttempts, i);
    }
    // Only 1 refresh happened because rotated non-expired token was persisted after attempt 1!
    assert.equal(refreshCount, 1);

    // 5th attempt exhausts MAX_REVOKE_ATTEMPTS and finishes disconnect, clearing tokens
    const finalRes = await revokeWahooUser({ store, crypter, client: client500, clientId: 'cid', clientSecret: 'csec', now: () => now }, 'u5', disc.disconnectVersion);
    assert.equal(finalRes, 'done');
    assert.equal(store.conns.get('u5')?.status, 'disconnected');
    assert.equal(store.conns.get('u5')?.tokens, null);
  });
});
