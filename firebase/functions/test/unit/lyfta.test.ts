import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Crypter } from '../../src/finalsurge/crypto.js';
import { LyftaClient, type LyftaWorkoutRaw } from '../../src/lyfta/client.js';
import { disconnectLyfta, lyftaCallback, lyftaConnectResult, lyftaOfferedTo, lyftaStatus, startLyftaConnect } from '../../src/lyfta/connect.js';
import { mapLyftaWorkout, parseLyftaDate, parseLyftaDuration } from '../../src/lyfta/map.js';
import type { LyftaAttemptStatus, LyftaConnectAttempt, LyftaConnection, LyftaStore, LyftaSyncGuard } from '../../src/lyfta/store.js';
import { syncLyftaUser } from '../../src/lyfta/sync.js';
import { getWorkout, getWorkouts } from '../../src/query/workouts.js';
import { extType } from '../../src/sources/store.js';
import { deps, makeEnv, upload } from '../helpers/memory.js';

const W = 'HKWorkoutTypeIdentifier';
const WATCH_ID = '11111111-1111-4111-8111-111111111111';

class FakeCrypter implements Crypter {
  async encrypt(uid: string, plaintext: string) { return `enc:${uid}:${plaintext}`; }
  async decrypt(uid: string, ciphertext: string) {
    const prefix = `enc:${uid}:`;
    if (!ciphertext.startsWith(prefix)) throw new Error('wrong_uid');
    return ciphertext.slice(prefix.length);
  }
}

class MemoryLyftaStore implements LyftaStore {
  conns = new Map<string, LyftaConnection>();
  attempts = new Map<string, LyftaConnectAttempt>();
  generations = new Map<string, number>();
  deleting = new Set<string>();
  onConnVersion?: (uid: string, v: number) => void;

  async getConnection(uid: string) { return this.conns.get(uid) ?? null; }
  async createAttempt(h: string, a: LyftaConnectAttempt) { this.attempts.set(h, { ...a }); }
  async takeAttempt(h: string, now: number) {
    const a = this.attempts.get(h);
    if (!a || a.status !== 'pending' || a.expiresAt < now) return null;
    a.status = 'used';
    return { ...a };
  }
  async finishAttempt(h: string, status: LyftaAttemptStatus, error: string | null) {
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
      provider: 'lyfta', connVersion, tokens: init.tokens, scope: init.scope,
      status: 'syncing', errorCode: null, connectedAt: now, lastSyncAt: null, lastAttemptAt: null,
      lastFullReconcileAt: null, initialDone: false, notBefore: 0, failures: 0, leaseUntil: 0,
      workouts: 0, knownIds: {},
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
        provider: 'lyfta', connVersion: disconnectVersion, tokens: null, scope: [], status: 'disconnected',
        errorCode: null, connectedAt: 0, lastSyncAt: null, lastAttemptAt: null, lastFullReconcileAt: null,
        initialDone: false, notBefore: Number.MAX_SAFE_INTEGER, failures: 0, leaseUntil: 0, workouts: 0, knownIds: {},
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
  async update(g: LyftaSyncGuard, patch: Partial<LyftaConnection>) {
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

const jsonRes = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const SAMPLE_WORKOUT: LyftaWorkoutRaw = {
  id: 1001,
  title: 'Upper Strength',
  body_weight: 82,
  weight_unit: 'kg',
  workout_duration: '01:00:00',
  workout_perform_date: '2026-08-20T17:05:00.000Z',
  total_volume: 12400,
  exercises: [
    {
      exercise_id: 2,
      excercise_name: 'Bench Press',
      exercise_type: 'weight_reps',
      sets: [
        { id: 's1', weight: '80', reps: '5', rir: '2', set_type_id: '2', is_completed: true, record_type: '', record_level: '', record_value: '' },
        // is_completed=false quirk on a performed set with a PR marker
        { id: 's2', weight: '100', reps: '3', rir: '1', set_type_id: '1', is_completed: false, record_type: '1RM', record_level: 'gold', record_value: '109' },
        // Empty placeholder set should be skipped
        { id: 's3', weight: '', reps: '', duration: '', distance: '', is_completed: false },
      ],
    },
  ],
};

describe('Lyfta mapper', () => {
  it('maps sandbox-shape workout with excercise_name, string fields, PR markers, and is_completed=false sets', () => {
    const w = mapLyftaWorkout(SAMPLE_WORKOUT)!;
    expect(w.providerId).toBe('1001');
    expect(w.actName).toBe('Traditional Strength Training');
    expect(w.sport).toBe('Upper Strength');
    expect(w.s).toBe(Date.parse('2026-08-20T17:05:00.000Z'));
    expect(w.dur).toBe(3600);
    expect(w.e).toBe(w.s + 3_600_000);
    expect(w.sets).toEqual([
      { exercise: 'Bench Press', exercise_type: 'weight_reps', set_type: 'warmup', weight_kg: 80, reps: 5, rir: 2 },
      { exercise: 'Bench Press', exercise_type: 'weight_reps', set_type: 'normal', weight_kg: 100, reps: 3, rir: 1, pr_type: '1RM', pr_level: 'gold', pr_value: 109 },
    ]);
    expect(w.metrics).toEqual({ total_volume_kg: 12400, body_weight_kg: 82, exercise_count: 1, set_count: 2 });
  });

  it('converts lb weights, volume, and body weight to kg', () => {
    const w = mapLyftaWorkout({
      id: 'lb-1',
      title: 'Squat Day',
      weight_unit: 'lb',
      body_weight: 200,
      total_volume: 10000,
      workout_perform_date: '2025-07-15 06:42:09',
      exercises: [{ excercise_name: 'Back Squat', sets: [{ weight: '225', reps: '5', set_type_id: '1' }] }],
    })!;
    expect(w.s).toBe(Date.parse('2025-07-15T06:42:09Z'));
    expect(w.dur).toBeNull();
    expect(w.e).toBe(w.s);
    expect(w.sets?.[0]?.weight_kg).toBeCloseTo(102.06, 2);
    expect(w.metrics?.total_volume_kg).toBeCloseTo(4535.92, 2);
    expect(w.metrics?.body_weight_kg).toBeCloseTo(90.72, 2);
  });

  it('parses date and duration formats and drops invalid records', () => {
    expect(parseLyftaDate('2026-01-05')).toBe(Date.parse('2026-01-05T00:00:00Z'));
    expect(parseLyftaDuration('01:06:25')).toBe(3985);
    expect(parseLyftaDuration('45:30')).toBe(2730);
    expect(parseLyftaDuration(1800)).toBe(1800);
    expect(parseLyftaDuration('00:00:00')).toBeNull();
    expect(mapLyftaWorkout({ id: '', workout_perform_date: '2026-01-01T00:00:00Z' })).toBeNull();
    expect(mapLyftaWorkout({ id: 42, workout_perform_date: 'not-a-date' })).toBeNull();
  });
});

describe('Lyfta client', () => {
  it('handles status=false in HTTP 200, 401 auth errors, and 429 retry-after', async () => {
    const cStatusFalse = new LyftaClient(async () => jsonRes({ status: false, message: 'oops' }));
    await expect(cStatusFalse.listWorkouts('tok')).rejects.toMatchObject({ code: 'changed' });

    const cAuth = new LyftaClient(async () => jsonRes({ error: 'unauthorized' }, 401));
    await expect(cAuth.listWorkouts('tok')).rejects.toMatchObject({ code: 'auth' });

    const c429 = new LyftaClient(async () => jsonRes({}, 429, { 'Retry-After': '120' }));
    await expect(c429.listWorkouts('tok')).rejects.toMatchObject({ code: 'rate_limited', retryAfterSec: 120 });
  });

  it('exchanges PKCE code without client_secret for public clients', async () => {
    let seenBody = '';
    const client = new LyftaClient(async (_url, init) => {
      seenBody = String(init?.body ?? '');
      return jsonRes({ access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600, scope: 'training:read' });
    });
    const grant = await client.exchangeCode({ clientId: 'krok-pub', redirectUri: 'https://krok-1d60a.web.app/connect/lyfta/callback', code: 'c1', verifier: 'v1' });
    expect(grant).toEqual({ accessToken: 'at-1', refreshToken: 'rt-1', expiresIn: 3600, scope: ['training:read'] });
    expect(seenBody).toContain('code_verifier=v1');
    expect(seenBody).not.toContain('client_secret');
  });
});

describe('Lyfta OAuth connect, callback, and disconnect', () => {
  const cfg = { clientId: 'lyfta-client', redirectUri: 'https://krok-1d60a.web.app/connect/lyfta/callback' };

  it('never offers Lyfta to reviewer or synthetic accounts', () => {
    expect(lyftaOfferedTo('krok-reviewer-directory', true, '')).toBe(false);
    expect(lyftaOfferedTo('synthetic-monitor', true, '')).toBe(false);
    expect(lyftaOfferedTo('user-1', false, '')).toBe(false);
    const label = createHash('sha256').update('user-1').digest('hex').slice(0, 8);
    expect(lyftaOfferedTo('user-1', false, label)).toBe(true);
    expect(lyftaOfferedTo('user-1', true, '')).toBe(true);
  });

  it('completes OAuth PKCE flow, rejects replayed state, and revokes on wrong scope', async () => {
    const store = new MemoryLyftaStore();
    const crypter = new FakeCrypter();
    const queued: string[] = [];
    const revoked: string[] = [];
    const start = await startLyftaConnect({ store, config: cfg, hit: async () => true, now: () => 1000 }, 'u1', true);
    const url = new URL(start.authorizeUrl);
    const state = url.searchParams.get('state')!;
    expect(url.searchParams.get('scope')).toBe('training:read');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');

    const client = new LyftaClient(async (u, init) => {
      if (String(u).endsWith('/oauth/revoke')) { revoked.push(String(init?.body ?? '')); return new Response('', { status: 200 }); }
      return jsonRes({ access_token: 'tok-1', refresh_token: 'ref-1', expires_in: 3600, scope: 'training:read' });
    });

    const redirect = await lyftaCallback({ store, crypter, client, config: cfg, enqueueSync: async (u) => { queued.push(u); }, now: () => 2000 }, { state, code: 'abc' });
    expect(redirect).toBe('krok-connect://lyfta?status=ok');
    expect(queued).toEqual(['u1']);
    const result = await lyftaConnectResult(store, 'u1', { attempt: start.attempt }, true);
    expect(result.status).toBe('ok');
    expect(result.lyfta.connected).toBe(true);

    // Replay of the same state is rejected.
    expect(await lyftaCallback({ store, crypter, client, config: cfg, enqueueSync: async () => undefined, now: () => 2500 }, { state, code: 'abc' }))
      .toBe('krok-connect://lyfta?status=error');

    // Wrong scope is rejected and revoked.
    const start2 = await startLyftaConnect({ store, config: cfg, hit: async () => true, now: () => 3000 }, 'u2', true);
    const state2 = new URL(start2.authorizeUrl).searchParams.get('state')!;
    const badClient = new LyftaClient(async (u, init) => {
      if (String(u).endsWith('/oauth/revoke')) { revoked.push(String(init?.body ?? '')); return new Response('', { status: 200 }); }
      return jsonRes({ access_token: 'bad-tok', expires_in: 3600, scope: 'other:scope' });
    });
    expect(await lyftaCallback({ store, crypter, client: badClient, config: cfg, enqueueSync: async () => undefined, now: () => 3500 }, { state: state2, code: 'xyz' }))
      .toBe('krok-connect://lyfta?status=error');
    expect(revoked.length).toBe(1);
  });
});

describe('Lyfta sync, deletions, disconnect fencing, and MCP strength sets', () => {
  const cfg = { clientId: 'lyfta-client', redirectUri: 'https://krok-1d60a.web.app/connect/lyfta/callback' };

  it('syncs workouts, links strength sets to Apple Watch in get_workout, reconciles deletions, and purges on disconnect', async () => {
    const now = Date.parse('2026-08-21T12:00:00Z');
    const env = makeEnv(now);
    const store = new MemoryLyftaStore();
    store.generations.set(env.uid, 1);
    store.onConnVersion = (uid, v) => { env.meta.connections.set(`${uid}/lyfta`, v); };
    const crypter = new FakeCrypter();
    const sources = { meta: env.meta, data: env.data, now: () => env.now };

    // Upload an overlapping Apple Watch strength workout.
    const watchStart = Date.parse('2026-08-20T17:04:00Z');
    await upload(env, { type: W, caughtUp: true }, [
      { k: 'w', id: WATCH_ID, s: watchStart, e: watchStart + 3_600_000, act: 50, actName: 'Traditional Strength Training', dur: 3600, en: 420, hrAvg: 128, hrMax: 156, src: 'Apple Watch', bid: 'com.apple.health.W', dev: 'Watch' },
    ]);

    const enc = await crypter.encrypt(env.uid, JSON.stringify({ accessToken: 'at-1', refreshToken: 'rt-1', expiresAt: now + 3_600_000 }));
    await store.connect(env.uid, { tokens: enc, scope: ['training:read'] }, now);

    const workout2: LyftaWorkoutRaw = {
      id: 1002, title: 'Lower Strength', weight_unit: 'kg', workout_duration: '00:50:00',
      workout_perform_date: '2026-08-19T16:00:00.000Z', total_volume: 15800,
      exercises: [{ excercise_name: 'Full Squat', sets: [{ weight: '120', reps: '5', set_type_id: '1' }] }],
    };

    let mode: 'initial' | 'delete1002' = 'initial';
    const client = new LyftaClient(async (u) => {
      const url = new URL(String(u));
      if (url.pathname.endsWith('/oauth/token')) {
        return jsonRes({ access_token: 'at-refreshed', refresh_token: 'rt-2', expires_in: 3600 });
      }
      if (url.pathname === '/api/v1/workouts/summary') {
        return jsonRes({ status: true, current_page: 1, total_pages: 1, total_records: 1, workouts: [{ id: 1001 }] });
      }
      const list = mode === 'initial' ? [SAMPLE_WORKOUT, workout2] : [SAMPLE_WORKOUT];
      return jsonRes({ status: true, current_page: 1, total_pages: 1, total_records: list.length, workouts: list });
    });

    // Initial sync imports both workouts.
    expect(await syncLyftaUser({ store, sources, crypter, client, config: cfg, now: () => env.now }, env.uid)).toBe('ok');
    expect((await lyftaStatus(store, env.uid, true)).workouts).toBe(2);

    // MCP get_workouts: 1001 is deduped under Apple Watch with strength_sets; 1002 is standalone from Lyfta.
    const listed = await getWorkouts(deps(env), { start_date: '2026-08-19', end_date: '2026-08-20', timezone: 'UTC' });
    expect(listed.count).toBe(2);
    const workouts = listed.workouts as Record<string, unknown>[];
    expect(workouts[0]).toMatchObject({ id: 'lyfta:1002', source: 'Lyfta', source_kind: 'service' });
    expect(workouts[1]).toMatchObject({
      id: WATCH_ID, source: 'Apple Watch',
      also_recorded_as: [{ id: 'lyfta:1001', source: 'Lyfta', has: ['strength_sets', 'provider_metrics'] }],
    });

    // MCP get_workout on Apple Watch workout attaches Lyfta's strength_sets under other_recordings!
    const detail = await getWorkout(deps(env), { workout_id: WATCH_ID, timezone: 'UTC' });
    const others = detail.other_recordings as Record<string, unknown>[];
    expect(others).toHaveLength(1);
    expect(others[0]).toMatchObject({ id: 'lyfta:1001', source: 'Lyfta' });
    expect(others[0]!.strength_sets).toHaveLength(2);

    // MCP get_workout on standalone Lyfta workout returns service_summary.strength_sets.
    const standalone = await getWorkout(deps(env), { workout_id: 'lyfta:1002', timezone: 'UTC' });
    expect((standalone.service_summary as Record<string, unknown>).strength_sets).toHaveLength(1);

    // Routine sync 25h later reconciles deletion of 1002 via /workouts/summary.
    mode = 'delete1002';
    env.now += 25 * 3_600_000;
    expect(await syncLyftaUser({ store, sources, crypter, client, config: cfg, now: () => env.now }, env.uid)).toBe('ok');
    expect((await lyftaStatus(store, env.uid, true)).workouts).toBe(1);
    const afterDelete = await getWorkouts(deps(env), { start_date: '2026-08-19', end_date: '2026-08-20', timezone: 'UTC' });
    expect(afterDelete.count).toBe(1);

    // Disconnect purges ext.lyfta.workout and queues token revocation.
    const revoked: string[] = [];
    await disconnectLyfta({ store, sources, enqueueRevokeToken: async (_u, t) => { revoked.push(t); }, now: () => env.now }, env.uid);
    expect(revoked).toHaveLength(1);
    expect(await env.meta.getManifest(env.uid, extType('lyfta', 'workout'))).toBeNull();
    expect((await lyftaStatus(store, env.uid, true)).connected).toBe(false);
    // Reconnecting after disconnect must keep connVersion monotonically increasing (1 -> 2 -> 3).
    const reconnected = await store.connect(env.uid, { tokens: enc, scope: ['training:read'] }, env.now + 1000);
    expect(reconnected?.guard.connVersion).toBe(3);
  });

  it('refreshes expiring tokens, marks needs_reconnect on 401, and discards in-flight sync on disconnect', async () => {
    const now = Date.parse('2026-08-21T12:00:00Z');
    const env = makeEnv(now);
    const store = new MemoryLyftaStore();
    store.generations.set(env.uid, 1);
    store.onConnVersion = (uid, v) => { env.meta.connections.set(`${uid}/lyfta`, v); };
    const crypter = new FakeCrypter();
    const sources = { meta: env.meta, data: env.data, now: () => env.now };

    // Expiring token triggers refresh before fetching workouts.
    const expiring = await crypter.encrypt(env.uid, JSON.stringify({ accessToken: 'old-at', refreshToken: 'rt-1', expiresAt: now + 60_000 }));
    await store.connect(env.uid, { tokens: expiring, scope: ['training:read'] }, now);

    let refreshed = false;
    const refreshClient = new LyftaClient(async (u) => {
      if (String(u).endsWith('/oauth/token')) {
        refreshed = true;
        return jsonRes({ access_token: 'new-at', refresh_token: 'rt-2', expires_in: 3600 });
      }
      return jsonRes({ status: true, current_page: 1, total_pages: 1, total_records: 0, workouts: [] });
    });
    expect(await syncLyftaUser({ store, sources, crypter, client: refreshClient, config: cfg, now: () => env.now }, env.uid)).toBe('ok');
    expect(refreshed).toBe(true);
    const updatedTokens = await crypter.decrypt(env.uid, (await store.getConnection(env.uid))!.tokens!);
    expect(updatedTokens).toContain('rt-2');

    // Concurrent disconnect during fetch discards putRecords.
    env.now += 4 * 3_600_000;
    const racingClient = new LyftaClient(async (u) => {
      if (String(u).endsWith('/oauth/token')) {
        return jsonRes({ access_token: 'new-at-2', refresh_token: 'rt-3', expires_in: 3600 });
      }
      await store.beginDisconnect(env.uid, env.now);
      return jsonRes({ status: true, current_page: 1, total_pages: 1, total_records: 1, workouts: [SAMPLE_WORKOUT] });
    });
    expect(await syncLyftaUser({ store, sources, crypter, client: racingClient, config: cfg, now: () => env.now }, env.uid)).toBe('discarded');

    // 401 marks needs_reconnect.
    const enc2 = await crypter.encrypt(env.uid, JSON.stringify({ accessToken: 'bad', refreshToken: null, expiresAt: env.now + 3_600_000 }));
    await store.connect(env.uid, { tokens: enc2, scope: ['training:read'] }, env.now);
    const authFailClient = new LyftaClient(async () => jsonRes({ error: 'unauthorized' }, 401));
    expect(await syncLyftaUser({ store, sources, crypter, client: authFailClient, config: cfg, now: () => env.now }, env.uid)).toBe('needs_reconnect');
    expect((await lyftaStatus(store, env.uid, true)).status).toBe('needs_reconnect');
  });
});
